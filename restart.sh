#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
KIT_ROOT="$(cd -- "$SCRIPT_DIR/../../.." && pwd)"
cd "$SCRIPT_DIR"

if [[ -f "$KIT_ROOT/.env.shared" ]]; then
  set -a; source "$KIT_ROOT/.env.shared"; set +a
fi
if [[ -f "$SCRIPT_DIR/.env" ]]; then
  set -a; source "$SCRIPT_DIR/.env"; set +a
fi

HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8000}"
TTS_PORT="${TTS_PORT:-8002}"
export PATH="/root/.local/bin:/usr/local/bin:$PATH"
export HF_HOME="${HF_HOME:-$HOME/.cache/huggingface}"
export HF_HUB_DISABLE_XET="${HF_HUB_DISABLE_XET:-1}"

pkill -f "[u]vicorn backend.app:app" 2>/dev/null || true
pkill -f "[u]vicorn backend.streaming_voice_server:app" 2>/dev/null || true
sleep 0.5

FAST_TTS_PYTHON="$SCRIPT_DIR/../faster-qwen3-tts/.venv/bin/python"
if [[ -x "$FAST_TTS_PYTHON" ]]; then
  echo "[Vocalis] Starting CUDA-graph Qwen3-TTS worker on 127.0.0.1:${TTS_PORT}..."
  setsid env PYTHONUNBUFFERED=1 PATH="$PATH" HF_HOME="$HF_HOME" STREAMING_TTS_PORT="$TTS_PORT" \
    "$FAST_TTS_PYTHON" -m uvicorn backend.streaming_voice_server:app \
    --host 127.0.0.1 --port "$TTS_PORT" --timeout-keep-alive 30 \
    > /tmp/vocalis-streaming-tts.log 2>&1 < /dev/null &
fi

PYTHON_BIN="$SCRIPT_DIR/../qwen3-tts-runtime/.venv/bin/python"
if [[ ! -x "$PYTHON_BIN" ]]; then
  PYTHON_BIN="${PYTHON_BIN_FALLBACK:-python3}"
fi

NVIDIA_LIBS="$("$PYTHON_BIN" -c 'import glob, site; dirs=[]; [dirs.extend(glob.glob(p + "/nvidia/*/lib")) for p in (site.getsitepackages() + [site.getusersitepackages()])]; print(":".join(sorted(set(dirs))))' 2>/dev/null || true)"
export LD_LIBRARY_PATH="${NVIDIA_LIBS}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"

echo "[Vocalis] Starting FastAPI backend on ${HOST}:${PORT}..."
setsid env PYTHONUNBUFFERED=1 PATH="$PATH" LD_LIBRARY_PATH="$LD_LIBRARY_PATH" HF_HOME="$HF_HOME" \
  STREAMING_TTS_URL="http://127.0.0.1:${TTS_PORT}" \
  "$PYTHON_BIN" -m uvicorn backend.app:app \
  --host "$HOST" --port "$PORT" --timeout-keep-alive 30 \
  > /tmp/vocalis-backend.log 2>&1 < /dev/null &

for _ in {1..90}; do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    echo "[Vocalis] Ready at http://${HOST}:${PORT}/"
    exit 0
  fi
  sleep 0.5
done
echo "[Vocalis] Backend still warming up or failed; check /tmp/vocalis-backend.log" >&2
exit 1
