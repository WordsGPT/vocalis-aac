"""Lazy Qwen3-TTS voice-clone provider for the Vocalis API."""

from __future__ import annotations

import io
import hashlib
import importlib.util
import os
import tempfile
import threading
import wave
from collections import OrderedDict
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import numpy as np

MAX_CACHED_PROMPTS = 64


MODEL_ALIASES = {
    "fast": "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
    "0.6b": "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
    "quality": "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
    "1.7b": "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
}
_configured_model = os.environ.get("QWEN_TTS_MODEL", "fast").strip()
MODEL_ID = MODEL_ALIASES.get(_configured_model.lower(), _configured_model)
ATTENTION_MODE = os.environ.get("QWEN_TTS_ATTENTION", "auto").strip().lower()
# Upper bound on generated codec tokens per request (12 Hz codec: ~12 tokens per
# second of audio). The per-request cap scales with text length so long
# phrases are not truncated, while a missed end token stays bounded.
MAX_NEW_TOKENS = int(os.environ.get("QWEN_TTS_MAX_NEW_TOKENS", "1536"))


def max_new_tokens_for_text(text: str, upper: int = MAX_NEW_TOKENS) -> int:
    """~3 tokens per character (generous for normal speech), min 96."""
    return max(96, min(int(upper), len(text or "") * 3))
DEFAULT_PROFILE = Path(__file__).resolve().parents[2] / "qwen3-tts-runtime" / "saved_voice.pt"
PROFILE_PATH = Path(os.environ.get("QWEN_VOICE_PROFILE", str(DEFAULT_PROFILE))).expanduser()
PROFILE_DIRECTORY = Path(os.environ.get(
    "QWEN_VOICE_PROFILE_DIRECTORY",
    str(DEFAULT_PROFILE.parent / "voice_profiles"),
)).expanduser()
# The legacy single-user profile (QWEN_VOICE_PROFILE) belongs to the owner.
# It is only used as a fallback for the client ids listed here (comma
# separated); every other device must clone its own voice first.
LEGACY_PROFILE_CLIENT_IDS = frozenset(
    cid.strip()
    for cid in os.environ.get("QWEN_LEGACY_PROFILE_CLIENT_IDS", "").split(",")
    if cid.strip()
)


def legacy_profile_allowed(client_id: str | None) -> bool:
    return bool(client_id) and client_id in LEGACY_PROFILE_CLIENT_IDS


@dataclass(frozen=True)
class VoiceStatus:
    available: bool
    loaded: bool
    profile: str
    model: str
    attention: str | None = None
    error: str | None = None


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


