"""
Unified Gemini API Integration for Vocalis AAC (Vercel & Cloud Hosted).

Handles:
- Speech-to-Text (STT) and Speaker Diarization using Gemini Multimodal Audio
- High-quality AAC sentence suggestions (conversation, automatic, and topic callbacks)
- AAC phrase and storyboard planning
- Detailed usage metering and cost tracking
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import os
import re
import time
import wave
import weakref
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

from backend.metering import metering

logger = logging.getLogger("vocalis.gemini")

GEMINI_API_URL = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_FLASH_MODEL = os.environ.get("GEMINI_FLASH_MODEL", "gemini-3.5-flash-lite")
DEFAULT_TTS_MODEL = os.environ.get("GEMINI_TTS_MODEL", "gemini-3.8-flash-tts")
DEFAULT_SPANISH_LOCALE = "es-ES"

GEMINI_PREBUILT_VOICES = (
    "Aoede",
    "Charon",
    "Puck",
    "Kore",
    "Leda",
    "Zephyr",
    "Callirrhoe",
    "Despina",
    "Orus",
    "Sulafat",
    "Schedar",
    "Achird",
)

TONE_INSTRUCTIONS_ES = {
    "casual": "Relajado, cercano, cotidiano y coloquial en español de España (es-ES, castellano peninsular natural).",
    "professional": "Educado, formal, respetuoso y claro en español de España (es-ES).",
    "concise": "Muy breve y directo (entre 3 y 7 palabras por frase) en español de España (es-ES) para hablar rapidísimo.",
    "warm": "Cálido, afectuoso, empático y expresivo en español de España (es-ES).",
    "natural": "Natural, conversacional, fluido y humano en español cotidiano de España (es-ES, castellano peninsular).",
}

TONE_INSTRUCTIONS_EN = {
    "casual": "Relaxed, friendly, everyday conversational English.",
    "professional": "Polite, formal, respectful, and clear English.",
    "concise": "Very brief and direct (3 to 7 words per phrase) in English for fast speaking.",
    "warm": "Warm, affectionate, empathetic, and expressive English.",
    "natural": "Natural, conversational, fluid, everyday human English.",
}

_gemini_http_client: Optional[httpx.AsyncClient] = None
_gemini_http_loop: Any = None
_hooked_loops: "weakref.WeakSet[Any]" = weakref.WeakSet()


def _attach_loop_close_cleanup(loop: Any, get_client_fn) -> None:
    """Ensure pooled AsyncClient transports close cleanly before temporary event loops (e.g. TestClient) close."""
    if loop in _hooked_loops:
        return
    orig_close = getattr(loop, "close", None)
    if not callable(orig_close):
        return

    def _wrapped_close() -> None:
        client = get_client_fn()
        if client is not None and not client.is_closed and not loop.is_closed() and not loop.is_running():
            try:
                loop.run_until_complete(client.aclose())
            except Exception:
                pass
        orig_close()

    try:
        loop.close = _wrapped_close
        _hooked_loops.add(loop)
    except Exception:
        pass


async def _close_async_client_safely(client: Optional[httpx.AsyncClient], client_loop: Any) -> None:
    if client is None or client.is_closed:
        return
    try:
        current_loop = asyncio.get_running_loop()
    except RuntimeError:
        current_loop = None

    if client_loop is current_loop:
        try:
            await client.aclose()
        except Exception:
            pass
        return

    if client_loop is not None and not client_loop.is_closed():
        if client_loop.is_running():
            coro = client.aclose()
            try:
                client_loop.create_task(coro)
                return
            except Exception:
                coro.close()
        else:
            coro = client.aclose()
            try:
                client_loop.run_until_complete(coro)
                return
            except Exception:
                coro.close()

    try:
        await client.aclose()
    except Exception:
        pass


async def _get_gemini_client() -> httpx.AsyncClient:
    global _gemini_http_client, _gemini_http_loop
    current_loop = asyncio.get_running_loop()
    if _gemini_http_client is None or _gemini_http_client.is_closed or _gemini_http_loop is not current_loop:
        if _gemini_http_client is not None and not _gemini_http_client.is_closed:
            await _close_async_client_safely(_gemini_http_client, _gemini_http_loop)
        _gemini_http_client = httpx.AsyncClient(
            timeout=httpx.Timeout(10.0, connect=3.5),
            limits=httpx.Limits(max_keepalive_connections=10, max_connections=20),
        )
        _gemini_http_loop = current_loop
        _attach_loop_close_cleanup(current_loop, lambda: _gemini_http_client if _gemini_http_loop is current_loop else None)
    return _gemini_http_client


async def close_gemini_client() -> None:
    global _gemini_http_client, _gemini_http_loop
    client, loop = _gemini_http_client, _gemini_http_loop
    _gemini_http_client = None
    _gemini_http_loop = None
    await _close_async_client_safely(client, loop)


def ensure_wav_bytes(raw: bytes, sample_rate: int = 24000) -> bytes:
    """Return valid WAV/container bytes without double-wrapping RIFF WAVE responses."""
    if not raw:
        return raw
    if raw[:4] == b"RIFF":
        return raw
    if raw[:3] == b"ID3" or raw[:2] in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2") or raw[:4] in (b"OggS", b"fLaC"):
        return raw
    pcm = raw if len(raw) % 2 == 0 else raw[:-1]
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate or 24000)
        wf.writeframes(pcm)
    return buf.getvalue()


def normalize_tts_locale(language: Optional[str] = DEFAULT_SPANISH_LOCALE, voice: Optional[str] = None) -> str:
    """Normalize TTS/STT locale strings so Spanish defaults unambiguously to Castilian Spain (es-ES)
    while preserving explicit regional overrides (e.g. es-MX, es-US, en-US, fr-FR)."""
    raw = (language or "").strip()
    lower = raw.lower().replace("_", "-")
    voice_str = (voice or "").strip()
    voice_locale_match = re.match(r"^([a-z]{2}-[A-Z]{2})-", voice_str)
    if voice_locale_match and lower in {"", "es", "es-es", "spanish", "español", "espanol"}:
        return voice_locale_match.group(1)
    if lower in {"", "es", "es-es", "spanish", "español", "espanol"}:
        return DEFAULT_SPANISH_LOCALE
    if lower in {"en", "english"}:
        return "en-US"
    if lower in {"fr", "french"}:
        return "fr-FR"
    if re.fullmatch(r"[a-z]{2}-[a-z0-9]{2,3}", lower):
        parts = lower.split("-", 1)
        return f"{parts[0].lower()}-{parts[1].upper()}"
    return raw


def build_castilian_tts_prompt(text: str) -> str:
    """Wrap spoken text in Gemini TTS Director's Notes so synthesis uses native
    Peninsular Spain (es-ES) Castilian pronunciation (/θ/ distinción) without
    ever speaking the director instructions aloud."""
    clean = (text or "").strip()
    if not clean or clean.startswith("# AUDIO PROFILE:"):
        return clean
    return (
        "# AUDIO PROFILE: Comunicador Vocalis (España)\n"
        "## THE SCENE: Conversación cotidiana en Madrid, España.\n"
        "### DIRECTOR'S NOTES\n"
        "Accent: Castilian Peninsular Spanish from Spain (es-ES, Español de España), "
        "with natural Spanish distinción (/θ/ for z, ce, ci — never Latin American seseo).\n"
        "Style: Natural, warm, clear, human conversational delivery. "
        "Read every word of the transcript completely and verbatim.\n"
        "#### TRANSCRIPT\n"
        f"{clean}"
    )


def build_gemini_tts_payload(
    text: str,
    voice: str = "Puck",
    language_code: Optional[str] = DEFAULT_SPANISH_LOCALE,
) -> Dict[str, Any]:
    """Construct a v1beta generateContent AUDIO payload defaulting to Castilian Spain (es-ES)."""
    resolved_locale = normalize_tts_locale(language_code, voice)
    is_castilian = resolved_locale.lower() == "es-es"
    prompt_text = build_castilian_tts_prompt(text) if is_castilian else (text or "").strip()
    voice_cfg: Dict[str, Any]
    if voice and voice.startswith("voice_"):
        voice_cfg = {"voice": voice}
    else:
        voice_cfg = {"prebuiltVoiceConfig": {"voiceName": voice or "Puck"}}
    return {
        "contents": [{"parts": [{"text": prompt_text}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "languageCode": resolved_locale,
                "voiceConfig": voice_cfg,
            },
        },
    }


def extract_gemini_audio_output(result: Dict[str, Any]) -> tuple[bytes, int]:
    """Extract raw audio bytes and sample rate from generateContent (or legacy mocked) responses."""
    inline_part: Optional[Dict[str, Any]] = None
    for cand in result.get("candidates") or []:
        if not isinstance(cand, dict):
            continue
        for part in (cand.get("content") or {}).get("parts") or []:
            if not isinstance(part, dict):
                continue
            cand_inline = part.get("inlineData") or part.get("inline_data")
            if isinstance(cand_inline, dict) and cand_inline.get("data"):
                inline_part = cand_inline
                break
        if inline_part:
            break

    if inline_part is None:
        legacy = result.get("output_audio") or next(
            (
                part
                for step in result.get("steps", [])
                if isinstance(step, dict) and step.get("type") == "model_output"
                for part in step.get("content", [])
                if isinstance(part, dict) and part.get("type") == "audio"
            ),
            None,
        )
        if isinstance(legacy, dict) and legacy.get("data"):
            inline_part = legacy

    if not inline_part or not inline_part.get("data"):
        raise ValueError("Gemini no devolvió audio.")

    raw_audio = base64.b64decode(inline_part["data"])
    mime_hint = str(inline_part.get("mimeType") or inline_part.get("mime_type") or "").lower()
    rate_match = re.search(r"rate=(\d+)", mime_hint)
    sample_rate = int(rate_match.group(1)) if rate_match else 24000
    return raw_audio, sample_rate


async def synthesize_speech(
    text: str,
    voice: str = "Puck",
    language_code: Optional[str] = DEFAULT_SPANISH_LOCALE,
    api_key: Optional[str] = None,
    model: str = DEFAULT_TTS_MODEL,
) -> bytes:
    """Synthesize WAV speech with Gemini TTS (defaulting to Castilian Spain es-ES)."""
    key = (api_key or "").strip() or resolve_gemini_api_key()
    if not key:
        raise ValueError("GEMINI_API_KEY no configurada para síntesis de voz.")
    payload = build_gemini_tts_payload(text=text, voice=voice, language_code=language_code)
    client = await _get_gemini_client()
    t0 = time.time()
    res = await client.post(
        f"{GEMINI_API_URL}/models/{model}:generateContent",
        json=payload,
        headers={"Content-Type": "application/json", "x-goog-api-key": key},
        timeout=30.0,
    )
    res.raise_for_status()
    result = res.json()
    duration_ms = (time.time() - t0) * 1000.0

    usage = result.get("usageMetadata") or result.get("usage") or {}
    in_tokens = usage.get("promptTokenCount") or usage.get("total_input_tokens") or 0
    out_tokens = output_tokens_with_thinking(usage) or usage.get("total_output_tokens") or 0
    metering.record_usage(
        operation="tts",
        model=model,
        input_text_tokens=in_tokens,
        output_audio_tokens=out_tokens,
        duration_ms=duration_ms,
        details={"voice": voice, "language_code": normalize_tts_locale(language_code, voice), "text_chars": len(text or "")},
    )

    raw_audio, sample_rate = extract_gemini_audio_output(result)
    return ensure_wav_bytes(raw_audio, sample_rate)


def _extract_candidate_text(data: Dict[str, Any]) -> str:
    candidates = data.get("candidates") or []
    if not candidates or not isinstance(candidates[0], dict):
        return ""
    content = candidates[0].get("content") or {}
    parts = content.get("parts") or []
    texts = [p.get("text", "") for p in parts if isinstance(p, dict) and p.get("text")]
    return "\n".join(texts).strip()


_no_thinking_cfg_models: set[str] = set()
ANSWERED_MODEL_KEY = "_vocalis_answered_model"


def _is_thinking_config_error(res: Any) -> bool:
    try:
        body = (res.text or "").lower()
    except Exception:
        return False
    return "thinkingconfig" in body or "thinking_config" in body or "thinking" in body


def answered_model(data: Dict[str, Any], default: str = DEFAULT_FLASH_MODEL) -> str:
    """Model that actually produced ``data`` (a fallback model may have answered)."""
    if isinstance(data, dict):
        model = data.get(ANSWERED_MODEL_KEY)
        if isinstance(model, str) and model:
            return model
    return default


def output_tokens_with_thinking(usage: Dict[str, Any]) -> int:
    """Billable output tokens: candidates plus hidden thinking tokens."""
    if not isinstance(usage, dict):
        return 0
    try:
        return int(usage.get("candidatesTokenCount") or 0) + int(usage.get("thoughtsTokenCount") or 0)
    except (TypeError, ValueError):
        return 0


async def _post_gemini_generate(model: str, key: str, payload: Dict[str, Any], timeout: float = 8.5) -> Dict[str, Any]:
    client = await _get_gemini_client()
    models_to_try = [model]
    for fallback_model in ("gemini-2.5-flash-lite", "gemini-2.5-flash"):
        if fallback_model not in models_to_try:
            models_to_try.append(fallback_model)
    last_err: Optional[Exception] = None
    for idx, candidate_model in enumerate(models_to_try):
        url = f"{GEMINI_API_URL}/models/{candidate_model}:generateContent"
        req_headers = {"Content-Type": "application/json", "x-goog-api-key": key}
        attempt_timeout = timeout if idx == 0 else min(timeout, 6.5)
        req_payload = payload
        lower_model = candidate_model.lower()
        # Minimize hidden thinking tokens on Flash / Flash-Lite models for ultra-low TTFT
        if "flash" in lower_model and candidate_model not in _no_thinking_cfg_models:
            gen_cfg = dict(payload.get("generationConfig") or {})
            if "gemini-2.5" in lower_model:
                gen_cfg.setdefault("thinkingConfig", {"thinkingBudget": 0})
            else:
                gen_cfg.setdefault("thinkingConfig", {"thinkingLevel": "MINIMAL"})
            req_payload = {**payload, "generationConfig": gen_cfg}
        try:
            res = await client.post(
                url,
                json=req_payload,
                headers=req_headers,
                timeout=attempt_timeout,
            )
            if (
                res.status_code == 400
                and "thinkingConfig" in req_payload.get("generationConfig", {})
                and _is_thinking_config_error(res)
            ):
                # Only remember the incompatibility when Gemini actually rejected
                # the thinking config, never for unrelated 400s (e.g. a bad
                # client-supplied API key) that would poison this global set.
                _no_thinking_cfg_models.add(candidate_model)
                fallback_cfg = {k: v for k, v in req_payload["generationConfig"].items() if k != "thinkingConfig"}
                res = await client.post(
                    url,
                    json={**payload, "generationConfig": fallback_cfg},
                    headers=req_headers,
                    timeout=attempt_timeout,
                )
            res.raise_for_status()
            data = res.json()
            if isinstance(data, dict):
                # Record which model actually answered so metering is accurate.
                data[ANSWERED_MODEL_KEY] = candidate_model
            return data
        except Exception as e:
            last_err = e
            logger.warning("Gemini call on %s failed (%s), trying next model if available", candidate_model, e)
            if idx >= 1 and isinstance(e, httpx.TimeoutException):
                break
    if last_err:
        raise last_err
    raise RuntimeError("No Gemini model succeeded")


def resolve_gemini_api_key() -> str:
    """Resolve the Gemini API key from environment, .env files, or standard local fallbacks."""
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if key:
        return key

    here = Path(__file__).resolve()
    search_dirs = [here.parent.parent, Path.cwd()]
    # The shared kit root sits four levels up in the dev checkout; in Docker
    # (/app/backend) or serverless (/var/task/backend) it does not exist.
    if len(here.parents) > 4:
        search_dirs.append(here.parents[4])
    for d in search_dirs:
        env_file = (d / ".env") if (d / ".env").is_file() else (d / ".env.shared")
        if env_file.is_file():
            try:
                with open(env_file, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if line.startswith("GEMINI_API_KEY="):
                            val = line.split("=", 1)[1].strip().strip("\"'")
                            if val:
                                return val
            except Exception:
                pass
    return ""


_GEMINI_BOILERPLATE_SUBSTRINGS = (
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
    "hasta el proximo video",
    "hasta el próximo vídeo",
    "thanks for watching",
    "thank you for watching",
    "conversacion espontanea en espanol",
    "conversación espontánea en español",
)

_GEMINI_EXACT_HALLUCINATIONS = {
    "suscribete",
    "suscríbete",
    "hola como estas hoy estoy muy bien gracias",
    "hola cómo estás hoy estoy muy bien gracias",
}


def _is_gemini_hallucination(text: str) -> bool:
    if not text or not text.strip():
        return True
    norm = re.sub(r"[^\w\sáéíóúüñ]", "", text.lower()).strip()
    norm = re.sub(r"\s+", " ", norm)
    if not norm:
        return True
    words = norm.split()
    if len(words) >= 4 and len(set(words)) == 1:
        return True
    if norm in _GEMINI_EXACT_HALLUCINATIONS:
        return True
    if any(s in norm for s in _GEMINI_BOILERPLATE_SUBSTRINGS):
        return True
    return False


def _strip_gemini_hallucinated_clauses(text: str) -> str:
    if not text or not text.strip() or _is_gemini_hallucination(text):
        return ""
    clauses = re.split(r"(?<=[.?!…])\s+", text.strip())
    if len(clauses) > 1:
        kept = [c.strip() for c in clauses if c.strip() and not _is_gemini_hallucination(c)]
        text = " ".join(kept).strip()
        if not text or _is_gemini_hallucination(text):
            return ""
    text = re.sub(r"(\?)\s*,\s*(?:muchas\s+|much[ií]simas\s+|mil\s+)?gracias[.!¡]*$", r"\1", text, flags=re.IGNORECASE).strip()
    return "" if _is_gemini_hallucination(text) else text


# ------------------------------------------------------------------------------
# 1. Speech-to-Text & Diarization
# ------------------------------------------------------------------------------
async def transcribe_and_diarize(
    audio_bytes: bytes,
    mime_type: str = "audio/webm",
    language: str = DEFAULT_SPANISH_LOCALE,
    api_key: Optional[str] = None,
) -> Dict[str, Any]:
    """Transcribes audio and diarizes distinct speakers using Gemini Flash Audio."""
    key = (api_key or "").strip() or resolve_gemini_api_key()
    if not key:
        raise ValueError("GEMINI_API_KEY no está configurada para transcripción.")

    clean_mime = mime_type.split(";")[0].strip().lower()
    if clean_mime not in {"audio/webm", "audio/mp4", "audio/ogg", "audio/wav", "audio/mpeg", "audio/x-m4a"}:
        clean_mime = "audio/webm"

    resolved_locale = normalize_tts_locale(language)
    is_en = resolved_locale.lower().startswith("en")
    locale_hint = (
        "español de España (es-ES, castellano peninsular)"
        if resolved_locale.lower() == "es-es"
        else f"el idioma configurado ({resolved_locale})"
    )

    b64_audio = base64.b64encode(audio_bytes).decode("ascii")

    if is_en:
        prompt = f"""You are a specialized speech transcription and speaker diarization system in English ({resolved_locale}) for a real-time augmentative and alternative communication (AAC) app.
