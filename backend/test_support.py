"""Shared isolation for the backend unit tests (no test cases here).

Import this module FIRST in every test module, before importing ``backend.*``
or ``api.*``. It:

* points every persistent path (metering, audit logs, agent state, Qwen voice
  profiles) at a throw-away directory so tests never touch the live ``data/``
  directory or ``/tmp/vocalis_gemini_metering.json`` used by a running server;
* disables model preloading; and
* blocks all outbound network connections (Gemini, Groq, Edge-TTS, the local
  streaming worker, ...). Tests must mock the calls they need.

Set ``VOCALIS_TEST_DATA_DIR`` to choose the scratch directory; otherwise a
fresh temporary directory is used. Explicitly provided path variables are
respected unless they point at live data locations.
"""

from __future__ import annotations

import os
import socket
import tempfile
from pathlib import Path

_PROJECT_ROOT = Path(__file__).resolve().parent.parent
_LIVE_PREFIXES = (
    str(_PROJECT_ROOT / "data"),
    "/tmp/vocalis_gemini_metering.json",
    "/tmp/vocalis_audit_logs",
    "/tmp/vocalis_agent_state.json",
    "/app/data",
    str(_PROJECT_ROOT.parent / "qwen3-tts-runtime"),
)

TEST_DATA_DIR = Path(
    os.environ.get("VOCALIS_TEST_DATA_DIR") or tempfile.mkdtemp(prefix="vocalis-tests-")
).expanduser()
TEST_DATA_DIR.mkdir(parents=True, exist_ok=True)


def _isolated(var: str, default: Path) -> None:
    current = os.environ.get(var, "").strip()
    if current and not any(os.path.abspath(current).startswith(p) for p in _LIVE_PREFIXES):
        return
    os.environ[var] = str(default)


_isolated("VOCALIS_METERING_FILE", TEST_DATA_DIR / "metering.json")
_isolated("VOCALIS_AUDIT_LOG_DIR", TEST_DATA_DIR / "audit_logs")
_isolated("VOCALIS_AGENT_STATE_FILE", TEST_DATA_DIR / "agent_state.json")
_isolated("QWEN_VOICE_PROFILE_DIRECTORY", TEST_DATA_DIR / "voice_profiles")
_isolated("QWEN_VOICE_PROFILE", TEST_DATA_DIR / "legacy_saved_voice.pt")
_isolated("GROQ_API_KEY_FILE", TEST_DATA_DIR / "no_groq_key")
os.environ["VOCALIS_METERING_SAVE_INTERVAL"] = "0"
os.environ["QWEN_TTS_PRELOAD"] = "false"
os.environ.setdefault("STREAMING_TTS_URL", "http://127.0.0.1:9")


# ---------------------------------------------------------------------------
# Outbound network guard
# ---------------------------------------------------------------------------
class NetworkBlockedError(ConnectionRefusedError):
    pass


_real_connect = socket.socket.connect
_real_connect_ex = socket.socket.connect_ex


def _is_inet(sock: socket.socket) -> bool:
    return sock.family in (socket.AF_INET, socket.AF_INET6)


def _blocked_connect(self, address):  # type: ignore[no-untyped-def]
    if _is_inet(self):
        raise NetworkBlockedError(f"Network access is blocked in unit tests: {address!r}")
    return _real_connect(self, address)


def _blocked_connect_ex(self, address):  # type: ignore[no-untyped-def]
    if _is_inet(self):
        raise NetworkBlockedError(f"Network access is blocked in unit tests: {address!r}")
    return _real_connect_ex(self, address)


def _blocked_getaddrinfo(host, *args, **kwargs):  # type: ignore[no-untyped-def]
    raise socket.gaierror(f"DNS lookups are blocked in unit tests: {host!r}")


socket.socket.connect = _blocked_connect  # type: ignore[method-assign]
socket.socket.connect_ex = _blocked_connect_ex  # type: ignore[method-assign]
socket.getaddrinfo = _blocked_getaddrinfo  # type: ignore[assignment]


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
FAKE_MP3 = b"ID3" + b"\x00" * 4096


class FakeEdgeCommunicate:
    """Offline stand-in for ``edge_tts.Communicate``."""

    def __init__(self, text, voice, rate="+0%", pitch="+0Hz", **_kwargs):
        self.text = text
        self.voice = voice

    async def stream(self):
        yield {"type": "audio", "data": FAKE_MP3}


class FakeEdgeTTS:
    Communicate = FakeEdgeCommunicate
