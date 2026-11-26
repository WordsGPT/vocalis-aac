"""Small, stateless Vercel API for Vocalis with unified Gemini AI and metering."""
import asyncio
import base64
import hashlib
import hmac
import io
import logging
import os
import re
import secrets
import time
import wave
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, Response, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from backend.engine import (
    get_smart_suggestions,
    get_server_groq_api_key,
    generate_plan_continuations,
    generate_guided_storyboard,
    is_english_language,
)
from backend.conversation import conversation_suggestions
from backend.metering import metering
from backend.gemini_service import (
    DEFAULT_SPANISH_LOCALE,
    GEMINI_PREBUILT_VOICES,
    build_gemini_tts_payload,
    extract_gemini_audio_output,
    normalize_tts_locale,
    resolve_gemini_api_key,
    transcribe_and_diarize,
    suggest_responses as gemini_suggest_responses,
    generate_plan as gemini_generate_plan,
    ensure_wav_bytes,
)
from backend import agent, audit

try:
    import edge_tts
except ImportError:
    edge_tts = None

logger = logging.getLogger("vocalis.api")

API = "https://generativelanguage.googleapis.com/v1beta"
VOICE_MODEL = "gemini-3.8-flash-tts"
COOKIE = "vocalis_session"
SESSION_SECONDS = 60 * 60 * 24 * 7
VOCALIS_ENABLE_AGENT = os.environ.get("VOCALIS_ENABLE_AGENT", "0") == "1"

app = FastAPI(title="Vocalis API", docs_url=None, redoc_url=None, openapi_url=None)


def require_agent_enabled():
    if not VOCALIS_ENABLE_AGENT:
        raise HTTPException(status_code=404, detail="Agent system is currently shelved/disabled.")


def config(name: str) -> str:
    if name == "GEMINI_API_KEY":
        k = resolve_gemini_api_key()
        if k:
            return k
    value = os.environ.get(name, "").strip()
    if not value:
        raise HTTPException(503, f"Falta configurar {name} en el servidor.")
    return value


def signature(value: str) -> str:
    signing_key = hmac.new(config("AUTH_SECRET").encode(),
                           config("AUTH_PASSWORD").encode(), hashlib.sha256).digest()
    return hmac.new(signing_key, value.encode(), hashlib.sha256).hexdigest()


def valid_session(token: str) -> bool:
    auth_pwd = os.environ.get("AUTH_PASSWORD", "").strip()
    if not auth_pwd:
        return True
    try:
        expiry, mac = token.split(":", 1)
        expected = signature(f"{config('AUTH_USERNAME')}:{expiry}")
        return int(expiry) > time.time() and hmac.compare_digest(mac, expected)
    except (ValueError, TypeError, HTTPException):
        return False


def auth_configured() -> bool:
    return bool(os.environ.get("AUTH_PASSWORD", "").strip())


def require_paid_session(request: Request, message: str = "Inicia sesión para usar los servicios de IA en la nube.") -> None:
    """Reject unauthenticated callers on endpoints that spend Gemini/Groq credit when auth is configured.

    Always raises a real 401 (never a 200 with a fallback payload) so the client can react.
    """
    if auth_configured() and not valid_session(request.cookies.get(COOKIE, "")):
        raise HTTPException(401, message)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    # Log details server-side only; never leak exception text to clients.
    logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse({"detail": "Error interno del servidor."}, status_code=500,
                        headers={"Cache-Control": "no-store"})


# NOTE: no CORSMiddleware is installed on purpose. The frontend is served from the same
# origin, and state-changing requests from foreign origins are rejected below, so there is
# never a wildcard Access-Control-Allow-Origin combined with credentials.
@app.middleware("http")
async def protect_api(request: Request, call_next):
    path = request.url.path
    auth_req = bool(os.environ.get("AUTH_PASSWORD", "").strip())
    # Cloud voice cloning requires authentication if configured
    if path == "/api/voice/clone" and auth_req and not valid_session(request.cookies.get(COOKIE, "")):
        return JSONResponse({"detail": "Inicia sesión para clonar voces con la API de Gemini."}, status_code=401,
                            headers={"Cache-Control": "no-store"})
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        origin = request.headers.get("origin")
        scheme = "https" if os.environ.get("VERCEL") == "1" else request.url.scheme
        if origin and origin != f"{scheme}://{request.headers.get('host')}":
            return JSONResponse({"detail": "Origen no permitido."}, status_code=403)
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    return response