Your goal is to accurately transcribe what was spoken in the audio and identify which speaker said each turn.

KEY INSTRUCTIONS:
1. Transcribe faithfully what was spoken in natural English ({resolved_locale}) without inventing or altering spoken words.
2. Identify and separate distinct speakers in the audio (e.g., Speaker 1, Speaker 2, etc.).
3. If only one person speaks, assign all content to "speaker": 1, "speaker_label": "Speaker 1".
4. If two or more people are speaking, separate them into chronological turns in 'turns'.
5. If the audio contains ONLY silence, background music, noise, throat clearing, or test tones with no intelligible speech, return "text": "" and "turns": [].
6. NEVER hallucinate "Thank you", "Thanks for watching", video outros, or subtitle credits.

Return ONLY a valid JSON object with the following structure:
{{
  "text": "<complete transcript of everything spoken>",
  "turns": [
    {{"speaker": 1, "speaker_label": "Speaker 1", "text": "sentence spoken by first speaker"}},
    {{"speaker": 2, "speaker_label": "Speaker 2", "text": "sentence spoken by second speaker"}}
  ]
}}"""
    else:
        prompt = f"""Eres un sistema especializado en transcripción y diarización de voz (identificación de hablantes) en {locale_hint} para una aplicación de comunicación aumentativa (AAC) en tiempo real.