class QwenVoiceClone:
    """Loads the large model only when the cloned voice is first requested."""

    def __init__(self) -> None:
        self._model: Any = None
        self._prompts: OrderedDict[str, tuple[str, int, Any]] = OrderedDict()
        self._error: str | None = None
        self._attention: str | None = None
        self._lock = threading.Lock()

    @staticmethod
    def _profile_key(client_id: str) -> str:
        if not client_id or len(client_id) > 200:
            raise ValueError("A valid client ID is required")
        return hashlib.sha256(client_id.encode("utf-8")).hexdigest()

    @staticmethod
    def is_valid_client_id(client_id: str | None) -> bool:
        return bool(client_id) and len(client_id) <= 200

    def profile_path(self, client_id: str) -> Path:
        return PROFILE_DIRECTORY / f"{self._profile_key(client_id)}.pt"

    def has_client_profile(self, client_id: str | None = None) -> bool:
        if not client_id:
            return False
        try:
            if self.profile_path(client_id).is_file():
                return True
        except ValueError:
            return False
        return legacy_profile_allowed(client_id) and PROFILE_PATH.is_file()

    def resolve_profile_path(self, client_id: str) -> Path:
        """Profile for this client; the owner's legacy profile only for allow-listed ids."""
        path = self.profile_path(client_id)
        if path.is_file():
            return path
        if legacy_profile_allowed(client_id) and PROFILE_PATH.is_file():
            return PROFILE_PATH
        raise FileNotFoundError("No voice has been cloned on this device yet")

    def status(self, client_id: str | None = None) -> VoiceStatus:
        profile_path = self.profile_path(client_id) if client_id else PROFILE_PATH
        key = self._profile_key(client_id) if client_id else "legacy"
        return VoiceStatus(
            available=profile_path.is_file(),
            loaded=self._model is not None and (key in self._prompts or (not client_id and "legacy" in self._prompts)),
            profile=str(profile_path),
            model=MODEL_ID,
            attention=self._attention,
            error=self._error,
        )

    @staticmethod
    def _attention_implementation(cuda_available: bool) -> str | None:
        if ATTENTION_MODE in {"none", "eager"}:
            return None if ATTENTION_MODE == "none" else "eager"
        if ATTENTION_MODE not in {"", "auto"}:
            return ATTENTION_MODE
        if cuda_available and importlib.util.find_spec("flash_attn") is not None:
            return "flash_attention_2"
        # The Qwen wrapper's eager path is substantially faster than SDPA for
        # token-by-token generation in the current runtime.
        return None

    @staticmethod
    def _speaker_embedding_size(model: Any) -> int | None:
        config = getattr(getattr(model, "model", None), "config", None)
        speaker_config = getattr(config, "speaker_encoder_config", None)
        if isinstance(speaker_config, dict):
            return speaker_config.get("enc_dim")
        return getattr(speaker_config, "enc_dim", None)

    def _profile_item(self, item: dict[str, Any], VoiceClonePromptItem: Any) -> Any:
        """Make a saved prompt compatible with the selected model size.

        The 1.7B and 0.6B checkpoints share speech-code geometry, but their
        speaker encoders emit different embedding sizes. When necessary, decode
        the saved reference codes and re-extract the embedding with this model.
        """
        embedding = item["ref_spk_embedding"]
        expected_size = self._speaker_embedding_size(self._model)
        actual_size = int(embedding.numel())
        if expected_size is not None and actual_size != expected_size:
            ref_code = item.get("ref_code")
            if ref_code is None:
                raise RuntimeError(
                    f"Voice profile embedding has {actual_size} values, but {MODEL_ID} "
                    f"expects {expected_size}; reference speech codes are unavailable"
                )
            wavs, sample_rate = self._model.model.speech_tokenizer.decode(
                [{"audio_codes": ref_code}]
            )
            rebuilt = self._model.create_voice_clone_prompt(
                ref_audio=(wavs[0], sample_rate),
                ref_text=item.get("ref_text"),
                x_vector_only_mode=bool(item.get("x_vector_only_mode", False)),
            )
            if not rebuilt:
                raise RuntimeError("Could not adapt the saved voice profile")
            return rebuilt[0]

        return VoiceClonePromptItem(
            ref_code=item.get("ref_code"),
            ref_spk_embedding=embedding,
            x_vector_only_mode=bool(item.get("x_vector_only_mode", False)),
            icl_mode=bool(item.get("icl_mode", True)),
            ref_text=item.get("ref_text"),
        )

    def _load_model(self) -> None:
        if self._model is not None:
            return

        import torch
        from qwen_tts import Qwen3TTSModel

        device = "cuda:0" if torch.cuda.is_available() else "cpu"
        dtype = torch.bfloat16 if torch.cuda.is_available() else torch.float32
        self._attention = self._attention_implementation(torch.cuda.is_available())
        self._model = Qwen3TTSModel.from_pretrained(
            MODEL_ID,
            device_map=device,
            dtype=dtype,
            attn_implementation=self._attention,
        )

    def _load(self, client_id: str) -> Any:
        key = self._profile_key(client_id)
        try:
            profile_path = self.resolve_profile_path(client_id)
        except FileNotFoundError as exc:
            raise RuntimeError(str(exc)) from exc

        resolved_str = str(profile_path)
        mtime_ns = profile_path.stat().st_mtime_ns
        cached = self._prompts.get(key)
        if self._model is not None and cached and cached[0] == resolved_str and cached[1] == mtime_ns:
            self._prompts.move_to_end(key)
            return cached[2]

        import torch
        from qwen_tts import VoiceClonePromptItem

        self._load_model()

        payload = torch.load(profile_path, map_location="cpu", weights_only=True)
        items = [
            self._profile_item(item, VoiceClonePromptItem)
            for item in payload.get("items", [])
        ]
        if not items:
            raise RuntimeError("The saved voice profile contains no prompt data")
        self._prompts[key] = (resolved_str, mtime_ns, items)
        self._prompts.move_to_end(key)
        while len(self._prompts) > MAX_CACHED_PROMPTS:
            self._prompts.popitem(last=False)
        return items

    def clone_from_audio(self, audio_path: str, client_id: str) -> None:
        """Create and persist a transcript-free speaker-embedding profile."""
        import torch

        with self._lock:
            try:
                key = self._profile_key(client_id)
                profile_path = self.profile_path(client_id)
                self._load_model()
                prompt = self._model.create_voice_clone_prompt(
                    ref_audio=audio_path,
                    ref_text=None,
                    x_vector_only_mode=True,
                )
                if not prompt:
                    raise RuntimeError("Qwen did not create a voice profile")

                profile_path.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.NamedTemporaryFile(
                    dir=profile_path.parent,
                    prefix=".voice-",
                    suffix=".pt",
                    delete=False,
                ) as temporary:
                    temporary_path = Path(temporary.name)
                try:
                    torch.save({"items": [asdict(item) for item in prompt]}, temporary_path)
                    temporary_path.chmod(0o600)
                    temporary_path.replace(profile_path)
                finally:
                    temporary_path.unlink(missing_ok=True)

                mtime_ns = profile_path.stat().st_mtime_ns
                self._prompts[key] = (str(profile_path), mtime_ns, prompt)
                self._prompts.move_to_end(key)
                while len(self._prompts) > MAX_CACHED_PROMPTS:
                    self._prompts.popitem(last=False)
                self._error = None
            except Exception as exc:
                self._error = f"{type(exc).__name__}: {exc}"
                raise

    def preload_model(self) -> None:
        """Load the shared model without loading any user's voice profile."""
        with self._lock:
            try:
                self._load_model()
                self._error = None
            except Exception as exc:
                self._error = f"{type(exc).__name__}: {exc}"
                raise

    @staticmethod
    def _wav_bytes(audio: np.ndarray, sample_rate: int) -> bytes:
        samples = np.asarray(audio, dtype=np.float32).squeeze()
        samples = np.clip(samples, -1.0, 1.0)
        pcm = (samples * 32767.0).astype("<i2")
        output = io.BytesIO()
        with wave.open(output, "wb") as wav_file:
            wav_file.setnchannels(1)
            wav_file.setsampwidth(2)
            wav_file.setframerate(int(sample_rate))
            wav_file.writeframes(pcm.tobytes())
        return output.getvalue()

    def synthesize(self, text: str, language: str, client_id: str) -> bytes:
        qwen_lang = normalize_qwen_language(language)
        with self._lock:
            try:
                prompt_items = self._load(client_id)
                wavs, sample_rate = self._model.generate_voice_clone(
                    text=text,
                    language=qwen_lang,
                    voice_clone_prompt=prompt_items,
                    # Protect interactive use from a rare missed end token. The
                    # text-relative cap remains generous for normal speech.
                    max_new_tokens=max_new_tokens_for_text(text),
                )
                self._error = None
                return self._wav_bytes(wavs[0], sample_rate)
            except Exception as exc:
                self._error = f"{type(exc).__name__}: {exc}"
                raise


qwen_voice = QwenVoiceClone()
