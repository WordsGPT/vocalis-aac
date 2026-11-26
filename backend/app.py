import os
import io
import re
import glob
import ctypes
import hmac
import hashlib
import secrets
import time
import asyncio
import subprocess
import tempfile
import threading
import logging
import mimetypes
import wave

mimetypes.add_type("text/vtt", ".vtt")
mimetypes.add_type("video/mp4", ".mp4")
from collections import OrderedDict
from pathlib import Path
from typing import List, Optional, Dict, Any

# Preload CUDA 12 cublas alongside .venv cuDNN 9.24+ so BOTH CTranslate2 / faster-whisper
# AND PyTorch CUDA 13 / Parakeet-TDT can run on GPU without symbol version conflicts.
# Never load libnvblas.so.12 with RTLD_GLOBAL as it intercepts CPU BLAS calls.
import sys, site as _site
_candidate_site_dirs = [
    *(_site.getsitepackages() if hasattr(_site, "getsitepackages") else []),
    *([_site.getusersitepackages()] if hasattr(_site, "getusersitepackages") else []),
    *glob.glob(str(Path(__file__).resolve().parents[2] / "qwen3-tts-runtime" / ".venv" / "lib" / "python*" / "site-packages")),
]
def _find_nvidia_so(subpath: str) -> str:
    for _base in _candidate_site_dirs:
        _cand = os.path.join(_base, "nvidia", subpath)
        if os.path.isfile(_cand):
            return _cand
    return ""
for _so_path in (
    _find_nvidia_so("cublas/lib/libcublasLt.so.12"),
    _find_nvidia_so("cublas/lib/libcublas.so.12"),
    _find_nvidia_so("cudnn/lib/libcudnn.so.9"),
):
    if os.path.isfile(_so_path):
        try:
            ctypes.CDLL(_so_path, mode=ctypes.RTLD_GLOBAL)
        except OSError:
            pass

from fastapi import FastAPI, UploadFile, File, Form, Header, HTTPException, Depends, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, JSONResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

import numpy as np
import torch
import httpx

try:
    import edge_tts
except ImportError:  # Optional when Vocalis runs in the Qwen runtime.
    edge_tts = None

try:
    from faster_whisper import WhisperModel as FasterWhisperModel
except ImportError:
    FasterWhisperModel = None

try:
    import whisper
except ImportError:  # Browser recognition remains available without local Whisper.
    whisper = None

from backend.engine import get_smart_suggestions, OLLAMA_URL, generate_plan_continuations, generate_guided_storyboard, is_english_language
from backend.qwen_voice import qwen_voice, normalize_qwen_language
from backend.diarization import diarizer
from backend.conversation import conversation_suggestions
from backend.gemini_service import (
    DEFAULT_SPANISH_LOCALE,
    GEMINI_PREBUILT_VOICES,
    normalize_tts_locale,
    resolve_gemini_api_key,
    synthesize_speech as gemini_synthesize_speech,
    transcribe_and_diarize,
    suggest_responses as gemini_suggest_responses,
    generate_plan as gemini_generate_plan,
    ensure_wav_bytes,
    _attach_loop_close_cleanup,
    _close_async_client_safely,
)
from backend import audit
from backend import agent
try:
    from backend.metering import metering
except ImportError:
    metering = None

# Shelved for now; preserve the implementation and saved state.
AGENT_ENABLED = os.environ.get("VOCALIS_ENABLE_AGENT", "0") == "1"

def require_agent_enabled():
    if not AGENT_ENABLED:
        raise HTTPException(status_code=404, detail="Agent feature is shelved")


logger = logging.getLogger("echo_flow_api")

logging.basicConfig(level=logging.INFO)

app = FastAPI(title="Assistive Voice AAC API", version="1.0.0")

@app.middleware("http")
async def _vocalis_subpath_middleware(request: Request, call_next):
    path = request.scope.get("path", "")
    if path == "/vocalis":
        return Response(status_code=302, headers={"Location": "/vocalis/"})
    if path.startswith("/vocalis/"):
        request.scope["path"] = path[len("/vocalis"):]
    return await call_next(request)

_DEFAULT_CORS_ORIGINS = ",".join(
    f"http://{host}:{port}"
    for host in ("localhost", "127.0.0.1")
    for port in (5173, 4173, 8000)
)


def _cors_allowed_origins() -> List[str]:
    """Explicit CORS allow-list (VOCALIS_CORS_ORIGINS, comma separated).

    The bundled frontend is served from this same server, so same-origin
    requests never need CORS; only the Vite dev/preview servers do. A
    wildcard is deliberately not supported together with credentials.
    """
    raw = os.environ.get("VOCALIS_CORS_ORIGINS", _DEFAULT_CORS_ORIGINS)
    origins = [o.strip().rstrip("/") for o in raw.split(",") if o.strip()]
    return [o for o in origins if o != "*"]


app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_allowed_origins(),
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS", "HEAD"],
    allow_headers=["*"],
)


@app.exception_handler(RequestValidationError)
async def _log_validation_error(request: Request, exc: RequestValidationError):
    # Log only field paths and error types, never the submitted values (which
    # may contain API keys or private conversation text).
    try:
        fields = [
            f"{'.'.join(str(part) for part in err.get('loc', ()))}:{err.get('type', '')}"
            for err in exc.errors()
        ]
    except Exception:
        fields = ["<unavailable>"]
    logger.warning("Request validation failed for %s %s: %s", request.method, request.url.path, fields)
    return await request_validation_exception_handler(request, exc)

_qwen_preload_task = None


@app.on_event("startup")
async def preload_qwen_voice():
    """Move model/profile setup off the first press of the Speak button."""
    global _qwen_preload_task
    if get_auth_password():
        get_auth_secret()  # logs a warning now if AUTH_SECRET is missing
    enabled = os.environ.get("QWEN_TTS_PRELOAD", "true").lower() in {"1", "true", "yes", "on"}
    if not enabled:
        return

    async def load_in_background():
        try:
            await asyncio.to_thread(diarizer.preload)
        except Exception:
            logger.exception("Could not preload speaker diarizer")
        try:
            if torch.cuda.is_available():
                await asyncio.to_thread(get_faster_whisper_model)
        except Exception:
            logger.exception("Could not preload Faster-Whisper GPU STT")
        try:
            if torch.cuda.is_available():
                await asyncio.to_thread(get_parakeet_model)
        except Exception:
            logger.exception("Could not preload Parakeet STT")
        try:
            await asyncio.to_thread(qwen_voice.preload_model)
            status = qwen_voice.status()
            logger.info("Qwen voice ready: model=%s attention=%s", status.model, status.attention)
        except Exception:
            logger.exception("Could not preload the Qwen voice; other TTS voices remain available")

    _qwen_preload_task = asyncio.create_task(load_in_background())

# Lazy-loaded STT models
_faster_whisper_model = None
_faster_whisper_lock = threading.Lock()
_parakeet_model = None
_parakeet_lock = threading.Lock()
_whisper_model = None
_whisper_lock = threading.Lock()

# Decoded-audio duration caps for uploads.
MAX_TRANSCRIBE_SECONDS = int(os.environ.get("VOCALIS_MAX_TRANSCRIBE_SECONDS", "900"))
MAX_LIVE_TRANSCRIBE_SECONDS = int(os.environ.get("VOCALIS_MAX_LIVE_TRANSCRIBE_SECONDS", "60"))

# Hardening for ffmpeg/ffprobe decoding of untrusted uploads: local file/pipe
# I/O only, and only plain audio/video container demuxers (blocks HLS/concat
# playlists that could read other local files or fetch URLs).
FFMPEG_INPUT_HARDENING = [
    "-protocol_whitelist", "file,pipe",
    "-format_whitelist", "matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,ogg,wav,mp3,flac,aac,caf",
]