Tu objetivo es transcribir fielmente lo que se ha dicho en el audio e identificar qué persona dijo cada intervención.

INSTRUCCIONES CLAVE:
1. Transcribe con total fidelidad lo hablado (priorizando ortografía y léxico de {locale_hint} cuando corresponda, sin alterar las palabras reales pronunciadas).
2. Identifica y separa los distintos interlocutores que hablan en el audio (ej: Persona 1, Persona 2, etc.).
3. Si solo habla una persona, asigna todo su contenido a "speaker": 1, "speaker_label": "Persona 1".
4. Si hay dos o más personas conversando, sepáralos en turnos cronológicos en la lista 'turns'.
5. Si el audio contiene ÚNICAMENTE silencio, música de fondo, ruidos, carraspeos o tonos de prueba sin voz humana inteligible, devuelve "text": "" y "turns": [].
6. NUNCA inventes "Gracias", "Muchas gracias", frases de despedida de vídeos ni artefactos como "Gracias por ver", "Suscríbete al canal" o "Subtítulos por".

Devuelve EXCLUSIVAMENTE un objeto JSON válido con la siguiente estructura:
{{
  "text": "<transcripción completa de todo lo hablado>",
  "turns": [
    {{"speaker": 1, "speaker_label": "Persona 1", "text": "frase dicha por la primera persona"}},
    {{"speaker": 2, "speaker_label": "Persona 2", "text": "frase dicha por la segunda persona"}}
  ]
}}"""

    payload = {
        "contents": [
            {
                "parts": [
                    {"inline_data": {"mime_type": clean_mime, "data": b64_audio}},
                    {"text": prompt},
                ]
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.2,
            "maxOutputTokens": 8192,
        },
    }

    t0 = time.time()
    data = await _post_gemini_generate(DEFAULT_FLASH_MODEL, key, payload, timeout=45.0)
    duration_ms = (time.time() - t0) * 1000.0

    usage = data.get("usageMetadata", {}) or {}
    prompt_tokens = usage.get("promptTokenCount", 0)
    candidates_tokens = output_tokens_with_thinking(usage)
    prompt_details = usage.get("promptTokensDetails", [])

    text_tokens = next((d.get("tokenCount", 0) for d in prompt_details if d.get("modality") == "TEXT"), 0)
    audio_tokens = next((d.get("tokenCount", 0) for d in prompt_details if d.get("modality") == "AUDIO"), 0)
    if text_tokens == 0 and audio_tokens == 0:
        audio_tokens = max(0, prompt_tokens - 150)
        text_tokens = prompt_tokens - audio_tokens

    candidate_text = _extract_candidate_text(data)

    parsed_result = {"text": "", "turns": []}
    if candidate_text:
        try:
            parsed_result = json.loads(candidate_text)
        except json.JSONDecodeError:
            clean_match = re.search(r"\{.*\}", candidate_text, re.DOTALL)
            if clean_match:
                try:
                    parsed_result = json.loads(clean_match.group(0))
                except Exception:
                    parsed_result = None
            else:
                parsed_result = None
            if parsed_result is None:
                # Recover partial "text" field cleanly if JSON was truncated mid-stream
                partial_txt = re.search(r'"text"\s*:\s*"((?:\\.|[^"\\])*)', candidate_text, re.DOTALL)
                if partial_txt:
                    recovered = partial_txt.group(1).replace('\\"', '"').replace("\\n", " ").strip()
                    parsed_result = {"text": recovered, "turns": []}
                else:
                    parsed_result = {"text": candidate_text, "turns": []}

    full_text = _strip_gemini_hallucinated_clauses((parsed_result.get("text") or "").strip())
    raw_turns = parsed_result.get("turns") or []

    default_speaker_prefix = "Speaker" if is_en else "Persona"
    clean_turns = []
    for t in raw_turns:
        t_text = _strip_gemini_hallucinated_clauses((t.get("text") or "").strip())
        if t_text:
            clean_turns.append({
                "speaker": t.get("speaker") or 1,
                "speaker_label": t.get("speaker_label") or f"{default_speaker_prefix} {t.get('speaker', 1)}",
                "text": t_text,
            })

    if not full_text and not clean_turns:
        full_text = ""
        clean_turns = []
    elif clean_turns and not full_text:
        full_text = " ".join(t["text"] for t in clean_turns).strip()
    elif full_text and not clean_turns:
        clean_turns = [{"speaker": 1, "speaker_label": f"{default_speaker_prefix} 1", "text": full_text}]

    record = metering.record_usage(
        operation="stt_diarization",
        model=answered_model(data),
        input_text_tokens=text_tokens,
        input_audio_tokens=audio_tokens,
        output_text_tokens=candidates_tokens,
        duration_ms=duration_ms,
        details={
            "audio_bytes": len(audio_bytes),
            "speakers_detected": len({t.get("speaker") for t in clean_turns}),
            "turns_count": len(clean_turns),
        },
    )

    return {
        "text": full_text,
        "engine": "gemini-flash",
        "diarization": "available",
        "turns": clean_turns,
        "metering": {
            "cost_usd": record.get("cost_usd"),
            "tokens": record.get("total_tokens"),
        },
    }


# ------------------------------------------------------------------------------
# 2. AAC Sentence Suggestions (Flash)
# ------------------------------------------------------------------------------
# Structured output: guarantees syntactically valid JSON (the model occasionally emitted unquoted
# strings inside "suggestions", which broke json.loads and leaked fields like "reason" into the replies).
SUGGESTION_RESPONSE_SCHEMA: Dict[str, Any] = {
    "type": "OBJECT",
    "properties": {
        "should_suggest": {"type": "BOOLEAN"},
        "reason": {
            "type": "STRING",
            "enum": ["natural_opening", "incomplete", "already_answered", "between_others", "speak_initiative", "topic_pivot"],
        },
        "direct_yes": {"type": "STRING"},
        "direct_no": {"type": "STRING"},
        "suggestions": {"type": "ARRAY", "items": {"type": "STRING"}},
        "topics": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
    "required": ["should_suggest", "reason", "direct_yes", "direct_no", "suggestions", "topics"],
    "propertyOrdering": ["should_suggest", "reason", "direct_yes", "direct_no", "suggestions", "topics"],
}


async def suggest_responses(
    text: str,
    history: Optional[List[Dict[str, Any]]] = None,
    count: int = 6,
    tone: str = "natural",
    grammatical_form: str = "masculine",
    api_key: Optional[str] = None,
    user_context: Optional[str] = None,
    focus_topic: Optional[str] = None,
    mode: str = "reply",
    topic_context: Optional[str] = None,
    language: str = DEFAULT_SPANISH_LOCALE,
) -> Dict[str, Any]:
    """Generates rich AAC contextual suggestions, yes/no responses, and topic anchors."""
    key = (api_key or "").strip() or resolve_gemini_api_key()
    if not key:
        raise ValueError("GEMINI_API_KEY no configurada para sugerencias.")

    from backend.engine import (
        DEFAULT_FALLBACK,
        DEFAULT_FALLBACK_EN,
        clean_and_parse_responses,
        grammatical_instruction,
        is_english_language,
        personal_form,
        sanitize_sentence,
    )

    is_en = is_english_language(language)
    count = max(3, min(count, 8))
    context_turns = 32 if focus_topic else 16
    self_label = "Me" if is_en else "Yo"
    partner_label = "Speaker" if is_en else "Interlocutor"
    context = [
        {
            "speaker": self_label if (item.get("role") == "user" or item.get("sender") == "user") else (item.get("speaker_label") or partner_label),
            "text": (item.get("content") or item.get("text") or "")[:2000],
        }
        for item in (history or [])[-context_turns:]
        if (item.get("content") or item.get("text") or "").strip()
    ]

    if is_en:
        user_info = ""
        if user_context and user_context.strip():
            user_info = f"""