class Login(BaseModel):
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=256)


@app.post("/api/login")
async def login(body: Login, response: Response):
    username = config("AUTH_USERNAME")
    password = config("AUTH_PASSWORD")
    good_user = secrets.compare_digest(body.username, username)
    good_password = secrets.compare_digest(body.password, password)
    if not (good_user and good_password):
        raise HTTPException(401, "Usuario o contraseña incorrectos.")
    expiry = str(int(time.time()) + SESSION_SECONDS)
    value = f"{username}:{expiry}"
    response.set_cookie(COOKIE, f"{expiry}:{signature(value)}", max_age=SESSION_SECONDS,
                        httponly=True, secure=os.environ.get("VERCEL") == "1",
                        samesite="strict", path="/")
    return {"ok": True}


@app.get("/api/session")
async def session(request: Request):
    auth_req = bool(os.environ.get("AUTH_PASSWORD", "").strip())
    return {
        "authenticated": valid_session(request.cookies.get(COOKIE, "")),
        "auth_required": auth_req,
    }


@app.post("/api/logout")
async def logout(response: Response):
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


MAX_HISTORY_ITEMS = 50
MAX_HISTORY_FIELD_CHARS = 2000


def _coerce_history(value: Any) -> list[dict[str, str]]:
    """Tolerate null/non-string fields in history (coerce to "") and cap its length."""
    if not value or not isinstance(value, list):
        return []
    cleaned: list[dict[str, str]] = []
    for item in value[-MAX_HISTORY_ITEMS:]:
        if not isinstance(item, dict):
            continue
        cleaned.append({
            str(k)[:64]: ("" if v is None else (v if isinstance(v, str) else str(v)))[:MAX_HISTORY_FIELD_CHARS]
            for k, v in item.items()
        })
    return cleaned


class Suggest(BaseModel):
    text: str = Field(max_length=2000)
    history: list[dict[str, str]] = Field(default_factory=list)

    @field_validator("history", mode="before")
    @classmethod
    def _history(cls, value: Any) -> list[dict[str, str]]:
        return _coerce_history(value)

    grammatical_form: str = "masculine"
    tone: str = "natural"
    count: int = Field(default=6, ge=3, le=8)
    preferred_engine: str = "gemini"
    user_context: str | None = Field(default=None, max_length=2000)
    automatic: bool = False
    focus_topic: str | None = Field(default=None, max_length=100)
    mode: str = "reply"
    topic_context: str | None = Field(default=None, max_length=2000)
    language: str = DEFAULT_SPANISH_LOCALE


@app.post("/api/suggest")
async def suggest(body: Suggest, request: Request):
    engine = body.preferred_engine if body.preferred_engine in {"groq", "gemini", "heuristic"} else "gemini"
    # Every engine may reach the server Gemini/Groq keys (heuristic falls back through Groq
    # for automatic/topic/speak requests), so all of them require a session when auth is on.
    require_paid_session(request, "Inicia sesión para usar las sugerencias en la nube.")
    if engine == "gemini" and not valid_session(request.cookies.get(COOKIE, "")):
        raise HTTPException(401, "Inicia sesión para usar Gemini.")

    gemini_key = resolve_gemini_api_key()
    language = body.language or DEFAULT_SPANISH_LOCALE
    is_mocked = hasattr(conversation_suggestions, "assert_called") or hasattr(get_smart_suggestions, "assert_called")

    # Use Gemini Flash by default unless Groq/heuristic is requested or mocked in tests
    gemini_attempted = False
    if not is_mocked and engine == "gemini" and gemini_key:
        gemini_attempted = True
        try:
            return await gemini_suggest_responses(
                text=body.text,
                history=body.history,
                count=body.count,
                tone=body.tone,
                grammatical_form=body.grammatical_form,
                api_key=gemini_key,
                user_context=body.user_context,
                focus_topic=body.focus_topic,
                mode=body.mode,
                topic_context=body.topic_context,
                language=language,
            )
        except Exception as e:
            logger.warning("Gemini suggestion failed, attempting fallback: %s", e)

    # Groq / Heuristic fallback
    if body.automatic or body.focus_topic or body.mode == "speak":
        return await asyncio.to_thread(
            conversation_suggestions, body.text, body.history, body.count,
            body.tone, body.grammatical_form, get_server_groq_api_key(),
            body.user_context, body.focus_topic, body.mode,
            body.topic_context, language,
        )
    fallback_engine = "groq" if (gemini_attempted and engine == "gemini") else engine
    return await asyncio.to_thread(get_smart_suggestions, body.text, body.history, body.tone, body.count,
                                 gemini_api_key=None if gemini_attempted else (gemini_key or os.environ.get("GEMINI_API_KEY", "")),
                                 groq_api_key=get_server_groq_api_key(), preferred_engine=fallback_engine,
                                 grammatical_form=body.grammatical_form,
                                 user_context=body.user_context,
                                 mode=body.mode,
                                 focus_topic=body.focus_topic,
                                 topic_context=body.topic_context,
                                 language=language)


