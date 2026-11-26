"""Isolated low-latency Qwen worker.

This process runs in the faster-qwen3-tts virtual environment so its newer
Transformers dependency cannot affect the existing buffered Qwen engine.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import os
import queue
import threading
import time
import wave
from collections import OrderedDict
from pathlib import Path
from typing import Any

import numpy as np
import torch
from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel

from faster_qwen3_tts import FasterQwen3TTS


logger = logging.getLogger("vocalis_streaming_tts")
logging.basicConfig(level=logging.INFO)

MODEL_ALIASES = {
    "fast": "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
    "0.6b": "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
    "quality": "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
    "1.7b": "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
}
_configured_model = os.environ.get("QWEN_TTS_MODEL", "fast").strip()
MODEL_ID = MODEL_ALIASES.get(_configured_model.lower(), _configured_model)
DEFAULT_PROFILE = Path(os.environ.get(
    "QWEN_VOICE_PROFILE",
    Path(__file__).resolve().parents[2] / "qwen3-tts-runtime" / "saved_voice.pt",
)).expanduser()
PROFILE_DIRECTORY = Path(os.environ.get(
    "QWEN_VOICE_PROFILE_DIRECTORY",
    DEFAULT_PROFILE.parent / "voice_profiles",
)).expanduser()
# The owner's legacy single-user profile is only a fallback for these client
# ids (comma separated); other devices must clone their own voice.
LEGACY_PROFILE_CLIENT_IDS = frozenset(
    cid.strip()
    for cid in os.environ.get("QWEN_LEGACY_PROFILE_CLIENT_IDS", "").split(",")
    if cid.strip()
)
CHUNK_SIZE = max(1, int(os.environ.get("QWEN_STREAM_CHUNK_SIZE", "6")))
# Upper bound for generated codec tokens (12 Hz codec, ~12 tokens/s of audio).
MAX_NEW_TOKENS = int(os.environ.get("QWEN_TTS_MAX_NEW_TOKENS", "1536"))
# Seconds the consumer waits for a chunk before re-checking cancellation.
QUEUE_POLL_SECONDS = 0.5
# Abort a stream if the producer sends nothing for this long.
STREAM_IDLE_TIMEOUT = float(os.environ.get("QWEN_STREAM_IDLE_TIMEOUT", "60"))


def max_new_tokens_for_text(text: str) -> int:
    return max(96, min(MAX_NEW_TOKENS, len(text or "") * 3))
MAX_PROMPT_CACHE = 64

app = FastAPI(title="Vocalis streaming Qwen worker")
model: FasterQwen3TTS | None = None
model_error: str | None = None
model_loading = False
generation_lock = threading.Lock()
prompt_cache_lock = threading.Lock()
prompt_cache: OrderedDict[str, tuple[str, int, dict[str, Any]]] = OrderedDict()


def normalize_qwen_language(language: str | None = "es-ES") -> str:
    """Map BCP-47 locale tags (default es-ES) to Qwen3-TTS supported language names."""
    raw = (language or "").strip()
    lower = raw.lower().replace("_", "-")
    if not lower or lower in {"spanish", "español", "espanol"} or lower.startswith("es"):
        return "Spanish"
    if lower == "english" or lower.startswith("en"):
        return "English"
    if lower == "french" or lower.startswith("fr"):
        return "French"
    if lower == "german" or lower.startswith("de"):
        return "German"
    if lower == "italian" or lower.startswith("it"):
        return "Italian"
    if lower == "portuguese" or lower.startswith("pt"):
        return "Portuguese"
    return raw


class StreamRequest(BaseModel):
    text: str
    language: str = "es-ES"


def profile_path(client_id: str) -> Path:
    if not client_id or len(client_id) > 200:
        raise ValueError("Invalid client ID")
    key = hashlib.sha256(client_id.encode("utf-8")).hexdigest()
    return PROFILE_DIRECTORY / f"{key}.pt"


def resolve_profile_path(client_id: str) -> Path:
    path = profile_path(client_id)
    if path.is_file():
        return path
    if client_id in LEGACY_PROFILE_CLIENT_IDS and DEFAULT_PROFILE.is_file():
        return DEFAULT_PROFILE
    raise FileNotFoundError("No voice has been cloned on this device yet")


def load_prompt(client_id: str) -> dict[str, Any]:
    path = resolve_profile_path(client_id)
    resolved_str = str(path)
    modified = path.stat().st_mtime_ns
    with prompt_cache_lock:
        cached = prompt_cache.get(client_id)
        if cached and cached[0] == resolved_str and cached[1] == modified:
            prompt_cache.move_to_end(client_id)
            return cached[2]

    payload = torch.load(path, map_location="cpu", weights_only=True)
    items = payload.get("items", [])
    if not items:
        raise ValueError("The saved voice profile is empty")
    item = items[0]
    x_vector_only = bool(item.get("x_vector_only_mode", True))
    prompt = {
        "ref_code": [item.get("ref_code")],
        "ref_spk_embedding": [item["ref_spk_embedding"].to("cuda:0")],
        "x_vector_only_mode": [x_vector_only],
        "icl_mode": [bool(item.get("icl_mode", not x_vector_only))],
    }
    with prompt_cache_lock:
        prompt_cache[client_id] = (resolved_str, modified, prompt)
        prompt_cache.move_to_end(client_id)
        while len(prompt_cache) > MAX_PROMPT_CACHE:
            prompt_cache.popitem(last=False)
    return prompt


def load_model() -> None:
    global model, model_error, model_loading
    model_loading = True
    try:
        logger.info("Loading streaming model %s", MODEL_ID)
        loaded = FasterQwen3TTS.from_pretrained(
            MODEL_ID,
            device="cuda",
            dtype=torch.bfloat16,
            attn_implementation="sdpa",
        )
        loaded.warmup(prefill_len=128)
        model = loaded
        model_error = None
        logger.info("Streaming Qwen model is ready (chunk_size=%s)", CHUNK_SIZE)
    except Exception as exc:
        model_error = f"{type(exc).__name__}: {exc}"
        logger.exception("Could not initialize streaming Qwen")
    finally:
        model_loading = False


@app.on_event("startup")
async def start_model_load():
    asyncio.create_task(asyncio.to_thread(load_model))


@app.get("/health")
async def health():
    return {
        "status": "ready" if model is not None else "loading" if model_loading else "error",
        "model": MODEL_ID,
        "chunk_size": CHUNK_SIZE,
        "sample_rate": 24000,
        "error": model_error,
    }


def pcm16_bytes(audio: np.ndarray) -> bytes:
    samples = np.asarray(audio, dtype=np.float32).reshape(-1)
    return (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def wav_bytes(audio: np.ndarray, sample_rate: int = 24000) -> bytes:
    pcm = pcm16_bytes(audio)
    output = io.BytesIO()
    with wave.open(output, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(int(sample_rate))
        wav_file.writeframes(pcm)
    return output.getvalue()


@app.post("/synthesize_wav")
async def synthesize_wav(
    request: StreamRequest,
    x_vocalis_client: str = Header(..., alias="X-Vocalis-Client"),
):
    text = request.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text cannot be empty")
    if model is None:
        raise HTTPException(status_code=503, detail="La voz rápida todavía se está preparando.")
    try:
        prompt = load_prompt(x_vocalis_client)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except (ValueError, KeyError):
        raise HTTPException(status_code=400, detail="Invalid voice profile or client ID")

    qwen_lang = normalize_qwen_language(request.language)

    def run_wav() -> bytes:
        with generation_lock:
            wavs, sample_rate = model.generate_voice_clone(
                text=text,
                language=qwen_lang,
                voice_clone_prompt=prompt,
                max_new_tokens=max_new_tokens_for_text(text),
                non_streaming_mode=True,
            )
            if not wavs:
                raise RuntimeError("Empty audio generated")
            return wav_bytes(wavs[0], sample_rate)

    try:
        audio_data = await asyncio.to_thread(run_wav)
    except Exception as exc:
        logger.exception("Fast WAV synthesis failed")
        raise HTTPException(status_code=500, detail="Fast synthesis failed")

    return Response(
        content=audio_data,
        media_type="audio/wav",
        headers={
            "Content-Disposition": "inline; filename=cloned-speech.wav",
            "Cache-Control": "no-store",
        },
    )


@app.post("/synthesize")
async def synthesize(
    request: StreamRequest,
    x_vocalis_client: str = Header(..., alias="X-Vocalis-Client"),
):
    text = request.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text cannot be empty")
    if model is None:
        raise HTTPException(status_code=503, detail="La voz rápida todavía se está preparando.")
    try:
        prompt = load_prompt(x_vocalis_client)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except (ValueError, KeyError):
        raise HTTPException(status_code=400, detail="Invalid voice profile or client ID")

    chunks: queue.Queue[Any] = queue.Queue(maxsize=4)
    done = object()
    cancelled = threading.Event()

    def put(item: Any) -> bool:
        deadline = time.monotonic() + 15.0
        while not cancelled.is_set() and time.monotonic() < deadline:
            try:
                chunks.put(item, timeout=0.1)
                return True
            except queue.Full:
                continue
        cancelled.set()
        return False

    qwen_lang = normalize_qwen_language(request.language)

    def produce() -> None:
        try:
            with generation_lock:
                generator = model.generate_voice_clone_streaming(
                    text=text,
                    language=qwen_lang,
                    voice_clone_prompt=prompt,
                    chunk_size=CHUNK_SIZE,
                    max_new_tokens=max_new_tokens_for_text(text),
                    non_streaming_mode=True,
                )
                for audio, sample_rate, timing in generator:
                    if cancelled.is_set() or not put(pcm16_bytes(audio)):
                        generator.close()
                        break
                    logger.debug("Streaming chunk timing: %s", timing)
                put(done)
        except Exception as exc:
            logger.exception("Streaming synthesis failed")
            put(exc)
            put(done)

    thread = threading.Thread(target=produce, daemon=True)
    thread.start()

    def next_item() -> Any:
        # Bounded wait so an aborted stream never parks a worker thread
        # forever on an empty queue (thread-pool exhaustion).
        deadline = time.monotonic() + STREAM_IDLE_TIMEOUT
        while not cancelled.is_set():
            try:
                return chunks.get(timeout=QUEUE_POLL_SECONDS)
            except queue.Empty:
                if time.monotonic() >= deadline:
                    cancelled.set()
                    return TimeoutError("Streaming synthesis stalled")
        return done

    async def audio_stream():
        try:
            while True:
                item = await asyncio.to_thread(next_item)
                if item is done:
                    break
                if isinstance(item, Exception):
                    raise item
                yield item
        finally:
            cancelled.set()

    return StreamingResponse(
        audio_stream(),
        media_type="audio/pcm",
        headers={
            "X-Audio-Sample-Rate": "24000",
            "X-Audio-Channels": "1",
            "Cache-Control": "no-store",
        },
    )