USER BACKGROUND MEMORY (PASSIVE REFERENCE ONLY — DO NOT FORCE):
<user_context>
{user_context.strip()[:2000]}
</user_context>
STRICT RELEVANCE RULE FOR <user_context>:
- During everyday turns (greetings, weather, general small talk, or the partner's stories), completely IGNORE <user_context> and DO NOT mention personal user details.
- Use a fact from <user_context> ONLY when directly relevant: (a) the partner explicitly asks about that detail, or (b) a practical condition directly affects what is being proposed right now.
- Even when relevant, weave it naturally into at most 1 or 2 options; NEVER force it into every suggestion."""

        topic_instruction = ""
        if focus_topic and focus_topic.strip():
            ft = focus_topic.strip()
            snippets = []
            for h in (history or []):
                c_txt = (h.get("content") or h.get("text") or "").strip()
                spk = self_label if (h.get("role") == "user" or h.get("sender") == "user") else (h.get("speaker_label") or partner_label)
                if ft.lower() in c_txt.lower():
                    snippets.append(f'- {spk}: "{c_txt}"')
            prev_block = "\n".join(snippets[:6]) if snippets else (topic_context or "").strip()[:1000]
            topic_instruction = f"""
CONTEXTUAL CALLBACK - RETURN TO TOPIC '{ft}':
The user tapped to return to the topic '{ft}'.
Prior context about '{ft}':
{prev_block or 'Mentioned earlier in the conversation.'}
Make all suggestions connect naturally to what was said earlier about '{ft}'."""

        tone_desc = TONE_INSTRUCTIONS_EN.get((tone or "natural").lower(), TONE_INSTRUCTIONS_EN["natural"])
        grammar_desc = grammatical_instruction(grammatical_form, language)

        if mode == "speak":
            guidance = """SPEAK / TAKE THE INITIATIVE MODE:
The user wants to lead and steer the conversation, not merely reply passively.
Generate options with distinct intents:
1. Propose a concrete plan, action, or idea connected to the conversation.
2. Express an opinion, desire, or preference with conviction.
3. Ask an open or leading question to guide the partner.
4. Share a personal perspective or new nuance.
5. Organize or ask about the next concrete step.
6. Gently steer toward a priority topic."""
        else:
            guidance = """REQUIRED PRAGMATIC DIVERSITY (each option should cover a distinct communicative act):
1. Direct, natural, substantive reply focused on what was just said.
2. Nuance, condition, or concrete preference (e.g., accepting with a condition or clarifying when/how).
3. Reciprocal or follow-up question that keeps the conversation going.
4. Natural alternative or counter-proposal connected to the topic.
5. Genuine emotional reaction calibrated to the real tone (joy for good news; empathy and calm support for difficult or sad news — NEVER celebrate bad news).
6. Dignified conversational management (asking for a moment to think, politely declining, or clarifying).
Note: If the latest audio is clearly cut off mid-sentence ("and then...", "wait I'm not done"), set "should_suggest": false, "reason": "incomplete", and "suggestions": []."""

        prompt = f"""You are the voice and suggestion engine of an augmentative and alternative communication (AAC) app in English for a person with speech difficulties conversing in real time.
Latest message heard: "{text}"
{user_info}{topic_instruction}

{guidance}

STYLE & GRAMMAR:
- Style: {tone_desc}
- {grammar_desc}

STRICT RULES:
- ALWAYS use natural, idiomatic, everyday English.
- Generate exactly {count} distinct first-person ("I") options in 'suggestions', ready to be spoken aloud.
- DO NOT force personal context details when the heard turn is unrelated to them.
- The UI already displays dedicated buttons for 'direct_yes' and 'direct_no': no option in 'suggestions' may be a plain yes or no.
- 'direct_yes': brief, natural affirmative reply adapted to what was heard.
- 'direct_no': polite, natural negative reply adapted to what was heard.
- 'topics': 1 to 3 concise capitalized English nouns for the key current topics.
- Do not repeat sentences 'Me' recently said in the history, and never use bracketed placeholders like [name].

Return ONLY valid JSON:
{{
  "should_suggest": true,
  "reason": "natural_opening",
  "direct_yes": "...",
  "direct_no": "...",
  "suggestions": ["...", ...],
  "topics": ["Topic1", "Topic2"]
}}"""
        history_prefix = f"Recent history:\n{json.dumps(context, ensure_ascii=False)}\n\n{prompt}"
        fallback_list = DEFAULT_FALLBACK_EN
        default_yes = "Yes, that sounds good."
        default_no = "No, not right now."
    else:
        user_info = ""
        if user_context and user_context.strip():
            user_info = f"""
MEMORIA DE FONDO DEL USUARIO (SOLO DE CONSULTA PASIVA — NO FORZAR):
<contexto_usuario>
{user_context.strip()[:2000]}
</contexto_usuario>
REGLA DE RELEVANCIA ESTRICTA SOBRE <contexto_usuario>:
- En la mayoría de turnos cotidianos (saludos, el tiempo, charla general, noticias o historias del interlocutor), IGNORA por completo <contexto_usuario> y NO menciones datos personales del usuario.
- Usa un dato de <contexto_usuario> ÚNICAMENTE cuando sea directamente relevante: (a) el interlocutor pregunta de forma explícita por ese dato (nombre, familia, salud, gustos, trabajo, rutinas), o (b) una condición práctica del contexto afecta directamente a lo que se está proponiendo ahora mismo (p. ej., una alergia si ofrecen comida, o fatiga/movilidad si proponen una salida).
- Incluso cuando sí sea relevante, intégralo con naturalidad en como máximo 1 o 2 opciones; NUNCA lo repitas ni lo metas con calzador en todas las sugerencias."""

        topic_instruction = ""
        if focus_topic and focus_topic.strip():
            ft = focus_topic.strip()
            snippets = []
            for h in (history or []):
                c_txt = (h.get("content") or h.get("text") or "").strip()
                spk = self_label if (h.get("role") == "user" or h.get("sender") == "user") else (h.get("speaker_label") or partner_label)
                if ft.lower() in c_txt.lower():
                    snippets.append(f"- {spk}: \"{c_txt}\"")
            prev_block = "\n".join(snippets[:6]) if snippets else (topic_context or "").strip()[:1000]
            topic_instruction = f"""
CALLBACK CONTEXTUAL - VOLVER AL TEMA '{ft}':
El usuario ha pulsado retomar el tema '{ft}'.
Contexto previo sobre '{ft}':
{prev_block or 'Mencionado anteriormente en la conversación.'}
Haz que todas las sugerencias conecten con naturalidad con lo dicho antes sobre '{ft}' (retomar lo pendiente, opinar o decidir)."""

        tone_desc = TONE_INSTRUCTIONS_ES.get((tone or "natural").lower(), TONE_INSTRUCTIONS_ES["natural"])
        grammar_desc = grammatical_instruction(grammatical_form, language)

        if mode == "speak":
            guidance = """MODO HABLAR / TOMAR LA INICIATIVA:
La persona usuaria quiere liderar y dirigir la conversación, no limitarse a responder de forma pasiva.
Genera opciones con intenciones distintas:
1. Proponer un plan, acción o idea concreta relacionada con lo hablado.
2. Expresar una opinión, deseo o preferencia con convicción sobre el tema actual.
3. Hacer una pregunta abierta o de liderazgo para orientar al interlocutor.
4. Aportar un punto de vista propio o un matiz nuevo sobre la conversación.
5. Pedir u organizar el siguiente paso concreto.
6. Cambiar suavemente de rumbo o pedir hablar de algo prioritario."""
        else:
            guidance = """DIVERSIDAD PRAGMÁTICA OBLIGATORIA (cada opción debe cubrir un acto comunicativo distinto):
1. Respuesta directa, natural y sustantiva centrada en lo que acaban de decir.
2. Matiz, condición o preferencia concreta (ej. aceptar con condición, precisar cómo/cuándo o elegir con matiz).
3. Pregunta recíproca o de seguimiento que mantenga viva la charla (devolver la pregunta o pedir un detalle).
4. Alternativa o contrapropuesta natural conectada con el tema.
5. Reacción emocional genuina y calibrada al tono real (alegría si es buena noticia; empatía, calma y apoyo si es algo difícil, triste o doloroso — NUNCA celebres malas noticias).
6. Gestión conversacional digna (pedir un momento para pensar, declinar con amabilidad o aclarar algo).
Nota: Si el último audio es claramente una frase cortada a mitad ("y entonces...", "espera que no he terminado"), pon "should_suggest": false, "reason": "incomplete" y "suggestions": []."""

        prompt = f"""Eres la voz y el motor de sugerencias de un comunicador aumentativo (AAC) en español de España (es-ES, castellano peninsular) para una persona con dificultades del habla que conversa en tiempo real.
Último mensaje escuchado: "{text}"
{user_info}{topic_instruction}

{guidance}

ESTILO Y GRAMÁTICA:
- Estilo: {tone_desc}
- {grammar_desc}

REGLAS ESTRICTAS:
- Usa SIEMPRE español de España (es-ES, castellano peninsular cotidiano y 100% natural: giros y vocabulario de España como «vale», «genial», «apetece», «móvil», «ordenador», «coche», «zumo», y «vosotros» en plural cercano; evita americanismos como «ahorita», «platicar», «celular», «computadora», «carro» o traducciones literales del inglés).
- Genera exactamente {count} opciones distintas en 'suggestions' en primera persona ("Yo"), listas para sonar en voz alta.
- PROHIBIDO meter con calzador detalles del contexto personal del usuario cuando el turno escuchado no tenga relación directa con ellos.
- La interfaz ya muestra botones separados para 'direct_yes' y 'direct_no': ninguna opción de 'suggestions' puede ser un simple sí o no.
- 'direct_yes': afirmación breve y natural adaptada a lo escuchado (o acuerdo empático si no es pregunta de sí/no).
- 'direct_no': negativa cordial y natural adaptada a lo escuchado.
- 'topics': de 1 a 3 sustantivos concisos en español (con mayúscula inicial) sobre los temas clave actuales.
- No repitas frases que 'Yo' acaba de decir en el historial ni uses corchetes como [nombre].

Devuelve EXCLUSIVAMENTE JSON válido:
{{
  "should_suggest": true,
  "reason": "natural_opening",
  "direct_yes": "...",
  "direct_no": "...",
  "suggestions": ["...", ...],
  "topics": ["Tema1", "Tema2"]
}}"""
        history_prefix = f"Historial reciente:\n{json.dumps(context, ensure_ascii=False)}\n\n{prompt}"
        fallback_list = DEFAULT_FALLBACK
        default_yes = "Sí, me parece bien."
        default_no = "No, ahora mismo no."

    payload = {
        "contents": [
            {
                "parts": [
                    {"text": history_prefix}
                ]
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseSchema": SUGGESTION_RESPONSE_SCHEMA,
            "temperature": 0.55,
            "maxOutputTokens": 700,
        },
    }

    t0 = time.time()
    data = await _post_gemini_generate(DEFAULT_FLASH_MODEL, key, payload, timeout=7.5)
    duration_ms = (time.time() - t0) * 1000.0

    usage = data.get("usageMetadata", {}) or {}
    prompt_tokens = usage.get("promptTokenCount", 0)
    candidates_tokens = output_tokens_with_thinking(usage)

    record = metering.record_usage(
        operation="suggestions",
        model=answered_model(data),
        input_text_tokens=prompt_tokens,
        output_text_tokens=candidates_tokens,
        duration_ms=duration_ms,
        details={"mode": mode, "count": count},
    )

    candidate_text = _extract_candidate_text(data)
    if not candidate_text:
        raise RuntimeError("Gemini returned empty candidate text for suggestions")

    cleaned_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", candidate_text.strip(), flags=re.IGNORECASE)
    cleaned_text = re.sub(r",\s*([\]}])", r"\1", cleaned_text)
    try:
        result = json.loads(cleaned_text)
        if not isinstance(result, dict):
            result = {"suggestions": result if isinstance(result, list) else []}
    except Exception:
        parsed_fallback = clean_and_parse_responses(cleaned_text, default_fallback=fallback_list, target_count=count, return_dict=True)
        result = parsed_fallback if isinstance(parsed_fallback, dict) else {"suggestions": parsed_fallback or []}

    should_suggest = bool(result.get("should_suggest", True))
    if mode == "speak" or focus_topic:
        should_suggest = True

    deduped_suggestions: List[str] = []
    for s in result.get("suggestions") or []:
        cleaned_s = sanitize_sentence(str(s).strip(), "")
        if cleaned_s:
            inflected = personal_form(cleaned_s, grammatical_form, language)
            if inflected not in deduped_suggestions:
                deduped_suggestions.append(inflected)

    if should_suggest:
        for fb in fallback_list:
            if len(deduped_suggestions) >= count:
                break
            inflected_fb = personal_form(fb, grammatical_form, language)
            if inflected_fb not in deduped_suggestions:
                deduped_suggestions.append(inflected_fb)
        result["suggestions"] = deduped_suggestions[:count]
    else:
        result["suggestions"] = []

    result["should_suggest"] = should_suggest
    result["direct_yes"] = personal_form(str(result.get("direct_yes") or default_yes).strip(), grammatical_form, language)
    result["direct_no"] = personal_form(str(result.get("direct_no") or default_no).strip(), grammatical_form, language)
    if "reason" not in result or not result["reason"]:
        result["reason"] = "speak_initiative" if mode == "speak" else ("topic_pivot" if focus_topic else "natural_opening")

    raw_topics = result.get("topics")
    clean_topics: List[str] = []
    if isinstance(raw_topics, list):
        for item in raw_topics:
            if isinstance(item, str):
                t_clean = item.strip().capitalize()
                if t_clean and len(t_clean) <= 25 and t_clean not in clean_topics:
                    clean_topics.append(t_clean)
    if focus_topic and focus_topic.strip():
        ft_cap = focus_topic.strip().capitalize()
        if ft_cap not in clean_topics:
            clean_topics.insert(0, ft_cap)
    result["topics"] = clean_topics[:4]
    result["engine"] = "gemini-flash"
    result["metering"] = {"cost_usd": record.get("cost_usd")}
    return result


# ------------------------------------------------------------------------------
# 3. Planning & Storyboards
# ------------------------------------------------------------------------------
async def generate_plan(
    plan_type: str = "continuations",
    recipient: str = "general",
    pictograms: Optional[List[str]] = None,
    goal: Optional[str] = None,
    tone: str = "natural",
    grammatical_form: str = "masculine",
    user_context: Optional[str] = None,
    count: int = 5,
    api_key: Optional[str] = None,
    language: str = DEFAULT_SPANISH_LOCALE,
) -> Dict[str, Any]:
    """Generates planned conversation phrases or structured storyboards with Gemini Flash."""
    key = (api_key or "").strip() or resolve_gemini_api_key()
    if not key:
        raise ValueError("GEMINI_API_KEY no configurada para planificación.")

    from backend.engine import (
        RECIPIENT_DESCRIPTIONS,
        RECIPIENT_DESCRIPTIONS_EN,
        grammatical_instruction,
        is_english_language,
        personal_form,
    )

    is_en = is_english_language(language)
    count = max(3, min(count, 10))
    recipient_key = (recipient or "general").lower()
    desc_map = RECIPIENT_DESCRIPTIONS_EN if is_en else RECIPIENT_DESCRIPTIONS
    recipient_desc = desc_map.get(recipient_key, desc_map["general"])
    pics_str = ", ".join(p.strip() for p in (pictograms or []) if p and p.strip()) or ("everyday conversation" if is_en else "conversación cotidiana")
    tone_map = TONE_INSTRUCTIONS_EN if is_en else TONE_INSTRUCTIONS_ES
    tone_desc = tone_map.get((tone or "natural").lower(), tone_map["natural"])
    grammar_desc = grammatical_instruction(grammatical_form, language)

    user_info = ""
    if user_context and user_context.strip():
        if is_en:
            user_info = f"\nUSER BACKGROUND MEMORY (use ONLY if directly relevant to recipient '{recipient_key}' and the chosen goal/pictograms; ignore the rest and NEVER force it):\n\"\"\"{user_context.strip()[:1500]}\"\"\"\n"
        else:
            user_info = f"\nMEMORIA DE FONDO DEL USUARIO (úsala SOLO si algún dato es directamente pertinente para el destinatario '{recipient_key}' y el objetivo o pictogramas elegidos; ignora el resto y NUNCA lo metas con calzador):\n\"\"\"{user_context.strip()[:1500]}\"\"\"\n"

    if is_en:
        if plan_type == "storyboard":
            prompt = f"""You are a planning assistant in English for a person using an augmentative and alternative communication (AAC) app.
Recipient: {recipient_desc} ('{recipient_key}').
Interaction goal: '{goal or 'have a warm conversation'}'.
{user_info}Style: {tone_desc}
{grammar_desc}

Structure the conversation into 4 logical stages:
1. "apertura": Greeting and framing (friendly greeting and natural note that they use a communicator).
2. "nucleo": Main message or request expressed clearly and with dignity.
3. "seguimiento": Prepared answers to likely follow-up questions or extra details.
4. "cierre": Closing, thanks, and warm goodbye.

For EACH of the 4 stages, provide exactly 3 natural first-person sentence options ALWAYS IN ENGLISH (1. brief/direct, 2. warm/polite, 3. detailed). Never use brackets or empty placeholders.
Return ONLY valid JSON with this structure:
{{
  "recipient": "{recipient_key}",
  "goal": "{goal or 'Guided conversation'}",
  "stages": [
    {{ "id": "apertura", "title": "1. Greeting & Framing", "options": ["option1", "option2", "option3"] }},
    {{ "id": "nucleo", "title": "2. Main Message", "options": ["option1", "option2", "option3"] }},
    {{ "id": "seguimiento", "title": "3. If They Ask Details", "options": ["option1", "option2", "option3"] }},
    {{ "id": "cierre", "title": "4. Closing & Thanks", "options": ["option1", "option2", "option3"] }}
  ]
}}"""
        else:
            prompt = f"""You are a planning assistant in English for a person using an augmentative and alternative communication (AAC) app.
Recipient: {recipient_desc} ('{recipient_key}').
Selected concepts or pictograms: [{pics_str}].
{user_info}Style: {tone_desc}
{grammar_desc}

Generate exactly {count} complete, diverse first-person sentences ALWAYS IN NATURAL ENGLISH that the person can speak aloud combining those concepts (including statements, polite requests, questions, and personal nuance). Never use brackets or empty placeholders.
Return ONLY valid JSON:
{{
  "recipient": "{recipient_key}",
  "count": {count},
  "suggestions": ["sentence 1", "sentence 2", ...]
}}"""
    elif plan_type == "storyboard":
        prompt = f"""Eres un asistente de planificación en español de España (es-ES, castellano peninsular) para una persona usuaria de un comunicador aumentativo (AAC).
Destinatario: {recipient_desc} ('{recipient_key}').
Objetivo de la interacción: '{goal or 'conversar cordialmente'}'.
{user_info}Estilo: {tone_desc}
{grammar_desc}

Estructura la conversación en 4 etapas lógicas:
1. "apertura": Saludo y encuadre inicial (saludo cordial y aviso natural de que usa un comunicador).
2. "nucleo": Mensaje o petición central expresada con claridad y dignidad.
3. "seguimiento": Respuesta prevista a posibles preguntas o detalles adicionales.
4. "cierre": Cierre, agradecimiento y despedida cordial.

Para CADA una de las 4 etapas, proporciona exactamente 3 opciones de frases naturales en primera persona en español de España (es-ES, castellano peninsular natural, evitando americanismos; 1. breve/directa, 2. cercana/amable, 3. detallada). No uses corchetes ni marcadores vacíos.
Devuelve EXCLUSIVAMENTE JSON con esta estructura:
{{
  "recipient": "{recipient_key}",
  "goal": "{goal or 'Conversación guiada'}",
  "stages": [
    {{ "id": "apertura", "title": "1. Saludo y Encuadre", "options": ["opcion1", "opcion2", "opcion3"] }},
    {{ "id": "nucleo", "title": "2. Mensaje Principal", "options": ["opcion1", "opcion2", "opcion3"] }},
    {{ "id": "seguimiento", "title": "3. Si me preguntan detalles", "options": ["opcion1", "opcion2", "opcion3"] }},
    {{ "id": "cierre", "title": "4. Cierre y Agradecimiento", "options": ["opcion1", "opcion2", "opcion3"] }}
  ]
}}"""
    else:
        prompt = f"""Eres un asistente de planificación en español de España (es-ES, castellano peninsular) para una persona usuaria de un comunicador aumentativo (AAC).
Destinatario: {recipient_desc} ('{recipient_key}').
Conceptos o pictogramas elegidos: [{pics_str}].
{user_info}Estilo: {tone_desc}
{grammar_desc}

Genera exactamente {count} frases completas y diversas en primera persona en español de España (es-ES, castellano peninsular natural, evitando americanismos) que la persona pueda decir combinando esos conceptos (incluyendo afirmación, petición amable, pregunta y matiz personal). No uses corchetes ni marcadores vacíos.
Devuelve EXCLUSIVAMENTE JSON:
{{
  "recipient": "{recipient_key}",
  "count": {count},
  "suggestions": ["frase 1", "frase 2", ...]
}}"""

    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.55,
            "maxOutputTokens": 700,
        },
    }

    t0 = time.time()
    data = await _post_gemini_generate(DEFAULT_FLASH_MODEL, key, payload, timeout=8.5)
    duration_ms = (time.time() - t0) * 1000.0

    usage = data.get("usageMetadata", {}) or {}
    prompt_tokens = usage.get("promptTokenCount", 0)
    candidates_tokens = output_tokens_with_thinking(usage)

    metering.record_usage(
        operation="planning",
        model=answered_model(data),
        input_text_tokens=prompt_tokens,
        output_text_tokens=candidates_tokens,
        duration_ms=duration_ms,
        details={"plan_type": plan_type, "recipient": recipient_key},
    )

    candidate_text = _extract_candidate_text(data)
    if not candidate_text:
        raise RuntimeError("Gemini returned empty candidate text for plan generation")

    cleaned_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", candidate_text.strip(), flags=re.IGNORECASE)
    cleaned_text = re.sub(r",\s*([\]}])", r"\1", cleaned_text)
    result = json.loads(cleaned_text)
    if isinstance(result, dict):
        if isinstance(result.get("suggestions"), list):
            result["suggestions"] = [
                personal_form(str(s).strip(), grammatical_form, language)
                for s in result["suggestions"]
                if str(s).strip()
            ][:count]
        if isinstance(result.get("stages"), list):
            for st in result["stages"]:
                if isinstance(st, dict) and isinstance(st.get("options"), list):
                    st["options"] = [
                        personal_form(str(opt).strip(), grammatical_form, language)
                        for opt in st["options"]
                        if str(opt).strip()
                    ]
        result.setdefault("engine", "gemini-flash")
    return result