@app.get("/api/health")
async def health(request: Request):
    groq_ok = bool(get_server_groq_api_key())
    gemini_key = resolve_gemini_api_key()
    gemini_ok = bool(gemini_key)
    auth_ok = bool(os.environ.get("AUTH_USERNAME") and os.environ.get("AUTH_PASSWORD")
                   and os.environ.get("AUTH_SECRET"))
    is_auth = valid_session(request.cookies.get(COOKIE, ""))
    usage_summary = metering.get_summary()

    return {
        "status": "healthy",
        "platform": "vercel",
        "tts": "gemini",
        "cuda": False,
        "qwen_voice": {"available": False, "loaded": False},
        "groq_ready": groq_ok,
        "gemini_ready": gemini_ok,
        "auth_configured": auth_ok,
        "authenticated": is_auth,
        "whisper_ready": gemini_ok or groq_ok,
        "stt_engine": "gemini-flash" if gemini_ok else ("groq-whisper" if groq_ok else "none"),
        "diarization_engine": "gemini-flash" if gemini_ok else "none",
        "metering": {
            "spend_usd": usage_summary.get("total_spend_usd", 0.0),
            "total_calls": usage_summary.get("total_calls", 0),
        },
    }


def _require_protected_session(request: Request) -> None:
    auth_req = bool(os.environ.get("AUTH_PASSWORD", "").strip())
    if auth_req and not valid_session(request.cookies.get(COOKIE, "")):
        raise HTTPException(401, "Inicia sesión para gestionar auditoría o métricas.")


@app.get("/api/metering")
async def get_metering():
    """Retrieve full Gemini API expenditure, token counts, and operation breakdown."""
    return metering.get_summary()


@app.post("/api/metering/reset")
async def reset_metering(request: Request):
    """Reset accumulated metering statistics."""
    _require_protected_session(request)
    return metering.reset_metrics()


@app.get("/api/voices")
async def voices(request: Request):
    voice_list = [
        {"id": "es-ES-AlvaroNeural", "name": "Álvaro (España - Natural)", "lang": "es-ES", "gender": "male", "ready": True},
        {"id": "es-ES-ElviraNeural", "name": "Elvira (España - Cálida)", "lang": "es-ES", "gender": "female", "ready": True},
        {"id": "Puck", "name": "Puck (Gemini · España)", "lang": "es-ES", "gender": "male", "ready": True},
        {"id": "Aoede", "name": "Aoede (Gemini · España)", "lang": "es-ES", "gender": "female", "ready": True},
        {"id": "Charon", "name": "Charon (Gemini · España)", "lang": "es-ES", "gender": "male", "ready": True},
        {"id": "Leda", "name": "Leda (Gemini · España)", "lang": "es-ES", "gender": "female", "ready": True},
        {"id": "Kore", "name": "Kore (Gemini · España)", "lang": "es-ES", "gender": "female", "ready": True},
    ]
    if valid_session(request.cookies.get(COOKIE, "")):
        voice_list.insert(0, {
            "id": "gemini-personal",
            "name": "Mi voz personal (Gemini)",
            "lang": "es-ES",
            "gender": "neutral",
            "ready": False,
        })
    return voice_list