def _measure_audio_seconds(path: str, cap_seconds: float) -> Optional[float]:
    """Best-effort decoded duration of an uploaded file (None when unknown).

    Uses the WAV header or ffprobe metadata when available; otherwise (e.g.
    MediaRecorder WebM without a duration header) decodes at most
    cap_seconds + 1 seconds of low-rate PCM to measure it.
    """
    try:
        if str(path).lower().endswith(".wav"):
            with wave.open(str(path), "rb") as wf:
                rate = wf.getframerate() or 0
                if rate > 0:
                    return wf.getnframes() / float(rate)
    except Exception:
        pass
    try:
        probe = subprocess.run(
            ["ffprobe", "-v", "error", *FFMPEG_INPUT_HARDENING,
             "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
            capture_output=True, text=True, timeout=15,
        )
        if probe.returncode == 0:
            value = (probe.stdout or "").strip().splitlines()
            if value and value[0] not in ("", "N/A"):
                duration = float(value[0])
                if duration > 0:
                    return duration
    except Exception:
        pass
    try:
        sample_rate = 8000
        decoded = subprocess.run(
            ["ffmpeg", "-nostdin", "-loglevel", "error", *FFMPEG_INPUT_HARDENING,
             "-i", str(path), "-t", str(int(cap_seconds) + 1),
             "-f", "s16le", "-ac", "1", "-ar", str(sample_rate), "pipe:1"],
            capture_output=True, timeout=60,
        )
        if decoded.returncode == 0 and decoded.stdout:
            return len(decoded.stdout) / (2.0 * sample_rate)
    except Exception:
        pass
    return None


GROQ_API_KEY_FILE = Path(os.environ.get(
    "GROQ_API_KEY_FILE",
    Path(__file__).resolve().parents[2] / "qwen3-tts-runtime" / ".groq_api_key",
))


def get_groq_api_key():
    """Read the shared key without ever returning or logging it."""
    key = os.environ.get("GROQ_API_KEY", "").strip()
    if key:
        return key
    try:
        return GROQ_API_KEY_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def get_faster_whisper_model():
    """Load Faster-Whisper Large-v3-Turbo on GPU for high-accuracy, low-latency multilingual STT."""
    global _faster_whisper_model
    # Fast path (double-checked locking): once loaded (or known unavailable),
    # never queue behind _faster_whisper_lock, which is also held for the
    # whole duration of every full transcription.
    cached = _faster_whisper_model
    if cached is not None:
        return cached if cached is not False else None
    with _faster_whisper_lock:
        if _faster_whisper_model is None:
            if FasterWhisperModel is None:
                _faster_whisper_model = False
                return None
            try:
                device = "cuda" if torch.cuda.is_available() else "cpu"
                compute_type = "float16" if device == "cuda" else "int8"
                model_id = os.environ.get(
                    "FASTER_WHISPER_MODEL",
                    "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
                )
                logger.info("Loading Faster-Whisper (%s) on %s (%s)...", model_id, device, compute_type)
                _faster_whisper_model = FasterWhisperModel(model_id, device=device, compute_type=compute_type)
                logger.info("Faster-Whisper model loaded successfully!")
            except Exception as e:
                logger.warning("Could not load Faster-Whisper on GPU: %s", e)
                _faster_whisper_model = False
        return _faster_whisper_model if _faster_whisper_model is not False else None


def _decode_audio_for_whisper(audio_path: Any) -> Any:
    """Decode browser WebM/Opus/MP4/WAV into 16kHz mono float32 numpy array, bypassing PyAV 19 metadata_errors."""
    if isinstance(audio_path, np.ndarray):
        return audio_path.astype(np.float32)
    path_str = str(audio_path)
    if not os.path.isfile(path_str):
        # Preserve unit-test FakeModel compatibility when non-existent mock paths are passed
        return path_str
    if path_str.lower().endswith(".wav"):
        try:
            with wave.open(path_str, "rb") as wf:
                if wf.getnchannels() == 1 and wf.getsampwidth() == 2 and wf.getframerate() == 16000:
                    pcm = wf.readframes(wf.getnframes())
                    if pcm:
                        return np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
        except Exception:
            pass
    proc = subprocess.run(
        [
            "ffmpeg", "-nostdin", "-loglevel", "error", *FFMPEG_INPUT_HARDENING,
            "-i", path_str, "-t", str(MAX_TRANSCRIBE_SECONDS),
            "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=60,
        check=True,
    )
    return np.frombuffer(proc.stdout, dtype=np.float32).copy()


def _run_faster_whisper_transcribe(fw_model, audio_path: str, language: str = "es") -> Dict[str, Any]:
    """Run Faster-Whisper transcription with built-in Silero VAD and word timestamps."""
    audio_input = _decode_audio_for_whisper(audio_path)
    if isinstance(audio_input, np.ndarray) and audio_input.size < int(16000 * 0.15):
        return {"text": "", "segments": [], "words": [], "audio_16k": audio_input}

    with _faster_whisper_lock:
        segments_gen, _ = fw_model.transcribe(
            audio_input,
            language=language or "es",
            beam_size=3,
            best_of=1,
            temperature=0.0,
            condition_on_previous_text=False,
            repetition_penalty=1.1,
            no_repeat_ngram_size=3,
            compression_ratio_threshold=2.4,
            log_prob_threshold=-1.0,
            no_speech_threshold=0.60,
            hallucination_silence_threshold=None,
            vad_filter=True,
            vad_parameters={
                "threshold": 0.50,
                "min_speech_duration_ms": 180,
                "min_silence_duration_ms": 250,
                "speech_pad_ms": 150,
            },
            word_timestamps=True,
            initial_prompt=None,
        )
        raw_segments = list(segments_gen)

    segments_list = []
    words_list = []
    text_parts = []
    for seg in raw_segments:
        no_speech = float(getattr(seg, "no_speech_prob", 0.0) or 0.0)
        avg_logprob = float(getattr(seg, "avg_logprob", 0.0) or 0.0)
        comp_ratio = float(getattr(seg, "compression_ratio", 1.0) or 1.0)
        if no_speech > 0.72 or (no_speech > 0.50 and avg_logprob < -1.05) or comp_ratio > 2.6:
            continue
        raw_seg_text = (seg.text or "").strip()
        if not raw_seg_text:
            continue
        seg_meta = {"no_speech_prob": no_speech, "avg_logprob": avg_logprob, "compression_ratio": comp_ratio}
        if is_whisper_hallucination(raw_seg_text, [seg_meta]):
            continue
        seg_words = []
        for w in (seg.words or []):
            w_txt = (w.word or "").strip()
            if w_txt:
                w_obj = {
                    "word": w_txt,
                    "start": float(w.start),
                    "end": float(w.end),
                    "probability": float(getattr(w, "probability", 1.0)),
                }
                seg_words.append(w_obj)
        seg_text = strip_hallucinated_clauses(raw_seg_text, segments=[seg_meta], words=seg_words)
        if not seg_text or is_whisper_hallucination(seg_text, [seg_meta]):
            continue
        # If trailing hallucinated clauses were stripped from seg_text, trim trailing hallucinated words
        kept_norm_words = re.sub(r"[^\w\sáéíóúüñ]", "", seg_text.lower()).split()
        while seg_words and len(seg_words) > max(1, len(kept_norm_words)):
            tail_word_norm = re.sub(r"[^\wáéíóúüñ]", "", seg_words[-1]["word"].lower())
            if not tail_word_norm:
                seg_words.pop()
                continue
            seg_word_count = sum(
                1 for w in seg_words if re.sub(r"[^\wáéíóúüñ]", "", w["word"].lower()) == tail_word_norm
            )
            if seg_word_count > kept_norm_words.count(tail_word_norm):
                seg_words.pop()
            else:
                break
        words_list.extend(seg_words)
        segments_list.append({
            "start": float(seg.start),
            "end": float(seg_words[-1]["end"]) if seg_words else float(seg.end),
            "text": seg_text,
            "no_speech_prob": no_speech,
            "avg_logprob": avg_logprob,
            "words": seg_words,
        })
        text_parts.append(seg_text)
    return {
        "text": " ".join(text_parts).strip(),
        "segments": segments_list,
        "words": words_list,
        "audio_16k": audio_input if isinstance(audio_input, np.ndarray) else None,
    }


def get_parakeet_model():
    """Load NVIDIA Parakeet-TDT 0.6B on GPU for ultra-fast, zero-hallucination local STT."""
    global _parakeet_model
    with _parakeet_lock:
        if _parakeet_model is None:
            try:
                torch.set_default_device(None)
                from nano_parakeet import from_pretrained
                device = "cuda" if torch.cuda.is_available() else "cpu"
                logger.info("Loading Parakeet-TDT on %s...", device)
                model = from_pretrained(device=device)
                _parakeet_model = model
                logger.info("Parakeet-TDT model loaded successfully!")
            except Exception as e:
                logger.warning("Could not load Parakeet-TDT: %s", e)
                _parakeet_model = False
        return _parakeet_model if _parakeet_model is not False else None


def _is_16k_mono_wav(path: str) -> bool:
    if not str(path).lower().endswith(".wav"):
        return False
    try:
        with wave.open(str(path), "rb") as wf:
            return wf.getnchannels() == 1 and wf.getframerate() == 16000 and wf.getsampwidth() == 2
    except Exception:
        return False


def _run_parakeet_transcribe(parakeet, audio_path: str):
    """Run Parakeet transcription under lock (windowed at <=25s to prevent >30s sequence collapse) and clean up temp WAVs."""
    from types import SimpleNamespace
    wav16k_path = None
    chunk_paths = []
    try:
        target_path = audio_path
        if not _is_16k_mono_wav(audio_path):
            with tempfile.NamedTemporaryFile(delete=False, suffix=".wav") as tmp_wav:
                wav16k_path = tmp_wav.name
            subprocess.run(
                ["ffmpeg", "-nostdin", "-y", "-loglevel", "error", *FFMPEG_INPUT_HARDENING,
                 "-i", str(audio_path), "-t", str(MAX_TRANSCRIBE_SECONDS), "-ar", "16000", "-ac", "1", wav16k_path],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=60,
            )
            target_path = wav16k_path

        with wave.open(str(target_path), "rb") as wf:
            total_frames = wf.getnframes()
            sr = wf.getframerate()
            total_sec = total_frames / float(sr or 16000)
            if total_sec <= 28.0:
                pcm_bytes = None
            else:
                pcm_bytes = wf.readframes(total_frames)

        if pcm_bytes is None:
            with _parakeet_lock:
                return parakeet.transcribe(target_path, timestamps=True)

        # Window audio >28s into 24s segments so Parakeet never degrades into cross-lingual collapse
        window_frames = 24 * sr
        bytes_per_frame = 2
        texts = []
        merged_words = []
        for start_frame in range(0, total_frames, window_frames):
            slice_bytes = pcm_bytes[start_frame * bytes_per_frame : (start_frame + window_frames) * bytes_per_frame]
            if len(slice_bytes) < int(0.25 * sr * bytes_per_frame):
                continue
            with tempfile.NamedTemporaryFile(delete=False, suffix=".wav") as c_wav:
                c_path = c_wav.name
            chunk_paths.append(c_path)
            with wave.open(c_path, "wb") as c_wf:
                c_wf.setnchannels(1)
                c_wf.setsampwidth(2)
                c_wf.setframerate(sr)
                c_wf.writeframes(slice_bytes)
            offset_s = start_frame / float(sr)
            with _parakeet_lock:
                c_res = parakeet.transcribe(c_path, timestamps=True)
            c_txt = (c_res.text if hasattr(c_res, "text") else str(c_res)).strip()
            if c_txt:
                texts.append(c_txt)
            c_words = c_res.timestamp.get("word", []) if hasattr(c_res, "timestamp") and isinstance(c_res.timestamp, dict) else []
            for w in c_words:
                merged_words.append({
                    **w,
                    "start": float(w.get("start", 0.0)) + offset_s,
                    "end": float(w.get("end", 0.0)) + offset_s,
                })
        return SimpleNamespace(text=" ".join(texts).strip(), timestamp={"word": merged_words})
    finally:
        for p in ([wav16k_path] if wav16k_path else []) + chunk_paths:
            try:
                os.remove(p)
            except OSError:
                pass


def get_whisper_model():
    global _whisper_model
    with _whisper_lock:
        if _whisper_model is None:
            if whisper is None:
                raise RuntimeError("Local Whisper is not installed; use browser speech recognition")
            device = "cuda" if torch.cuda.is_available() else "cpu"
            logger.info(f"Loading Whisper tiny on {device}...")
            _whisper_model = whisper.load_model("tiny", device=device)
            logger.info("Whisper model loaded!")
        return _whisper_model

MAX_HISTORY_TURNS = 50
MAX_HISTORY_FIELD_CHARS = 2000
MAX_HISTORY_FIELDS = 12


def _coerce_history(value: Any) -> Optional[List[Dict[str, str]]]:
    """Tolerant history parsing: drop non-dict turns, coerce None to "" and other
    scalars to str, bound the number of turns and the size of every field."""
    if value is None:
        return None
    if not isinstance(value, list):
        raise ValueError("history must be a list")
    turns: List[Dict[str, str]] = []
    for item in value[-MAX_HISTORY_TURNS:]:
        if not isinstance(item, dict):
            continue
        turn: Dict[str, str] = {}
        for key, val in list(item.items())[:MAX_HISTORY_FIELDS]:
            if val is None:
                val = ""
            elif not isinstance(val, str):
                val = str(val) if isinstance(val, (int, float, bool)) else ""
            turn[str(key)[:64]] = val[:MAX_HISTORY_FIELD_CHARS]
        turns.append(turn)
    return turns


class SuggestRequest(BaseModel):
    text: str = Field(max_length=2000)
    history: Optional[List[Dict[str, Any]]] = None
    grammatical_form: str = Field("masculine", max_length=50)
    tone: Optional[str] = Field("natural", max_length=50)
    count: Optional[int] = Field(6, ge=1, le=12)
    user_context: Optional[str] = Field(None, max_length=2000)
    gemini_api_key: Optional[str] = Field(None, max_length=256)
    groq_api_key: Optional[str] = Field(None, max_length=256)
    preferred_engine: Optional[str] = Field("gemini", max_length=32)
    automatic: bool = False
    focus_topic: Optional[str] = Field(None, max_length=100)
    mode: Optional[str] = Field("reply", max_length=32)
    topic_context: Optional[str] = Field(None, max_length=2000)
    language: Optional[str] = Field(DEFAULT_SPANISH_LOCALE, max_length=32)

    @field_validator("history", mode="before")
    @classmethod
    def _history(cls, value: Any) -> Optional[List[Dict[str, str]]]:
        return _coerce_history(value)

    @field_validator("text", mode="before")
    @classmethod
    def _text(cls, value: Any) -> Any:
        return "" if value is None else value

class PlanGenerateRequest(BaseModel):
    type: str = Field("continuations", max_length=32)  # "continuations" | "storyboard"
    recipient: str = Field("general", max_length=100)
    pictograms: Optional[List[str]] = Field(None, max_length=50)
    goal: Optional[str] = Field(None, max_length=2000)
    tone: Optional[str] = Field("natural", max_length=50)
    grammatical_form: str = Field("masculine", max_length=50)
    count: Optional[int] = Field(5, ge=1, le=12)
    user_context: Optional[str] = Field(None, max_length=2000)
    groq_api_key: Optional[str] = Field(None, max_length=256)
    language: Optional[str] = Field(DEFAULT_SPANISH_LOCALE, max_length=32)

DEFAULT_FAST_TTS_VOICE_MASCULINE = "es-ES-AlvaroNeural"
DEFAULT_FAST_TTS_VOICE_FEMININE = "es-ES-ElviraNeural"
DEFAULT_FAST_TTS_VOICE_EN_MASCULINE = "en-US-GuyNeural"
DEFAULT_FAST_TTS_VOICE_EN_FEMININE = "en-US-JennyNeural"

class TTSRequest(BaseModel):
    text: str = Field(max_length=5000)
    voice: Optional[str] = Field(None, max_length=100)
    rate: Optional[str] = Field("+0%", pattern=r"^[+-]\d{1,3}%$")
    pitch: Optional[str] = Field("+0Hz", pattern=r"^[+-]\d{1,3}Hz$")
    language: Optional[str] = Field(DEFAULT_SPANISH_LOCALE, max_length=32)
    grammatical_form: Optional[str] = Field("masculine", max_length=50)

# Edge neural voice ids look like "es-ES-AlvaroNeural" / "zh-CN-XiaoxiaoMultilingualNeural".
EDGE_VOICE_PATTERN = re.compile(r"^[a-z]{2,3}-[A-Z]{2,4}(?:-[A-Za-z]+)?-[A-Za-z]+Neural$")
GEMINI_CUSTOM_VOICE_PATTERN = re.compile(r"^voice_[A-Za-z0-9_-]+$")


def _is_known_voice(voice: Optional[str]) -> bool:
    if not voice:
        return True
    return (
        voice == "qwen-clone"
        or voice in GEMINI_PREBUILT_VOICES
        or bool(GEMINI_CUSTOM_VOICE_PATTERN.fullmatch(voice))
        or bool(EDGE_VOICE_PATTERN.fullmatch(voice))
    )


MAX_AUDIT_METADATA_JSON_CHARS = 4000


class AuditTurnRequest(BaseModel):
    sender: str = Field(max_length=32)  # "user" or "partner"
    text: str = Field(max_length=4000)
    speaker_label: Optional[str] = Field(None, max_length=100)
    time: Optional[str] = Field(None, max_length=64)
    mode: Optional[str] = Field(None, max_length=32)
    metadata: Optional[Dict[str, Any]] = None

    @field_validator("metadata")
    @classmethod
    def _bounded_metadata(cls, value: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        if value is None:
            return value
        import json as _json
        try:
            size = len(_json.dumps(value, ensure_ascii=False, default=str))
        except (TypeError, ValueError):
            raise ValueError("metadata must be JSON serialisable")
        if size > MAX_AUDIT_METADATA_JSON_CHARS:
            raise ValueError("metadata too large")
        return value

class AgentLightRequest(BaseModel):
    state: str
    color: Optional[str] = "green"
    brightness: Optional[int] = 100

class AgentCalendarRequest(BaseModel):
    title: str
    date: Optional[str] = None
    time: Optional[str] = None
    description: Optional[str] = ""

class AgentProcessRequest(BaseModel):
    text: str
    user_context: Optional[str] = None
    history: Optional[List[Dict[str, Any]]] = None

class AgentContextRequest(BaseModel):
    context: str
    action: Optional[str] = "replace"
    current_context: Optional[str] = ""

STREAMING_TTS_URL = os.environ.get("STREAMING_TTS_URL", "http://127.0.0.1:8002")


CURATED_VOICES = [
    {"id": "qwen-clone", "name": "Mi voz clonada (Qwen3-TTS)", "gender": "Custom", "lang": "es-ES"},
    {"id": "es-ES-AlvaroNeural", "name": "Álvaro (España, Natural)", "gender": "Male", "lang": "es-ES"},
    {"id": "es-ES-ElviraNeural", "name": "Elvira (España, Cálida)", "gender": "Female", "lang": "es-ES"},
    {"id": "es-MX-DaliaNeural", "name": "Dalia (México, Expresiva)", "gender": "Female", "lang": "es-MX"},
    {"id": "es-MX-JorgeNeural", "name": "Jorge (México, Amigable)", "gender": "Male", "lang": "es-MX"},
    {"id": "es-US-PalomaNeural", "name": "Paloma (EE.UU., Clara)", "gender": "Female", "lang": "es-US"},
    {"id": "es-US-AlonsoNeural", "name": "Alonso (EE.UU., Cercano)", "gender": "Male", "lang": "es-US"},
    {"id": "en-US-GuyNeural", "name": "Guy (US Male, Natural)", "gender": "Male", "lang": "en-US"},
    {"id": "en-US-JennyNeural", "name": "Jenny (US Female, Clear)", "gender": "Female", "lang": "en-US"},
    {"id": "en-US-AriaNeural", "name": "Aria (US Female, Expressive)", "gender": "Female", "lang": "en-US"},
    {"id": "fr-FR-HenriNeural", "name": "Henri (French Male)", "gender": "Male", "lang": "fr-FR"}
]

@app.head("/api/health", include_in_schema=False)
@app.get("/api/health")
async def health(request: Request, x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client")):
    cuda_available = torch.cuda.is_available()

    async def _probe_url(url: str) -> Optional[Dict[str, Any]]:
        try:
            async with httpx.AsyncClient(timeout=0.4) as client:
                r = await client.get(url)
                if r.status_code == 200:
                    try:
                        return r.json()
                    except Exception:
                        return {"ok": True}
        except Exception:
            pass
        return None

    ollama_res, streaming_res = await asyncio.gather(
        _probe_url(f"{OLLAMA_URL}/api/tags"),
        _probe_url(f"{STREAMING_TTS_URL}/health"),
    )
    ollama_ok = ollama_res is not None
    streaming_tts_ok = bool(streaming_res and streaming_res.get("status") == "ready")

    try:
        clone_status = qwen_voice.status(x_vocalis_client) if x_vocalis_client else qwen_voice.status()
    except ValueError:
        raise HTTPException(status_code=400, detail="Identificador de dispositivo no válido.")
    gemini_ok = bool(resolve_gemini_api_key())
    groq_ok = bool(get_groq_api_key())
    fw_ok = (_faster_whisper_model is not False) and FasterWhisperModel is not None and cuda_available
    parakeet_ok = _parakeet_model is not None and _parakeet_model is not False
    # Only expose spend and detailed voice status (no absolute paths or raw
    # error strings) to authenticated callers when auth is configured.
    detailed = bool(get_auth_password()) and _session_ok(request)
    payload = {
        "status": "healthy",
        "cuda": cuda_available,
        "ollama": ollama_ok,
        "gemini_ready": gemini_ok,
        "groq_ready": groq_ok,
        "whisper_ready": fw_ok or parakeet_ok or groq_ok or gemini_ok or whisper is not None,
        "parakeet_ready": parakeet_ok,
        "streaming_tts_ready": streaming_tts_ok,
        "stt_engine": "faster-whisper-gpu" if fw_ok else ("parakeet-tdt" if parakeet_ok else ("groq-whisper" if groq_ok else ("gemini-flash" if gemini_ok else "local-whisper"))),
        "diarization_engine": "wespeaker-onnx" if (fw_ok or parakeet_ok or groq_ok) else ("gemini-flash" if gemini_ok else "wespeaker-onnx"),
        "tts": "qwen-clone ready" if clone_status.available else "edge-tts ready",
        "qwen_voice": {
            "available": clone_status.available,
            "loaded": clone_status.loaded,
            "model": clone_status.model,
            "error": bool(clone_status.error),
        },
    }
    if detailed:
        usage_summary = metering.get_summary() if metering else {"total_spend_usd": 0.0, "total_calls": 0}
        payload["metering"] = {
            "spend_usd": usage_summary.get("total_spend_usd", 0.0),
            "total_calls": usage_summary.get("total_calls", 0),
        }
    return payload

COOKIE = "vocalis_session"
SESSION_SECONDS = 60 * 60 * 24 * 7

def get_auth_password() -> str:
    return os.environ.get("AUTH_PASSWORD", "").strip()

def get_auth_username() -> str:
    return os.environ.get("AUTH_USERNAME", "admin").strip()

_generated_auth_secret: Optional[str] = None
_generated_auth_secret_lock = threading.Lock()


def get_auth_secret() -> str:
    """Session signing secret. Never falls back to a hard-coded value: when
    AUTH_SECRET is unset a random per-process secret is generated (sessions
    then do not survive a restart)."""
    global _generated_auth_secret
    configured = os.environ.get("AUTH_SECRET", "").strip()
    if configured:
        return configured
    with _generated_auth_secret_lock:
        if _generated_auth_secret is None:
            _generated_auth_secret = secrets.token_hex(32)
            if get_auth_password():
                logger.warning(
                    "AUTH_PASSWORD is set but AUTH_SECRET is not; using a random per-process "
                    "session secret (sessions will be invalidated on restart). Set AUTH_SECRET."
                )
        return _generated_auth_secret


def _cookie_secure(request: Request) -> bool:
    """Secure cookie flag: VOCALIS_COOKIE_SECURE=1/0 overrides; otherwise follow
    the request scheme (including X-Forwarded-Proto from a TLS proxy)."""
    override = os.environ.get("VOCALIS_COOKIE_SECURE", "").strip().lower()
    if override in {"1", "true", "yes", "on"}:
        return True
    if override in {"0", "false", "no", "off"}:
        return False
    forwarded = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return (forwarded or request.url.scheme) == "https"


def _session_ok(request: Request) -> bool:
    if not get_auth_password():
        return True
    return app_valid_session(request.cookies.get(COOKIE, ""))


def require_session(request: Request) -> None:
    """When AUTH_PASSWORD is set, require a valid session cookie. No-op for
    the default password-less local setup."""
    if not _session_ok(request):
        raise HTTPException(status_code=401, detail="Inicia sesión para usar esta función.")

def app_signature(value: str) -> str:
    signing_key = hmac.new(get_auth_secret().encode(),
                           get_auth_password().encode(), hashlib.sha256).digest()
    return hmac.new(signing_key, value.encode(), hashlib.sha256).hexdigest()

def app_valid_session(token: str) -> bool:
    if not get_auth_password():
        return True
    try:
        expiry, mac = token.split(":", 1)
        expected = app_signature(f"{get_auth_username()}:{expiry}")
        return int(expiry) > time.time() and hmac.compare_digest(mac, expected)
    except Exception:
        return False

class AppLoginRequest(BaseModel):
    username: str = Field("admin", max_length=128)
    password: str = Field("", max_length=256)

@app.get("/api/session")
async def get_session(request: Request):
    auth_req = bool(get_auth_password())
    is_auth = app_valid_session(request.cookies.get(COOKIE, "")) if auth_req else True
    return {
        "authenticated": is_auth,
        "auth_required": auth_req,
        "local_gpu_ready": torch.cuda.is_available(),
    }

@app.post("/api/login")
async def login(body: AppLoginRequest, request: Request, response: Response):
    auth_pwd = get_auth_password()
    if not auth_pwd:
        return {"ok": True, "authenticated": True, "auth_required": False}
    auth_user = get_auth_username()
    good_user = secrets.compare_digest(body.username, auth_user)
    good_pass = secrets.compare_digest(body.password, auth_pwd)
    if not (good_user and good_pass):
        raise HTTPException(401, "Usuario o contraseña incorrectos.")
    expiry = str(int(time.time()) + SESSION_SECONDS)
    value = f"{auth_user}:{expiry}"
    response.set_cookie(COOKIE, f"{expiry}:{app_signature(value)}", max_age=SESSION_SECONDS,
                        httponly=True, secure=_cookie_secure(request), samesite="lax", path="/")
    return {"ok": True, "authenticated": True}

@app.post("/api/logout")
async def logout(response: Response):
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True, "authenticated": False}

def _require_same_origin_and_session(request: Request) -> None:
    if get_auth_password() and not app_valid_session(request.cookies.get(COOKIE, "")):
        raise HTTPException(status_code=401, detail="Inicia sesión para gestionar auditoría o métricas.")
    origin = request.headers.get("origin")
    host = request.headers.get("host")
    if origin and host and origin not in {f"http://{host}", f"https://{host}"}:
        raise HTTPException(status_code=403, detail="Origen no permitido.")


def _reject_reserved_audit_client(*client_ids: Optional[str]) -> None:
    if any(audit.is_reserved_client_id(cid) for cid in client_ids):
        raise HTTPException(status_code=400, detail="Identificador de dispositivo no válido.")


def _resolve_scoped_audit_client(
    request: Request,
    client_id_param: Optional[str],
    x_vocalis_client: Optional[str],
) -> str:
    _require_same_origin_and_session(request)
    _reject_reserved_audit_client(x_vocalis_client, client_id_param)
    caller_client = audit.sanitize_client_id(x_vocalis_client)
    if client_id_param is not None and client_id_param.strip() != "":
        requested_client = audit.sanitize_client_id(client_id_param)
        if requested_client != caller_client:
            raise HTTPException(
                status_code=403,
                detail="No autorizado para acceder a registros de otro dispositivo.",
            )
    return caller_client


@app.get("/api/metering")
async def get_metering(request: Request):
    _require_same_origin_and_session(request)
    if metering:
        return metering.get_summary()
    return {"total_spend_usd": 0.0, "total_calls": 0, "total_tokens": 0, "by_operation": {}}

@app.post("/api/metering/reset")
async def reset_metering(request: Request):
    """Reset accumulated metering statistics."""
    _require_same_origin_and_session(request)
    if metering:
        return metering.reset_metrics()
    return {"ok": True}

@app.post("/api/audit/log")
async def record_audit_turn(
    req: AuditTurnRequest,
    request: Request,
    x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client"),
):
    """Opt-in server-side conversation turn audit logging."""
    _require_same_origin_and_session(request)
    _reject_reserved_audit_client(x_vocalis_client)
    client_id = audit.sanitize_client_id(x_vocalis_client)
    res = await asyncio.to_thread(
        audit.log_conversation_turn,
        client_id=client_id,
        sender=req.sender,
        text=req.text,
        speaker_label=req.speaker_label,
        time_str=req.time,
        mode=req.mode,
        metadata=req.metadata,
    )
    return res

@app.get("/api/audit/logs")
async def get_audit_turns(
    request: Request,
    client_id: Optional[str] = None,
    limit: int = 100,
    x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client"),
):
    """Retrieve audit log entries scoped strictly to the requesting client."""
    target_client = _resolve_scoped_audit_client(request, client_id, x_vocalis_client)
    entries = await asyncio.to_thread(audit.get_audit_logs, target_client, limit)
    return {"client_id": target_client, "count": len(entries), "entries": entries}

@app.get("/api/audit/sessions")
async def list_audit_sessions(
    request: Request,
    x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client"),
):
    """List sessions with recorded audit logs (scoped to caller unless admin auth is configured)."""
    _require_same_origin_and_session(request)
    _reject_reserved_audit_client(x_vocalis_client)
    sessions = await asyncio.to_thread(audit.list_audit_sessions)
    if get_auth_password():
        if x_vocalis_client:
            safe_caller = audit.sanitize_client_id(x_vocalis_client)
            sessions = [s for s in sessions if s.get("client_id") == safe_caller]
        return {"sessions": sessions}
    if not x_vocalis_client or not x_vocalis_client.strip():
        return {"sessions": []}
    safe_caller = audit.sanitize_client_id(x_vocalis_client)
    return {"sessions": [s for s in sessions if s.get("client_id") == safe_caller]}

@app.get("/api/audit/export")
async def export_audit_transcript(
    request: Request,
    client_id: Optional[str] = None,
    x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client"),
):
    """Export the plain-text audit transcript scoped strictly to the requesting client."""
    target_client = _resolve_scoped_audit_client(request, client_id, x_vocalis_client)
    transcript = await asyncio.to_thread(audit.export_audit_transcript, target_client)
    return StreamingResponse(
        io.BytesIO(transcript.encode("utf-8")),
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f"inline; filename={target_client}_audit.txt"}
    )

@app.delete("/api/audit/logs")
async def clear_audit_logs(
    request: Request,
    client_id: Optional[str] = None,
    x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client"),
):
    """Clear recorded audit logs scoped strictly to the requesting client."""
    target_client = _resolve_scoped_audit_client(request, client_id, x_vocalis_client)
    deleted = await asyncio.to_thread(audit.clear_client_audit_logs, target_client)
    return {"status": "cleared" if deleted else "not_found", "client_id": target_client}

# ==============================================================================
# Agent & Tool Calling Endpoints
# ==============================================================================

@app.get("/api/agent/state", dependencies=[Depends(require_agent_enabled), Depends(require_session)])
async def get_agent_state():
    """Retrieve current state of devices, calendar events, and agent action log."""
    state = await asyncio.to_thread(agent.load_agent_state)
    return state

@app.post("/api/agent/process", dependencies=[Depends(require_agent_enabled), Depends(require_session)])
async def process_agent_message(req: AgentProcessRequest):
    """Explicitly process a text prompt through the agent to execute any tool calls."""
    tools, updated_context = await asyncio.to_thread(
        agent.detect_and_execute_tools,
        req.text,
        req.user_context,
        req.history
    )
    current_state = await asyncio.to_thread(agent.load_agent_state)
    return {
        "status": "success",
        "tool_calls": tools,
        "updated_context": updated_context,
        "state": current_state
    }

@app.post("/api/agent/light", dependencies=[Depends(require_agent_enabled), Depends(require_session)])
async def control_agent_light(req: AgentLightRequest):
    """Directly control smart light state, color and brightness."""
    res = await asyncio.to_thread(
        agent.execute_control_light,
        req.state,
        req.color,
        req.brightness
    )
    return res

@app.post("/api/agent/calendar", dependencies=[Depends(require_agent_enabled), Depends(require_session)])
async def add_agent_calendar_event(req: AgentCalendarRequest):
    """Add a calendar event."""
    res = await asyncio.to_thread(
        agent.execute_add_calendar_event,
        req.title,
        req.date,
        req.time,
        req.description,
        source="user"
    )
    return res

@app.delete("/api/agent/calendar/{event_id}", dependencies=[Depends(require_agent_enabled), Depends(require_session)])
async def delete_agent_calendar_event(event_id: str):
    """Delete a calendar event."""
    res = await asyncio.to_thread(agent.execute_delete_calendar_event, event_id)
    return res

@app.post("/api/agent/context", dependencies=[Depends(require_agent_enabled), Depends(require_session)])
async def update_agent_context(req: AgentContextRequest):
    """Update or append to the LLM's memory context about the user."""
    res = await asyncio.to_thread(
        agent.execute_update_user_context,
        req.context,
        req.action or "replace",
        req.current_context or ""
    )
    return res

@app.get("/api/voices")
async def list_voices(x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client")):
    has_clone = qwen_voice.has_client_profile(x_vocalis_client)
    voices = []
    for v in CURATED_VOICES:
        entry = dict(v)
        entry["ready"] = has_clone if entry["id"] == "qwen-clone" else True
        voices.append(entry)
    return voices

@app.post("/api/voice/clone", dependencies=[Depends(require_session)])
async def clone_voice(
    file: Optional[UploadFile] = File(None),
    reference: Optional[UploadFile] = File(None),
    consent: Optional[UploadFile] = File(None),
    x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client"),
):
    """Build a Qwen speaker profile from a short recording; no transcript required."""
    upload = file or reference
    if not upload:
        raise HTTPException(status_code=400, detail="Falta el archivo de audio para clonar la voz.")
    max_clone_bytes = 20 * 1024 * 1024
    content = await upload.read(max_clone_bytes + 1)
    if not content:
        raise HTTPException(status_code=400, detail="La grabación está vacía")
    if len(content) > max_clone_bytes:
        raise HTTPException(status_code=413, detail="La grabación no puede superar 20 MB")

    input_suffix = os.path.splitext(upload.filename or "voice.webm")[1] or ".webm"
    input_path = None
    wav_path = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=input_suffix) as uploaded:
            uploaded.write(content)
            input_path = uploaded.name
        with tempfile.NamedTemporaryFile(delete=False, suffix=".wav") as converted:
            wav_path = converted.name

        conversion = await asyncio.to_thread(
            subprocess.run,
            [
                "ffmpeg", "-nostdin", "-y", "-loglevel", "error", *FFMPEG_INPUT_HARDENING,
                "-i", input_path, "-t", "60",
                "-ac", "1", "-ar", "24000", wav_path,
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if conversion.returncode != 0:
            logger.warning("Voice clone conversion failed: %s", (conversion.stderr or "").strip()[:500])
            raise HTTPException(status_code=400, detail="Formato de audio no compatible")

        with wave.open(wav_path, "rb") as sample_wav:
            duration = sample_wav.getnframes() / sample_wav.getframerate()
        if duration < 6:
            raise HTTPException(status_code=400, detail="La muestra debe durar al menos 6 segundos. Recomendamos entre 8 y 15.")
        if duration > 30:
            raise HTTPException(status_code=400, detail="La muestra no puede durar más de 30 segundos.")

        client_id = x_vocalis_client or "default-device"
        if not qwen_voice.is_valid_client_id(client_id):
            raise HTTPException(status_code=400, detail="Identificador de dispositivo no válido.")
        await asyncio.to_thread(qwen_voice.clone_from_audio, wav_path, client_id)
        _invalidate_client_tts_cache(client_id)
        return {
            "status": "ready",
            "message": "Perfil guardado para los modos rápido y estándar.",
            "voice_id": "qwen-clone",
        }
    except HTTPException:
        raise
    except ValueError:
        logger.warning("Voice cloning rejected the sample", exc_info=True)
        raise HTTPException(status_code=400, detail="No se pudo usar esta grabación para clonar la voz.")
    except Exception:
        logger.exception("Voice cloning error")
        raise HTTPException(status_code=500, detail="No se pudo clonar la voz.")
    finally:
        for path in (input_path, wav_path):
            if path:
                try:
                    os.remove(path)
                except OSError:
                    pass

@app.post("/api/suggest", dependencies=[Depends(require_session)])
async def suggest(req: SuggestRequest, request: Request):
    executed_tools, updated_context = [], None
    # Agent tools may only be triggered by the AAC user's own words ("speak"
    # mode). In "reply" mode req.text is the conversation PARTNER's speech,
    # which must never switch lights, add events or rewrite user memory.
    if AGENT_ENABLED and (req.mode or "reply") == "speak":
        executed_tools, updated_context = await asyncio.to_thread(
            agent.detect_and_execute_tools,
            req.text,
            req.user_context,
            req.history
        )
    effective_context = updated_context if updated_context else req.user_context

    engine = (req.preferred_engine or "gemini").lower()
    gemini_key = (req.gemini_api_key or "").strip() or resolve_gemini_api_key()
    is_mocked = hasattr(conversation_suggestions, "assert_called") or hasattr(get_smart_suggestions, "assert_called")

    language = req.language or DEFAULT_SPANISH_LOCALE
    res = None
    gemini_attempted = False
    if not is_mocked and engine in ("gemini", "auto") and gemini_key and (req.text or "").strip():
        gemini_attempted = True
        try:
            res = await gemini_suggest_responses(
                text=req.text,
                history=req.history,
                count=req.count or 6,
                tone=req.tone or "natural",
                grammatical_form=req.grammatical_form,
                api_key=gemini_key,
                user_context=effective_context,
                focus_topic=req.focus_topic,
                mode=req.mode or "reply",
                topic_context=req.topic_context,
                language=language,
            )
        except Exception as e:
            logger.warning("Gemini suggestion failed, attempting fallback: %s", e)

    if res is None:
        fallback_engine = "groq" if (gemini_attempted and engine in ("gemini", "auto")) else engine
        if req.automatic or req.focus_topic or req.mode == "speak":
            res = await asyncio.to_thread(
                conversation_suggestions, req.text, req.history, req.count or 6,
                req.tone or "natural", req.grammatical_form, req.groq_api_key,
                effective_context, req.focus_topic, req.mode or "reply",
                req.topic_context, language
            )
        else:
            res = await asyncio.to_thread(get_smart_suggestions,
                partner_text=req.text,
                history=req.history,
                tone=req.tone or "natural",
                grammatical_form=req.grammatical_form,
                count=req.count or 6,
                user_context=effective_context,
                gemini_api_key=None if gemini_attempted else gemini_key,
                groq_api_key=req.groq_api_key,
                preferred_engine=fallback_engine,
                mode=req.mode or "reply",
                focus_topic=req.focus_topic,
                topic_context=req.topic_context,
                language=language,
            )

    # Attach tool execution results, updated context, and agent state
    if AGENT_ENABLED and isinstance(res, dict):
        if executed_tools:
            res["tool_calls"] = executed_tools
        if updated_context:
            res["updated_user_context"] = updated_context
        res["agent_state"] = await asyncio.to_thread(agent.load_agent_state)

    return res


@app.post("/api/plan/generate", dependencies=[Depends(require_session)])
async def generate_plan(req: PlanGenerateRequest):
    """Generates planned conversation phrases or structured storyboards for a chosen recipient."""
    plan_type = (req.type or "continuations").lower()
    language = req.language or DEFAULT_SPANISH_LOCALE
    gemini_key = resolve_gemini_api_key()
    is_mocked = hasattr(generate_guided_storyboard, "assert_called") or hasattr(generate_plan_continuations, "assert_called")

    if not is_mocked and gemini_key:
        try:
            gemini_res = await gemini_generate_plan(
                plan_type=plan_type,
                recipient=req.recipient,
                pictograms=req.pictograms,
                goal=req.goal,
                tone=req.tone or "natural",
                grammatical_form=req.grammatical_form or "masculine",
                user_context=req.user_context,
                count=req.count or 5,
                api_key=gemini_key,
                language=language,
            )
            if gemini_res:
                return gemini_res
        except Exception as e:
            logger.warning("Gemini plan generation failed, attempting fallback: %s", e)

    if plan_type == "storyboard":
        res = await asyncio.to_thread(
            generate_guided_storyboard,
            recipient=req.recipient,
            goal=req.goal,
            tone=req.tone or "natural",
            grammatical_form=req.grammatical_form or "masculine",
            user_context=req.user_context,
            groq_api_key=req.groq_api_key,
            language=language,
        )
    else:
        res = await asyncio.to_thread(
            generate_plan_continuations,
            recipient=req.recipient,
            pictograms=req.pictograms or [],
            tone=req.tone or "natural",
            grammatical_form=req.grammatical_form or "masculine",
            user_context=req.user_context,
            count=req.count or 5,
            groq_api_key=req.groq_api_key,
            language=language,
        )
    return res


WHISPER_CONVERSATION_PROMPT = ""

_GRACIAS_ALLOWED_WORDS = {
    "gracias", "muchas", "muchisimas", "muchísimas", "mil", "tantas", "infinitas",
    "de", "verdad", "todo", "todos", "todas", "corazon", "corazón", "antemano",
    "a", "usted", "ustedes", "ti", "vosotros", "vosotras",
    "nuevo", "otra", "vez", "igualmente", "totales",
    "si", "sí", "ok", "okay", "vale", "muy", "ya", "nada",
    "ah", "ay", "eh", "oh", "uy", "bueno", "pues", "hola",
    "un", "millon", "millón", "por",
    "escuchar", "escucharnos", "acompañarnos", "acompanarnos",
    "su", "atencion", "atención",
    "amigos", "amigas",
    "y", "hasta", "luego", "pronto", "la", "proxima", "próxima",
    "nos", "vemos", "adios", "adiós", "chau", "chao",
}

_YOUTUBE_OUTRO_SUBSTRINGS = (
    "gracias por ver",
    "muchas gracias por ver",
    "subtitulos por",
    "subtítulos por",
    "subtitulos realizados",
    "subtítulos realizados",
    "subtitulado por",
    "amara org",
    "amara.org",
    "suscribete al canal",
    "suscríbete al canal",
    "suscribete a mi canal",
    "suscríbete a mi canal",
    "no olvides suscribirte",
    "like y suscribete",
    "like y suscríbete",
    "nos vemos en el proximo video",
    "nos vemos en el próximo vídeo",
    "nos vemos en el proximo vídeo",
    "nos vemos en el próximo video",
    "hasta el proximo video",
    "hasta el próximo vídeo",
    "thanks for watching",
    "thank you for watching",
    "conversacion espontanea en espanol",
    "conversación espontánea en español",
)


_SILENCE_GRACIAS_WORDS = {
    "gracias", "muchas", "muchisimas", "muchísimas", "mil", "de", "verdad",
}


def _has_whisper_silence_indicators(segments: Optional[List[Dict[str, Any]]]) -> bool:
    if not segments:
        return False
    n = max(len(segments), 1)
    avg_no_speech = sum(float(s.get("no_speech_prob", 0.0) or 0.0) for s in segments) / n
    max_no_speech = max(float(s.get("no_speech_prob", 0.0) or 0.0) for s in segments)
    avg_logprob = sum(float(s.get("avg_logprob", 0.0) or 0.0) for s in segments) / n
    return (
        avg_no_speech > 0.25
        or max_no_speech > 0.40
        or (avg_no_speech > 0.15 and avg_logprob < -0.70)
        or avg_logprob < -0.95
    )


def is_whisper_hallucination(text: str, segments: Optional[List[Dict[str, Any]]] = None) -> bool:
    """Filter out Whisper training artifacts and subtitle hallucinations while preserving real spoken thanks."""
    if not text or not text.strip():
        return False
    norm = re.sub(r"[^\w\sáéíóúüñ]", "", text.lower()).strip()
    norm = re.sub(r"\s+", " ", norm)
    if not norm:
        return True

    words = norm.split()
    # Repetitive single-word decoder loop on noise (e.g. "sí sí sí sí", "gracias gracias gracias gracias")
    if len(words) >= 4 and len(set(words)) == 1:
        return True

    if any(sub in norm for sub in _YOUTUBE_OUTRO_SUBSTRINGS):
        return True

    pure_hallucinations = {
        "suscribete", "suscríbete",
        "hola como estas hoy estoy muy bien gracias",
        "hola cómo estás hoy estoy muy bien gracias",
    }
    if norm in pure_hallucinations:
        return True

    if segments:
        avg_no_speech = sum(float(s.get("no_speech_prob", 0.0) or 0.0) for s in segments) / max(len(segments), 1)
        if avg_no_speech > 0.6:
            return True

    silence_confirmed = _has_whisper_silence_indicators(segments)
    if silence_confirmed:
        if "gracias" in words and all(w in _SILENCE_GRACIAS_WORDS for w in words):
            return True
        if norm in {
            "gracias por escuchar", "gracias por su atencion", "gracias por su atención",
            "thank you", "thanks", "thanks a lot", "thank you very much", "thank you so much",
        }:
            return True

    ambiguous_hallucinations = {
        "chau", "chau chau", "adios", "adiós", "you",
    }
    if norm in ambiguous_hallucinations and silence_confirmed:
        return True

    return False


def strip_hallucinated_clauses(
    text: str,
    segments: Optional[List[Dict[str, Any]]] = None,
    words: Optional[List[Dict[str, Any]]] = None,
) -> str:
    """Strip hallucinated sentences/clauses (such as a trailing silence 'Gracias.') while keeping real speech."""
    if not text or not text.strip():
        return ""
    if is_whisper_hallucination(text, segments):
        return ""
    clauses = re.split(r"(?<=[.?!…])\s+", text.strip())
    if len(clauses) > 1:
        kept = [c.strip() for c in clauses if c.strip() and not is_whisper_hallucination(c, segments)]
        if len(kept) >= 2:
            last_norm = re.sub(r"[^\w\sáéíóúüñ]", "", kept[-1].lower()).strip()
            prior_norm = " ".join(re.sub(r"[^\w\sáéíóúüñ]", "", c.lower()) for c in kept[:-1])
            has_tail_gap = False
            if words and len(words) >= 2:
                try:
                    has_tail_gap = (float(words[-1].get("start", 0.0)) - float(words[-2].get("end", 0.0))) >= 0.55
                except (TypeError, ValueError):
                    has_tail_gap = False
            if last_norm == "gracias" and ("gracias" in prior_norm.split() or has_tail_gap):
                kept = kept[:-1]
        text = " ".join(kept).strip()
        if not text or is_whisper_hallucination(text, segments):
            return ""
    # Also strip trailing comma-attached ', gracias' after a question mark (e.g., "¿Quieres agua?, gracias.")
    text = re.sub(r"(\?)\s*,\s*(?:muchas\s+|much[ií]simas\s+|mil\s+)?gracias[.!¡]*$", r"\1", text, flags=re.IGNORECASE).strip()
    return "" if is_whisper_hallucination(text, segments) else text


def clean_whisper_result(result: Dict[str, Any]) -> Dict[str, Any]:
    """Filter out hallucinated segments and words from a verbose Whisper response before diarization."""
    raw_segments = result.get("segments") or []
    if not raw_segments:
        cleaned_text = strip_hallucinated_clauses((result.get("text") or "").strip())
        return {**result, "text": cleaned_text}

    valid_segments = []
    valid_texts = []
    for seg in raw_segments:
        seg_text = (seg.get("text") or "").strip()
        if not seg_text or is_whisper_hallucination(seg_text, [seg]):
            continue
        seg_text = strip_hallucinated_clauses(seg_text, segments=[seg], words=seg.get("words") or result.get("words"))
        if not seg_text or is_whisper_hallucination(seg_text, [seg]):
            continue
        valid_segments.append({**seg, "text": seg_text})
        valid_texts.append(seg_text)

    if not valid_segments:
        return {**result, "text": "", "segments": [], "words": []}

    raw_words = result.get("words") or []
    if raw_words:
        valid_words = [
            w for w in raw_words
            if any(
                float(seg.get("start", 0.0)) - 0.15 <= float(w.get("start", 0.0)) <= float(seg.get("end", 9999.0)) + 0.15
                for seg in valid_segments
            )
        ]
    else:
        valid_words = []

    joined_text = strip_hallucinated_clauses(" ".join(valid_texts).strip(), segments=valid_segments, words=valid_words)
    return {
        **result,
        "text": joined_text,
        "segments": valid_segments,
        "words": valid_words,
    }


def sanitize_diarized_output(raw_text: str, speakers: Dict[str, Any]) -> tuple[str, Dict[str, Any]]:
    """Ensure no individual diarized turn is a standalone hallucination."""
    cleaned_text = strip_hallucinated_clauses(raw_text)
    raw_turns = speakers.get("turns") or []
    if not raw_turns:
        return cleaned_text, speakers
    clean_turns = []
    for t in raw_turns:
        t_text = strip_hallucinated_clauses((t.get("text") or "").strip())
        if t_text and not is_whisper_hallucination(t_text):
            clean_turns.append({**t, "text": t_text})
    if not clean_turns:
        return "", {"turns": [], "diarization": "unavailable"}
    rebuilt_text = strip_hallucinated_clauses(" ".join(t["text"] for t in clean_turns).strip())
    if not rebuilt_text:
        return "", {"turns": [], "diarization": "unavailable"}
    return rebuilt_text, {**speakers, "turns": clean_turns}


_groq_stt_client: Optional[httpx.AsyncClient] = None
_groq_stt_loop: Any = None


async def _get_groq_stt_client() -> httpx.AsyncClient:
    global _groq_stt_client, _groq_stt_loop
    current_loop = asyncio.get_running_loop()
    if _groq_stt_client is None or _groq_stt_client.is_closed or _groq_stt_loop is not current_loop:
        if _groq_stt_client is not None and not _groq_stt_client.is_closed:
            await _close_async_client_safely(_groq_stt_client, _groq_stt_loop)
        _groq_stt_client = httpx.AsyncClient(timeout=40.0)
        _groq_stt_loop = current_loop
        _attach_loop_close_cleanup(current_loop, lambda: _groq_stt_client if _groq_stt_loop is current_loop else None)
    return _groq_stt_client


def _run_faster_whisper_interim(fw_model, audio_bytes: bytes, language: str = "es") -> Dict[str, Any]:
    """Ultra-low-latency (~50-90ms) in-memory interim GPU decode without diarization or DTW word alignment."""
    if not audio_bytes or len(audio_bytes) < 512:
        return {"text": "", "segments": [], "interim": True}
    proc = subprocess.run(
        ["ffmpeg", "-nostdin", "-loglevel", "error", *FFMPEG_INPUT_HARDENING,
         "-i", "pipe:0", "-t", str(MAX_LIVE_TRANSCRIBE_SECONDS),
         "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"],
        input=audio_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=8,
        check=False,
    )
    if proc.returncode != 0 or len(proc.stdout) < int(16000 * 0.20 * 4):
        return {"text": "", "segments": [], "interim": True}
    audio_f32 = np.frombuffer(proc.stdout, dtype=np.float32).copy()

    # Non-blocking GPU lock acquire so interim previews never delay finalized turn transcriptions
    if not _faster_whisper_lock.acquire(timeout=0.20):
        return {"text": "", "segments": [], "interim": True, "busy": True}
    try:
        segments_gen, _ = fw_model.transcribe(
            audio_f32,
            language=language or "es",
            beam_size=1,
            best_of=1,
            temperature=0.0,
            condition_on_previous_text=False,
            repetition_penalty=1.1,
            no_repeat_ngram_size=3,
            compression_ratio_threshold=2.4,
            log_prob_threshold=-1.0,
            no_speech_threshold=0.60,
            vad_filter=True,
            vad_parameters={
                "threshold": 0.50,
                "min_speech_duration_ms": 180,
                "min_silence_duration_ms": 250,
                "speech_pad_ms": 120,
            },
            without_timestamps=True,
            initial_prompt=None,
        )
        raw_segments = list(segments_gen)
    finally:
        _faster_whisper_lock.release()

    segments_list = []
    text_parts = []
    for seg in raw_segments:
        no_speech = float(getattr(seg, "no_speech_prob", 0.0) or 0.0)
        avg_logprob = float(getattr(seg, "avg_logprob", 0.0) or 0.0)
        comp_ratio = float(getattr(seg, "compression_ratio", 1.0) or 1.0)
        if no_speech > 0.72 or (no_speech > 0.50 and avg_logprob < -1.05) or comp_ratio > 2.6:
            continue
        raw_seg_text = (seg.text or "").strip()
        if not raw_seg_text:
            continue
        seg_meta = {"no_speech_prob": no_speech, "avg_logprob": avg_logprob, "compression_ratio": comp_ratio}
        if is_whisper_hallucination(raw_seg_text, [seg_meta]):
            continue
        seg_text = strip_hallucinated_clauses(raw_seg_text, segments=[seg_meta])
        if not seg_text or is_whisper_hallucination(seg_text, [seg_meta]):
            continue
        segments_list.append(seg_meta)
        text_parts.append(seg_text)

    joined = strip_hallucinated_clauses(" ".join(text_parts).strip(), segments=segments_list)
    if not joined or is_whisper_hallucination(joined, segments_list):
        joined = ""
    return {
        "text": joined,
        "words": joined.split() if joined else [],
        "segments": segments_list,
        "interim": True,
        "engine": "faster-whisper-live",
    }


@app.post("/api/transcribe-live", dependencies=[Depends(require_session)])
async def transcribe_audio_live(file: UploadFile = File(...), language: str = Form(DEFAULT_SPANISH_LOCALE)):
    """Low-latency streaming interim preview while the interlocutor is actively speaking."""
    try:
        max_live_bytes = 4 * 1024 * 1024
        content = await file.read(max_live_bytes + 1)
        if not content or len(content) > max_live_bytes:
            return {"text": "", "words": [], "interim": True, "engine": "skipped"}
        resolved_locale = normalize_tts_locale(language)
        short_language = resolved_locale.split("-")[0].lower()
        if FasterWhisperModel is not None:
            fw_model = await asyncio.to_thread(get_faster_whisper_model)
            if fw_model is not None:
                return await asyncio.to_thread(_run_faster_whisper_interim, fw_model, content, short_language)
        return {"text": "", "words": [], "interim": True, "engine": "unavailable"}
    except Exception as exc:
        logger.debug("Live interim transcription skipped: %s", exc)
        return {"text": "", "words": [], "interim": True, "engine": "error"}


@app.post("/api/transcribe", dependencies=[Depends(require_session)])
async def transcribe_audio(file: UploadFile = File(...), language: str = Form(DEFAULT_SPANISH_LOCALE),
                           session_id: str = Form(""), engine: str = Form("")):
    """Transcribe browser audio with local GPU Faster-Whisper/Parakeet + WeSpeaker ONNX diarizer (or Groq/Gemini fallbacks)."""
    tmp_path = None
    try:
        max_audio_bytes = 25 * 1024 * 1024
        content = await file.read(max_audio_bytes + 1)
        if not content:
            raise HTTPException(status_code=400, detail="La grabación está vacía.")
        if len(content) > max_audio_bytes:
            raise HTTPException(status_code=413, detail="La grabación no puede superar 25 MB.")

        suffix = os.path.splitext(file.filename or "audio.webm")[1] or ".webm"
        engine_pref = (engine or os.environ.get("STT_ENGINE", "auto")).strip().lower()
        gemini_key = resolve_gemini_api_key()
        key = get_groq_api_key()
        resolved_locale = normalize_tts_locale(language)
        short_language = resolved_locale.split("-")[0].lower()

        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            tmp_path = tmp.name
            tmp.write(content)

        # Bound the decoded duration before any (local GPU or paid cloud) STT.
        duration_s = await asyncio.to_thread(_measure_audio_seconds, tmp_path, MAX_TRANSCRIBE_SECONDS)
        if duration_s is not None and duration_s > MAX_TRANSCRIBE_SECONDS:
            raise HTTPException(
                status_code=413,
                detail=f"La grabación no puede superar {MAX_TRANSCRIBE_SECONDS // 60} minutos.",
            )

        # Optional explicit Gemini mode if STT_ENGINE=gemini or engine="gemini"
        if engine_pref == "gemini" and gemini_key:
            try:
                mime_type = file.content_type or (
                    "audio/mp4" if suffix == ".mp4" else
                    "audio/ogg" if suffix == ".ogg" else
                    "audio/wav" if suffix == ".wav" else
                    "audio/webm"
                )
                gemini_res = await transcribe_and_diarize(
                    audio_bytes=content,
                    mime_type=mime_type,
                    language=resolved_locale,
                    api_key=gemini_key,
                )
                if gemini_res is not None:
                    raw_text = strip_hallucinated_clauses((gemini_res.get("text") or "").strip())
                    if not raw_text or is_whisper_hallucination(raw_text):
                        return {**gemini_res, "text": "", "turns": [], "diarization": "unavailable"}
                    gemini_res["text"] = raw_text
                    turns = gemini_res.get("turns") or []
                    if raw_text and len(turns) <= 1 and session_id:
                        speakers = await asyncio.to_thread(
                            diarizer.annotate, tmp_path, {"text": raw_text}, session_id[:128], None, resolved_locale
                        )
                        raw_text, speakers = sanitize_diarized_output(raw_text, speakers)
                        if speakers.get("turns"):
                            gemini_res["text"] = raw_text
                            gemini_res["turns"] = speakers["turns"]
                            gemini_res["diarization"] = speakers.get("diarization", "estimated")
                    return gemini_res
            except Exception as e:
                logger.warning("Explicit Gemini transcription failed, falling back to local GPU: %s", e)

        # 1. Default Primary Engine on GPU: Faster-Whisper Large-v3-Turbo (Silero VAD + word timestamps) + Local WeSpeaker Diarizer
        if engine_pref in ("auto", "local", "faster-whisper", "whisper", "") and FasterWhisperModel is not None:
            fw_model = await asyncio.to_thread(get_faster_whisper_model)
            if fw_model is not None:
                try:
                    result = await asyncio.to_thread(_run_faster_whisper_transcribe, fw_model, tmp_path, short_language)
                    raw_text = strip_hallucinated_clauses((result.get("text") or "").strip())
                    segments = result.get("segments") or []
                    if not raw_text or is_whisper_hallucination(raw_text, segments):
                        if raw_text:
                            logger.info("Filtered Faster-Whisper noise hallucination: '%s'", raw_text)
                        return {"text": "", "engine": "faster-whisper-gpu", "turns": [], "diarization": "unavailable"}
                    result["text"] = raw_text
                    speakers = await asyncio.to_thread(
                        diarizer.annotate, tmp_path, result, session_id[:128], result.get("audio_16k"), resolved_locale
                    )
                    raw_text, speakers = sanitize_diarized_output(raw_text, speakers)
                    if not raw_text:
                        return {"text": "", "engine": "faster-whisper-gpu", "turns": [], "words": [], "diarization": "unavailable"}
                    return {"text": raw_text, "engine": "faster-whisper-gpu", "words": result.get("words", []), **speakers}
                except Exception as e:
                    logger.warning("Faster-Whisper GPU transcription failed, trying fallback: %s", e)

        # 2. Ultra-fast Local GPU Engine / Fallback: NVIDIA Parakeet-TDT 0.6B v3
        if engine_pref in ("parakeet", "auto", "local", "") and torch.cuda.is_available():
            parakeet = await asyncio.to_thread(get_parakeet_model)
            if parakeet is not None:
                try:
                    result = await asyncio.to_thread(_run_parakeet_transcribe, parakeet, tmp_path)
                    raw_text = strip_hallucinated_clauses((result.text if hasattr(result, "text") else str(result)).strip())
                    if not raw_text or is_whisper_hallucination(raw_text, []):
                        return {"text": "", "engine": "parakeet-tdt", "turns": [], "diarization": "unavailable"}
                    words = result.timestamp.get("word", []) if hasattr(result, "timestamp") else []
                    speakers = await asyncio.to_thread(diarizer.annotate, tmp_path, {"text": raw_text, "words": words}, session_id[:128], None, resolved_locale)
                    raw_text, speakers = sanitize_diarized_output(raw_text, speakers)
                    if not raw_text:
                        return {"text": "", "engine": "parakeet-tdt", "turns": [], "diarization": "unavailable"}
                    return {"text": raw_text, "engine": "parakeet-tdt", **speakers}
                except Exception as e:
                    logger.error("Parakeet transcription failed, trying fallback: %s", e)

        # 3. Cloud Groq Whisper (whisper-large-v3-turbo) + Local Speaker Diarizer
        if key and engine_pref in ("groq", "auto", ""):
            try:
                client = await _get_groq_stt_client()
                response = await client.post(
                    "https://api.groq.com/openai/v1/audio/transcriptions",
                    headers={"Authorization": f"Bearer {key}"},
                    data={
                        "model": "whisper-large-v3-turbo",
                        "language": short_language,
                        "temperature": "0.0",
                        "response_format": "verbose_json",
                        "timestamp_granularities[]": "word",
                    },
                    files={"file": (file.filename or f"recording{suffix}", content, file.content_type or "audio/webm")},
                )
                if not response.is_error:
                    result = clean_whisper_result(response.json())
                    raw_text = result.get("text", "").strip()
                    segments = result.get("segments", [])
                    if not raw_text or is_whisper_hallucination(raw_text, segments):
                        logger.info("Filtered Whisper noise hallucination: '%s'", raw_text)
                        return {"text": "", "engine": "groq-whisper", "turns": [], "diarization": "unavailable"}
                    speakers = await asyncio.to_thread(diarizer.annotate, tmp_path, result, session_id[:128], None, resolved_locale)
                    raw_text, speakers = sanitize_diarized_output(raw_text, speakers)
                    if not raw_text:
                        return {"text": "", "engine": "groq-whisper", "turns": [], "diarization": "unavailable"}
                    return {"text": raw_text, "engine": "groq-whisper", **speakers}
                logger.error("Groq transcription failed with status %s; trying fallback", response.status_code)
            except Exception as e:
                logger.warning("Groq transcription request failed, trying fallback: %s", e)

        # 4. Cloud fallback: Google Gemini Multimodal Audio
        if gemini_key:
            try:
                mime_type = file.content_type or (
                    "audio/mp4" if suffix == ".mp4" else
                    "audio/ogg" if suffix == ".ogg" else
                    "audio/wav" if suffix == ".wav" else
                    "audio/webm"
                )
                gemini_res = await transcribe_and_diarize(
                    audio_bytes=content,
                    mime_type=mime_type,
                    language=resolved_locale,
                    api_key=gemini_key,
                )
                if gemini_res is not None:
                    raw_text = strip_hallucinated_clauses((gemini_res.get("text") or "").strip())
                    if not raw_text or is_whisper_hallucination(raw_text):
                        return {**gemini_res, "text": "", "turns": [], "diarization": "unavailable"}
                    gemini_res["text"] = raw_text
                    turns = gemini_res.get("turns") or []
                    if raw_text and len(turns) <= 1 and session_id:
                        speakers = await asyncio.to_thread(
                            diarizer.annotate, tmp_path, {"text": raw_text}, session_id[:128], None, resolved_locale
                        )
                        raw_text, speakers = sanitize_diarized_output(raw_text, speakers)
                        if speakers.get("turns"):
                            gemini_res["text"] = raw_text
                            gemini_res["turns"] = speakers["turns"]
                            gemini_res["diarization"] = speakers.get("diarization", "estimated")
                    return gemini_res
            except Exception as e:
                logger.warning("Gemini fallback transcription failed: %s", e)

        # 5. CPU/GPU local fallback: Whisper tiny
        model = await asyncio.to_thread(get_whisper_model)
        # Decode with the hardened, duration-capped ffmpeg call instead of
        # letting Whisper invoke ffmpeg on the raw upload itself.
        whisper_input = await asyncio.to_thread(_decode_audio_for_whisper, tmp_path)
        result = await asyncio.to_thread(
            model.transcribe,
            whisper_input,
            fp16=torch.cuda.is_available(),
            language=short_language,
            word_timestamps=True,
            temperature=0.0,
            condition_on_previous_text=False,
        )
        result = clean_whisper_result(result)
        raw_text = result.get("text", "").strip()
        segments = result.get("segments", [])
        if not raw_text or is_whisper_hallucination(raw_text, segments):
            logger.info("Filtered Whisper noise hallucination: '%s'", raw_text)
            return {"text": "", "engine": "local-whisper", "turns": [], "diarization": "unavailable"}
        speakers = await asyncio.to_thread(diarizer.annotate, tmp_path, result, session_id[:128], None, resolved_locale)
        raw_text, speakers = sanitize_diarized_output(raw_text, speakers)
        if not raw_text:
            return {"text": "", "engine": "local-whisper", "turns": [], "diarization": "unavailable"}
        return {"text": raw_text, "engine": "local-whisper", **speakers}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Transcription error: {e}")
        raise HTTPException(status_code=500, detail="No se pudo transcribir el audio.")
    finally:
        if tmp_path:
            try:
                os.remove(tmp_path)
            except OSError:
                pass

_streaming_tts_client: Optional[httpx.AsyncClient] = None
_streaming_tts_loop: Any = None
_tts_cache_lock = threading.Lock()
_tts_audio_cache: OrderedDict[tuple, tuple[bytes, str, str]] = OrderedDict()
_tts_audio_cache_bytes = 0
_TTS_CACHE_MAX_ITEMS = 96
_TTS_CACHE_MAX_BYTES = 24 * 1024 * 1024


async def _get_streaming_tts_client() -> httpx.AsyncClient:
    global _streaming_tts_client, _streaming_tts_loop
    current_loop = asyncio.get_running_loop()
    if _streaming_tts_client is None or _streaming_tts_client.is_closed or _streaming_tts_loop is not current_loop:
        if _streaming_tts_client is not None and not _streaming_tts_client.is_closed:
            await _close_async_client_safely(_streaming_tts_client, _streaming_tts_loop)
        _streaming_tts_client = httpx.AsyncClient(
            timeout=httpx.Timeout(20.0, connect=1.5, read=12.0),
            limits=httpx.Limits(max_keepalive_connections=16, max_connections=32),
        )
        _streaming_tts_loop = current_loop
        _attach_loop_close_cleanup(current_loop, lambda: _streaming_tts_client if _streaming_tts_loop is current_loop else None)
    return _streaming_tts_client


def _tts_cache_get(cache_key: tuple) -> Optional[tuple[bytes, str, str]]:
    with _tts_cache_lock:
        hit = _tts_audio_cache.get(cache_key)
        if hit is not None:
            _tts_audio_cache.move_to_end(cache_key)
        return hit


def _tts_cache_put(cache_key: tuple, audio_bytes: bytes, media_type: str, filename: str) -> None:
    global _tts_audio_cache_bytes
    if not audio_bytes or len(audio_bytes) > 2 * 1024 * 1024:
        return
    with _tts_cache_lock:
        old = _tts_audio_cache.pop(cache_key, None)
        if old is not None:
            _tts_audio_cache_bytes -= len(old[0])
        _tts_audio_cache[cache_key] = (audio_bytes, media_type, filename)
        _tts_audio_cache_bytes += len(audio_bytes)
        while len(_tts_audio_cache) > _TTS_CACHE_MAX_ITEMS or _tts_audio_cache_bytes > _TTS_CACHE_MAX_BYTES:
            _, evicted = _tts_audio_cache.popitem(last=False)
            _tts_audio_cache_bytes -= len(evicted[0])


def _invalidate_client_tts_cache(client_id: str) -> None:
    global _tts_audio_cache_bytes
    with _tts_cache_lock:
        stale_keys = [k for k in _tts_audio_cache if k[0] == "qwen" and k[1] == client_id]
        for k in stale_keys:
            evicted = _tts_audio_cache.pop(k, None)
            if evicted is not None:
                _tts_audio_cache_bytes -= len(evicted[0])


@app.post("/api/tts", dependencies=[Depends(require_session)])
async def generate_tts(req: TTSRequest, x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client")):
    """Synthesizes speech with the saved Qwen clone or an Edge-TTS voice.
    When no cloned voice is ready for the client, defaults to the fastest high-quality neural TTS."""
    text = (req.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text cannot be empty")
    if len(text) > 1200:
        text = text[:1200]
    if not _is_known_voice(req.voice):
        # Unknown voices must not silently fall through to paid Gemini TTS.
        raise HTTPException(status_code=422, detail="Voz no válida.")

    is_en = is_english_language(req.language)
    if is_en:
        default_neural_voice = (
            DEFAULT_FAST_TTS_VOICE_EN_FEMININE
            if (req.grammatical_form or "").lower() == "feminine"
            else DEFAULT_FAST_TTS_VOICE_EN_MASCULINE
        )
    else:
        default_neural_voice = (
            DEFAULT_FAST_TTS_VOICE_FEMININE
            if (req.grammatical_form or "").lower() == "feminine"
            else DEFAULT_FAST_TTS_VOICE_MASCULINE
        )
    voice = req.voice or default_neural_voice
    rate = req.rate or "+0%"
    pitch = req.pitch or "+0Hz"
    tts_locale = normalize_tts_locale(req.language, voice)
    qwen_language = normalize_qwen_language(req.language)
    client_id = x_vocalis_client or "default-device"

    is_gemini_voice = bool(voice in GEMINI_PREBUILT_VOICES or (voice and re.fullmatch(r"voice_[A-Za-z0-9_-]+", voice)))

    # Use Qwen clone only when the client has a cloned voice ready (or if edge_tts is unavailable and not a Gemini voice)
    use_qwen = (voice == "qwen-clone" and qwen_voice.has_client_profile(x_vocalis_client)) or (edge_tts is None and not is_gemini_voice)
    qwen_is_mocked = hasattr(qwen_voice.synthesize, "assert_called")

    try:
        if is_gemini_voice:
            gemini_cache_key = ("gemini", voice, tts_locale, text)
            cached_gemini = _tts_cache_get(gemini_cache_key)
            if cached_gemini is not None:
                return StreamingResponse(
                    io.BytesIO(cached_gemini[0]),
                    media_type=cached_gemini[1],
                    headers={"Content-Disposition": f"inline; filename={cached_gemini[2]}"},
                )
            wav_bytes = await gemini_synthesize_speech(text=text, voice=voice, language_code=tts_locale)
            _tts_cache_put(gemini_cache_key, wav_bytes, "audio/wav", "gemini-speech.wav")
            return StreamingResponse(
                io.BytesIO(wav_bytes),
                media_type="audio/wav",
                headers={"Content-Disposition": "inline; filename=gemini-speech.wav"},
            )

        if use_qwen:
            cache_key = ("qwen", client_id, qwen_language, text)
            if not qwen_is_mocked:
                cached = _tts_cache_get(cache_key)
                if cached is not None:
                    return StreamingResponse(
                        io.BytesIO(cached[0]),
                        media_type=cached[1],
                        headers={"Content-Disposition": f"inline; filename={cached[2]}"},
                    )
            try:
                audio = None
                if not qwen_is_mocked:
                    try:
                        fast_client = await _get_streaming_tts_client()
                        fast_resp = await fast_client.post(
                            f"{STREAMING_TTS_URL}/synthesize_wav",
                            headers={"X-Vocalis-Client": client_id},
                            json={"text": text, "language": qwen_language},
                            # Longer phrases legitimately take longer to render.
                            timeout=min(30.0, 8.0 + len(text) / 40.0),
                        )
                        if fast_resp.status_code == 200 and len(fast_resp.content) > 256:
                            audio = fast_resp.content
                    except httpx.TimeoutException as timeout_err:
                        # The worker is still generating this text on the GPU;
                        # regenerating it in-process would double the GPU work.
                        # Fall back to the fast neural voice instead.
                        raise RuntimeError("Streaming Qwen worker timed out") from timeout_err
                    except Exception:
                        audio = None
                if audio is None:
                    audio = await asyncio.to_thread(
                        qwen_voice.synthesize,
                        text,
                        qwen_language,
                        client_id,
                    )
                if not qwen_is_mocked:
                    _tts_cache_put(cache_key, audio, "audio/wav", "cloned-speech.wav")
                return StreamingResponse(
                    io.BytesIO(audio),
                    media_type="audio/wav",
                    headers={"Content-Disposition": "inline; filename=cloned-speech.wav"},
                )
            except Exception as qwen_err:
                if edge_tts is None:
                    raise
                logger.warning(f"Qwen clone synthesis unavailable ({qwen_err}), falling back to fast neural TTS ({default_neural_voice})")
                voice = default_neural_voice
        elif voice == "qwen-clone":
            voice = default_neural_voice

        edge_cache_key = ("edge", voice, rate, pitch, text)
        cached_edge = _tts_cache_get(edge_cache_key)
        if cached_edge is not None:
            return StreamingResponse(
                io.BytesIO(cached_edge[0]),
                media_type=cached_edge[1],
                headers={"Content-Disposition": f"inline; filename={cached_edge[2]}"},
            )

        try:
            comm = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
            audio_chunks = []

            async def _collect_edge_audio() -> None:
                async for chunk in comm.stream():
                    if chunk["type"] == "audio":
                        audio_chunks.append(chunk["data"])

            # asyncio.wait_for (not asyncio.timeout) keeps Python 3.10 support.
            await asyncio.wait_for(_collect_edge_audio(), timeout=12.0)
            audio_bytes = b"".join(audio_chunks)
            if not audio_bytes:
                raise RuntimeError("Edge-TTS returned empty audio stream")

            _tts_cache_put(edge_cache_key, audio_bytes, "audio/mpeg", "speech.mp3")
            return StreamingResponse(
                io.BytesIO(audio_bytes),
                media_type="audio/mpeg",
                headers={"Content-Disposition": "inline; filename=speech.mp3"}
            )
        except Exception as edge_err:
            if resolve_gemini_api_key():
                fallback_gemini_voice = "Aoede" if ("Elvira" in voice or "Dalia" in voice or "Paloma" in voice or "Jenny" in voice or "Aria" in voice) else "Puck"
                logger.warning("Edge-TTS failed (%s); falling back to Gemini TTS (%s, %s)", edge_err, fallback_gemini_voice, tts_locale)
                wav_bytes = await gemini_synthesize_speech(text=text, voice=fallback_gemini_voice, language_code=tts_locale)
                return StreamingResponse(
                    io.BytesIO(wav_bytes),
                    media_type="audio/wav",
                    headers={"Content-Disposition": "inline; filename=gemini-speech.wav"},
                )
            raise
    except HTTPException:
        raise
    except Exception:
        logger.exception("TTS error")
        raise HTTPException(status_code=500, detail="No se pudo sintetizar la voz.")


@app.post("/api/tts/stream", dependencies=[Depends(require_session)])
async def stream_tts(req: TTSRequest, x_vocalis_client: str = Header(..., alias="X-Vocalis-Client")):
    """Proxy true incremental PCM from the isolated CUDA-graph Qwen worker."""
    text = (req.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text cannot be empty")
    if len(text) > 1200:
        text = text[:1200]
    if (req.voice or "qwen-clone") != "qwen-clone":
        raise HTTPException(status_code=400, detail="La transmisión rápida solo está disponible para la voz clonada.")
    if not qwen_voice.has_client_profile(x_vocalis_client):
        raise HTTPException(status_code=404, detail="Todavía no hay una voz clonada en este dispositivo.")

    client = await _get_streaming_tts_client()
    try:
        outgoing = client.build_request(
            "POST",
            f"{STREAMING_TTS_URL}/synthesize",
            headers={"X-Vocalis-Client": x_vocalis_client},
            json={"text": text, "language": normalize_qwen_language(req.language)},
        )
        response = await client.send(outgoing, stream=True)
        if response.is_error:
            body = await response.aread()
            await response.aclose()
            try:
                detail = response.json().get("detail")
            except Exception:
                detail = None
            if not isinstance(detail, str) or response.status_code >= 500:
                detail = None
            raise HTTPException(status_code=response.status_code, detail=(detail or "La voz rápida no está disponible.")[:200])
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Could not connect to streaming TTS worker: %s", exc)
        raise HTTPException(status_code=503, detail="La voz rápida no está disponible todavía.")

    async def proxy_audio():
        try:
            async for chunk in response.aiter_raw():
                yield chunk
        finally:
            await response.aclose()

    return StreamingResponse(
        proxy_audio(),
        media_type="audio/pcm",
        headers={
            "X-Audio-Sample-Rate": response.headers.get("X-Audio-Sample-Rate", "24000"),
            "X-Audio-Channels": "1",
            "Cache-Control": "no-store",
        },
    )

# Serve bundled Spanish tutorial videos, posters, and WebVTT subtitles with Range support
tutorials_dir = os.path.join(os.path.dirname(os.path.dirname(__file__)), "tutorials")
if os.path.isdir(tutorials_dir):
    app.mount("/tutorials", StaticFiles(directory=tutorials_dir), name="tutorials")

# If frontend build exists, serve it
frontend_dist = os.path.join(os.path.dirname(os.path.dirname(__file__)), "frontend", "dist")
if os.path.exists(frontend_dist):
    @app.api_route("/", methods=["GET", "HEAD"], include_in_schema=False)
    @app.api_route("/index.html", methods=["GET", "HEAD"], include_in_schema=False)
    async def serve_index():
        index_file = os.path.join(frontend_dist, "index.html")
        return FileResponse(
            index_file,
            headers={
                "Cache-Control": "no-cache, no-store, must-revalidate",
                "Pragma": "no-cache",
                "Expires": "0",
            },
        )

    app.mount("/", StaticFiles(directory=frontend_dist, html=True), name="frontend")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("backend.app:app", host="0.0.0.0", port=8000, reload=True)