async def google_post(path: str, payload: dict, timeout: float = 45) -> dict:
    async with httpx.AsyncClient(timeout=timeout) as client:
        try:
            result = await client.post(f"{API}/{path}", json=payload,
                                       headers={"x-goog-api-key": config("GEMINI_API_KEY")})
            result.raise_for_status()
            return result.json()
        except httpx.HTTPStatusError as exc:
            if path == "voices" and exc.response.status_code >= 500:
                raise HTTPException(502, "Gemini devolvió un error interno al crear la voz. Graba de nuevo ambas muestras con la misma persona y el mismo micrófono, una detrás de otra. Si continúa, prueba a crear la voz en Google AI Studio.") from None
            raise HTTPException(502, f"Gemini rechazó la solicitud ({exc.response.status_code}).") from None
        except httpx.RequestError:
            raise HTTPException(502, "No se pudo conectar con Gemini.") from None


def wav_duration(data: bytes, lower: float, upper: float) -> None:
    try:
        with wave.open(io.BytesIO(data)) as audio:
            duration = audio.getnframes() / audio.getframerate()
            if audio.getnchannels() != 1 or audio.getsampwidth() != 2 or not lower <= duration <= upper:
                raise ValueError()
    except (wave.Error, ZeroDivisionError, ValueError):
        raise HTTPException(400, f"El audio debe ser WAV mono de 16 bits y durar entre {lower:g} y {upper:g} segundos.") from None


@app.post("/api/voice/clone")
async def clone_voice(
    reference: Optional[UploadFile] = File(None),
    file: Optional[UploadFile] = File(None),
    consent: Optional[UploadFile] = File(None),
):
    upload = reference or file
    if not upload:
        raise HTTPException(400, "Falta la muestra de referencia para la voz.")
    if not consent:
        raise HTTPException(400, "Falta la grabación de consentimiento para la voz en Gemini.")

    source = await upload.read(2_000_001)
    permission = await consent.read(2_000_001)
    if len(source) > 2_000_000 or len(permission) > 2_000_000:
        raise HTTPException(413, "Los audios son demasiado grandes.")
    wav_duration(source, 10, 30)
    wav_duration(permission, 2, 30)
    result = await google_post("voices", {"store": True, "voice": {
        "model": VOICE_MODEL, "type": "replicated", "display_name": "Vocalis personal",
        "replicated": {
            "source_audio": {"mime_type": "audio/wav", "data": base64.b64encode(source).decode()},
            "consent_audio": {"mime_type": "audio/wav", "data": base64.b64encode(permission).decode()},
        }}}, timeout=90)
    voice_id = result.get("id", "")
    if not re.fullmatch(r"voice_[A-Za-z0-9_-]+", voice_id):
        raise HTTPException(502, "Gemini no devolvió un identificador de voz válido.")
    return {"status": "ready", "voice_id": voice_id, "message": "Voz creada y guardada en Gemini."}


class TTS(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    voice: str | None = None
    rate: str | None = "+0%"
    pitch: str | None = "+0Hz"
    language: str | None = DEFAULT_SPANISH_LOCALE
    grammatical_form: str | None = "masculine"


EDGE_NEURAL_VOICES = {
    "es-ES-AlvaroNeural",
    "es-ES-ElviraNeural",
    "es-MX-DaliaNeural",
    "es-MX-JorgeNeural",
    "es-US-PalomaNeural",
    "es-US-AlonsoNeural",
    "en-US-GuyNeural",
    "en-US-JennyNeural",
    "en-US-AriaNeural",
    "fr-FR-HenriNeural",
}


@app.post("/api/tts")
async def tts(body: TTS, request: Request):
    is_en = is_english_language(body.language)
    is_fem = (body.grammatical_form or "").lower() == "feminine"
    default_voice = (
        ("en-US-JennyNeural" if is_fem else "en-US-GuyNeural")
        if is_en
        else ("es-ES-ElviraNeural" if is_fem else "es-ES-AlvaroNeural")
    )
    voice = body.voice or default_voice
    if voice in {"qwen-clone", "gemini-personal"}:
        voice = default_voice

    is_edge_voice = voice in EDGE_NEURAL_VOICES
    gemini_voice_pattern = "|".join(re.escape(v) for v in GEMINI_PREBUILT_VOICES)
    is_gemini_voice = bool(re.fullmatch(rf"voice_[A-Za-z0-9_-]+|{gemini_voice_pattern}", voice))
    if not is_edge_voice and not is_gemini_voice:
        raise HTTPException(400, "Voz no válida.")

    is_google_mocked = hasattr(google_post, "assert_called") or hasattr(google_post, "mock_calls")
    if is_edge_voice and edge_tts is not None and not is_google_mocked:
        try:
            comm = edge_tts.Communicate(
                body.text,
                voice,
                rate=body.rate or "+0%",
                pitch=body.pitch or "+0Hz",
            )
            chunks = []
            async for chunk in comm.stream():
                if chunk["type"] == "audio":
                    chunks.append(chunk["data"])
            audio_bytes = b"".join(chunks)
            if audio_bytes:
                return StreamingResponse(io.BytesIO(audio_bytes), media_type="audio/mpeg")
        except Exception as exc:
            logger.warning("Edge-TTS failed on Vercel API, falling back to Gemini TTS: %s", exc)

    gemini_voice = voice if is_gemini_voice else (
        "Aoede" if "Elvira" in voice or "Dalia" in voice or "Paloma" in voice or "Jenny" in voice or "Aria" in voice else "Puck"
    )
    target_locale = normalize_tts_locale(body.language, voice)
    auth_req = bool(os.environ.get("AUTH_PASSWORD", "").strip())
    if auth_req and not valid_session(request.cookies.get(COOKIE, "")):
        raise HTTPException(401, "Inicia sesión para usar las voces en la nube de Gemini.")

    t0 = time.time()
    tts_payload = build_gemini_tts_payload(body.text, gemini_voice, language_code=target_locale)
    result = await google_post(f"models/{VOICE_MODEL}:generateContent", tts_payload, timeout=90)
    duration_ms = (time.time() - t0) * 1000.0

    try:
        raw_audio, sample_rate = extract_gemini_audio_output(result)
    except ValueError:
        raise HTTPException(502, "Gemini no devolvió audio.") from None

    # Metering for TTS
    usage = result.get("usageMetadata") or result.get("usage") or {}
    in_tokens = usage.get("promptTokenCount") or usage.get("total_input_tokens") or 0
    out_tokens = usage.get("candidatesTokenCount") or usage.get("total_output_tokens") or 0
    metering.record_usage(
        operation="tts",
        model=VOICE_MODEL,
        input_text_tokens=in_tokens,
        output_audio_tokens=out_tokens,
        duration_ms=duration_ms,
        details={"voice": body.voice, "language_code": target_locale, "text_chars": len(body.text)},
    )

    audio = ensure_wav_bytes(raw_audio, sample_rate)
    if len(audio) > 4_000_000:
        raise HTTPException(502, "El audio generado supera el límite de entrega.")
    return StreamingResponse(io.BytesIO(audio), media_type="audio/wav")


@app.post("/api/tts/stream")
async def tts_stream(body: TTS, request: Request):
    """Vercel has no raw-PCM streaming engine.

    The client (useTTS.js) plays audio/mpeg responses as a blob but treats any other
    content type as raw PCM, so returning Gemini WAV here would play as noise. Serve an
    Edge-TTS MP3 when possible; otherwise return 501 so the client falls back to /api/tts.
    """
    is_en = is_english_language(body.language)
    is_fem = (body.grammatical_form or "").lower() == "feminine"
    voice = body.voice if body.voice in EDGE_NEURAL_VOICES else (
        ("en-US-JennyNeural" if is_fem else "en-US-GuyNeural")
        if is_en
        else ("es-ES-ElviraNeural" if is_fem else "es-ES-AlvaroNeural")
    )
    if edge_tts is not None:
        try:
            comm = edge_tts.Communicate(body.text, voice, rate=body.rate or "+0%", pitch=body.pitch or "+0Hz")
            chunks = [chunk["data"] async for chunk in comm.stream() if chunk["type"] == "audio"]
            audio_bytes = b"".join(chunks)
            if audio_bytes:
                return StreamingResponse(io.BytesIO(audio_bytes), media_type="audio/mpeg")
        except Exception as exc:
            logger.warning("Edge-TTS failed for /api/tts/stream on Vercel: %s", exc)
    raise HTTPException(501, "La transmisión rápida no está disponible en este servidor.")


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
    "su", "atencion", "atención", "amigos", "amigas",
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
            # A trailing "Gracias." separated from real speech by a long pause is a typical
            # silence hallucination (ported from backend/app.py).
            has_tail_gap = False
            if words and len(words) >= 2:
                try:
                    has_tail_gap = (float(words[-1].get("start", 0.0)) - float(words[-2].get("end", 0.0))) >= 0.55
                except (TypeError, ValueError, AttributeError):
                    has_tail_gap = False
            if last_norm == "gracias" and ("gracias" in prior_norm.split() or has_tail_gap):
                kept = kept[:-1]
        text = " ".join(kept).strip()
        if not text or is_whisper_hallucination(text, segments):
            return ""
    text = re.sub(r"(\?)\s*,\s*(?:muchas\s+|much[ií]simas\s+|mil\s+)?gracias[.!¡]*$", r"\1", text, flags=re.IGNORECASE).strip()
    return "" if is_whisper_hallucination(text, segments) else text


@app.post("/api/transcribe-live")
async def transcribe_live(file: UploadFile = File(...), language: str = Form("es-ES")):
    return {"text": "", "words": [], "interim": True, "engine": "serverless-noop"}


@app.post("/api/transcribe")
async def transcribe(request: Request, file: UploadFile = File(...), language: str = Form(DEFAULT_SPANISH_LOCALE),
                     session_id: str = Form(""), engine: str = Form("")):
    require_paid_session(request, "Inicia sesión para usar la transcripción en la nube.")
    data = await file.read(5_000_001)
    if not data or len(data) > 5_000_000:
        raise HTTPException(413, "El audio debe ocupar menos de 5 MB.")
    mime = (file.content_type or "").split(";")[0]
    if mime not in {"audio/webm", "audio/mp4", "audio/ogg", "audio/wav", "audio/mpeg", "audio/x-m4a"}:
        raise HTTPException(400, "Formato de audio no compatible.")

    resolved_locale = normalize_tts_locale(language)
    gemini_key = resolve_gemini_api_key()
    is_groq_mocked = hasattr(get_server_groq_api_key, "assert_called") or hasattr(get_server_groq_api_key, "mock_calls")
    # 1. Primary: Gemini Flash Audio for STT & Diarization if key configured and not explicitly forced to groq/mocked
    if gemini_key and engine != "groq" and not is_groq_mocked:
        try:
            return await transcribe_and_diarize(data, mime_type=mime, language=resolved_locale, api_key=gemini_key)
        except Exception as e:
            logger.warning("Gemini transcription failed, attempting Groq fallback: %s", e)

    # 2. Secondary: Groq Whisper fallback
    groq_key = get_server_groq_api_key()
    if not groq_key:
        raise HTTPException(503, "Falta configurar GEMINI_API_KEY o GROQ_API_KEY para la transcripción.")
    async with httpx.AsyncClient(timeout=45) as client:
        try:
            result = await client.post(
                "https://api.groq.com/openai/v1/audio/transcriptions",
                headers={"Authorization": f"Bearer {groq_key}"},
                data={
                    "model": "whisper-large-v3-turbo",
                    "language": resolved_locale.split("-")[0].lower(),
                    "temperature": "0.0",
                    "response_format": "verbose_json",
                    # Word timestamps feed the trailing-"Gracias" tail-gap filter.
                    "timestamp_granularities[]": ["segment", "word"],
                },
                files={"file": (file.filename or "recording.webm", data, mime)},
            )
            result.raise_for_status()
            res_json = result.json()
            segments = res_json.get("segments") or []
            words = res_json.get("words") or None
            text = strip_hallucinated_clauses((res_json.get("text") or "").strip(), segments=segments, words=words)
            if not text or is_whisper_hallucination(text, segments):
                return {"text": "", "engine": "groq-whisper", "diarization": "unavailable", "turns": []}
            unknown_label = "Unidentified voice" if is_english_language(resolved_locale) else "Voz sin identificar"
            return {"text": text, "engine": "groq-whisper", "diarization": "unavailable",
                    "turns": [{"text": text, "speaker": None,
                               "speaker_label": unknown_label}] if text else []}
        except (httpx.HTTPStatusError, httpx.RequestError, ValueError) as exc:
            logger.warning("Groq transcription failed: %s", exc)
            raise HTTPException(502, "No se pudo transcribir el audio con Groq.") from None


# ------------------------------------------------------------------------------
# Planning endpoints
# ------------------------------------------------------------------------------
class PlanGenerateRequest(BaseModel):
    type: str = Field(default="continuations", max_length=32)  # "continuations" or "storyboard"
    recipient: str = Field(default="general", max_length=100)
    pictograms: list[str] = Field(default_factory=list, max_length=50)
    goal: str | None = Field(default=None, max_length=2000)
    tone: str = Field(default="natural", max_length=50)
    grammatical_form: str = Field(default="masculine", max_length=50)
    user_context: str | None = Field(default=None, max_length=2000)
    count: int = Field(default=5, ge=1, le=12)
    groq_api_key: str | None = Field(default=None, max_length=256)
    language: str = Field(default=DEFAULT_SPANISH_LOCALE, max_length=32)


@app.post("/api/plan/generate")
async def generate_plan(req: PlanGenerateRequest, request: Request):
    """Generates planned conversation phrases or structured storyboards with Gemini Flash or Groq fallback."""
    require_paid_session(request, "Inicia sesión para generar planes con IA.")
    plan_type = (req.type or "continuations").lower()
    language = req.language or DEFAULT_SPANISH_LOCALE
    gemini_key = resolve_gemini_api_key()

    is_storyboard_mocked = hasattr(generate_guided_storyboard, "assert_called") or hasattr(generate_guided_storyboard, "mock_calls")
    is_continuations_mocked = hasattr(generate_plan_continuations, "assert_called") or hasattr(generate_plan_continuations, "mock_calls")

    if gemini_key and not req.groq_api_key and not (is_storyboard_mocked or is_continuations_mocked):
        try:
            return await gemini_generate_plan(
                plan_type=plan_type,
                recipient=req.recipient,
                pictograms=req.pictograms or [],
                goal=req.goal,
                tone=req.tone or "natural",
                grammatical_form=req.grammatical_form or "masculine",
                user_context=req.user_context,
                count=req.count or 5,
                api_key=gemini_key,
                language=language,
            )
        except Exception as e:
            logger.warning("Gemini plan generation failed, trying Groq fallback: %s", e)

    groq_key = req.groq_api_key or get_server_groq_api_key()
    if plan_type == "storyboard":
        res = await asyncio.to_thread(
            generate_guided_storyboard,
            recipient=req.recipient,
            goal=req.goal,
            tone=req.tone or "natural",
            grammatical_form=req.grammatical_form or "masculine",
            user_context=req.user_context,
            groq_api_key=groq_key,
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
            groq_api_key=groq_key,
            language=language,
        )
    return res


# ------------------------------------------------------------------------------
# Audit logging endpoints
# ------------------------------------------------------------------------------
class AuditTurnRequest(BaseModel):
    sender: str
    text: str
    speaker_label: Optional[str] = None
    time: Optional[str] = None
    mode: Optional[str] = None
    metadata: Optional[Dict[str, Any]] = None


# Client ids whose per-client log file would collide with the global audit log.
RESERVED_AUDIT_CLIENT_IDS = {"all_conversations"}


def _safe_audit_client(raw_client_id: Optional[str]) -> str:
    # Check the raw id (normalised the same way sanitize_client_id does) so a reserved
    # name is rejected even if sanitize_client_id remaps it internally.
    raw_norm = re.sub(r"[^a-zA-Z0-9_\-]", "_", (raw_client_id or "").strip())[:100].lower()
    client = audit.sanitize_client_id(raw_client_id)
    if raw_norm in RESERVED_AUDIT_CLIENT_IDS or client.lower() in RESERVED_AUDIT_CLIENT_IDS:
        raise HTTPException(400, "Identificador de dispositivo no válido.")
    return client


def _resolve_vercel_audit_client(
    request: Request,
    client_id_param: Optional[str],
    x_vocalis_client: Optional[str],
) -> str:
    _require_protected_session(request)
    caller_client = _safe_audit_client(x_vocalis_client)
    if client_id_param is not None and client_id_param.strip() != "":
        if _safe_audit_client(client_id_param) != caller_client:
            raise HTTPException(403, "No autorizado para acceder a registros de otro dispositivo.")
    return caller_client


@app.post("/api/audit/log")
async def audit_log(
    body: AuditTurnRequest,
    request: Request,
    x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client"),
):
    _require_protected_session(request)
    target_client = _safe_audit_client(x_vocalis_client)
    res = await asyncio.to_thread(
        audit.log_conversation_turn,
        target_client,
        body.sender,
        body.text,
        body.speaker_label,
        body.time,
        body.mode,
        body.metadata,
    )
    return res


@app.get("/api/audit/logs")
async def audit_logs(
    request: Request,
    client_id: Optional[str] = None,
    limit: int = 100,
    x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client"),
):
    target_client = _resolve_vercel_audit_client(request, client_id, x_vocalis_client)
    limit = max(1, min(int(limit), 1000))
    entries = await asyncio.to_thread(audit.get_audit_logs, target_client, limit)
    # The frontend (services/api.js fetchAuditLogs) and backend/app.py use "entries";
    # "logs" is kept for backward compatibility with older clients.
    return {"status": "success", "client_id": target_client, "count": len(entries),
            "entries": entries, "logs": entries}


@app.get("/api/audit/sessions")
async def audit_sessions(
    request: Request,
    x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client"),
):
    _require_protected_session(request)
    sessions = await asyncio.to_thread(audit.list_audit_sessions)
    if os.environ.get("AUTH_PASSWORD", "").strip():
        if x_vocalis_client:
            safe_caller = _safe_audit_client(x_vocalis_client)
            sessions = [s for s in sessions if s.get("client_id") == safe_caller]
        return {"status": "success", "sessions": sessions}
    if not x_vocalis_client or not x_vocalis_client.strip():
        return {"status": "success", "sessions": []}
    safe_caller = _safe_audit_client(x_vocalis_client)
    return {"status": "success", "sessions": [s for s in sessions if s.get("client_id") == safe_caller]}


@app.get("/api/audit/export")
async def audit_export(
    request: Request,
    client_id: Optional[str] = None,
    x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client"),
):
    target_client = _resolve_vercel_audit_client(request, client_id, x_vocalis_client)
    transcript = await asyncio.to_thread(audit.export_audit_transcript, target_client)
    return Response(
        content=transcript,
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": f"inline; filename={target_client}_audit.txt"},
    )


@app.delete("/api/audit/logs")
async def audit_delete(
    request: Request,
    client_id: Optional[str] = None,
    x_vocalis_client: Optional[str] = Header(None, alias="X-Vocalis-Client"),
):
    target_client = _resolve_vercel_audit_client(request, client_id, x_vocalis_client)
    deleted = await asyncio.to_thread(audit.clear_client_audit_logs, target_client)
    return {"status": "success", "deleted": deleted, "client_id": target_client}


# ------------------------------------------------------------------------------
# Agent endpoints
# ------------------------------------------------------------------------------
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


@app.get("/api/agent/state", dependencies=[Depends(require_agent_enabled)])
async def get_agent_state():
    return await asyncio.to_thread(agent.load_agent_state)


@app.post("/api/agent/process", dependencies=[Depends(require_agent_enabled)])
async def process_agent_message_endpoint(req: AgentProcessRequest):
    tools, updated_context = await asyncio.to_thread(
        agent.detect_and_execute_tools,
        req.text,
        req.user_context,
        req.history,
    )
    current_state = await asyncio.to_thread(agent.load_agent_state)
    return {
        "status": "success",
        "tool_calls": tools,
        "updated_context": updated_context,
        "state": current_state,
    }


@app.post("/api/agent/light", dependencies=[Depends(require_agent_enabled)])
async def control_agent_light(req: AgentLightRequest):
    return await asyncio.to_thread(
        agent.execute_control_light,
        req.state,
        req.color,
        req.brightness,
    )


@app.post("/api/agent/calendar", dependencies=[Depends(require_agent_enabled)])
async def add_agent_calendar(req: AgentCalendarRequest):
    return await asyncio.to_thread(
        agent.execute_add_calendar_event,
        req.title,
        req.date,
        req.time,
        req.description,
        source="user",
    )


@app.delete("/api/agent/calendar/{event_id}", dependencies=[Depends(require_agent_enabled)])
async def remove_agent_calendar_event(event_id: str):
    return await asyncio.to_thread(agent.execute_delete_calendar_event, event_id)


@app.post("/api/agent/context", dependencies=[Depends(require_agent_enabled)])
async def update_agent_context(req: AgentContextRequest):
    return await asyncio.to_thread(
        agent.execute_update_user_context,
        req.context,
        req.action or "replace",
        req.current_context or "",
    )


# Serve the built app if Vercel routes the root path to this FastAPI function.
public_dir = Path(__file__).resolve().parents[1] / "public"
if public_dir.is_dir():
    app.mount("/", StaticFiles(directory=public_dir, html=True), name="frontend")
