#!/usr/bin/env bash
# ==============================================================================
# Vocalis AAC - Fast Restart & Tailscale Guardian
# ==============================================================================
# Quickly restarts the backend, verifies Tailscale connectivity, detects
# if Tailscale assigned a '-1' collision name, and ensures the background
# self-healing watchdog daemon (scripts/watchdog.sh) is running.
# ==============================================================================

set -euo pipefail

SCRIPT_PATH="$(readlink -f "${BASH_SOURCE[0]}")"
DIR="$(cd "$(dirname "$SCRIPT_PATH")" >/dev/null 2>&1 && pwd)"
cd "$DIR"

FORCE_COLLISION=0
CHECK_ONLY=0
REBUILD_FRONTEND=0
LOCAL_ONLY=0
NO_WATCHDOG=0
STOP_WATCHDOG=0

for arg in "$@"; do
    case "$arg" in
        -f|--force)
            FORCE_COLLISION=1
            ;;
        -c|--check|--status)
            CHECK_ONLY=1
            ;;
        -b|--build)
            REBUILD_FRONTEND=1
            ;;
        --no-build)
            REBUILD_FRONTEND=0
            ;;
        -l|--local)
            LOCAL_ONLY=1
            ;;
        --no-watchdog)
            NO_WATCHDOG=1
            ;;
        --stop-watchdog)
            STOP_WATCHDOG=1
            ;;
        -h|--help)
            echo "Uso: $0 [opciones]"
            echo ""
            echo "Opciones:"
            echo "  -f, --force          Continuar incluso si Tailscale forzó el sufijo '-1' (URL ocupada)"
            echo "  -c, --check          Verificar el estado del servidor, Tailscale y Watchdog sin reiniciar"
            echo "  -b, --build          Reconstruir el frontend (npm run build) antes de iniciar"
            echo "      --no-build       No reconstruir el frontend si ya existe frontend/dist"
            echo "  -l, --local          Iniciar servidor solo en local (puerto 8000) sin requerir Tailscale"
            echo "      --no-watchdog    No iniciar el demonio de supervisión automática (watchdog)"
            echo "      --stop-watchdog  Detener el demonio watchdog en segundo plano y salir"
            echo "  -h, --help           Mostrar esta ayuda"
            exit 0
            ;;
        *)
            echo "Opción desconocida: $arg"
            echo "Usa '$0 --help' para ver las opciones."
            exit 1
            ;;
    esac
done

export PATH="/home/jovyan/samer/clara/.tailscale:$PATH"

if [ "$STOP_WATCHDOG" -eq 1 ]; then
    "$DIR/scripts/watchdog.sh" --stop
    exit 0
fi

echo "=================================================================="
echo "  🚀 Vocalis AAC - Gestor de Reinicio y Tailscale"
echo "=================================================================="

check_backend_healthy() {
    python3 -c "
import urllib.request, sys
try:
    with urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=2) as r:
        sys.exit(0 if r.status == 200 else 1)
except Exception:
    sys.exit(1)
" >/dev/null 2>&1
}

get_backend_health_json() {
    python3 -c "
import urllib.request
try:
    with urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=2) as r:
        print(r.read().decode('utf-8'))
except Exception as e:
    print('{}')
" 2>/dev/null
}

check_funnel_for_dnsname() {
    local dnsname="$1"
    python3 - "$dnsname" << 'PYEOF' 2>/dev/null
import json, subprocess, sys
dnsname = sys.argv[1].replace("https://", "").rstrip("/") if len(sys.argv) > 1 else ""
if not dnsname:
    sys.exit(1)
try:
    raw = subprocess.check_output(["tailscale", "funnel", "status", "--json"], stderr=subprocess.DEVNULL, timeout=5, text=True)
    data = json.loads(raw or "{}")
except Exception:
    sys.exit(1)

host_port = f"{dnsname}:443"
web_cfg = (data.get("Web") or {}).get(host_port) or {}
handlers = web_cfg.get("Handlers") or {}
root_proxy = (handlers.get("/") or {}).get("Proxy", "")
allow_funnel = bool((data.get("AllowFunnel") or {}).get(host_port, False))
tcp_https = bool(((data.get("TCP") or {}).get("443") or {}).get("HTTPS", False))

if root_proxy == "http://127.0.0.1:8000" and allow_funnel and tcp_https:
    sys.exit(0)
sys.exit(1)
PYEOF
}

TAILSCALE_URL=""
if [ "$LOCAL_ONLY" -eq 0 ]; then
    # ------------------------------------------------------------------------------
    # 1. Verificar y levantar tailscaled si está caído
    # ------------------------------------------------------------------------------
    echo "🔍 [1/4] Verificando daemon de Tailscale (tailscaled)..."
    if ! pgrep -x "tailscaled" >/dev/null 2>&1 || ! tailscale status --json >/dev/null 2>&1; then
        echo "  ⚠️  tailscaled no está corriendo o no responde. Iniciando en modo userspace..."
        pkill -x "tailscaled" 2>/dev/null || true
        sleep 0.5
        mkdir -p /var/run/tailscale /var/lib/tailscale
        STATE_ARGS="--state=/var/lib/tailscale/tailscaled.state"
        if [ -f "$DIR/../.tailscale/tailscaled.state" ]; then
            ln -sf "$DIR/../.tailscale/tailscaled.state" /var/lib/tailscale/tailscaled.state 2>/dev/null || true
            STATE_ARGS="--state=$DIR/../.tailscale/tailscaled.state --statedir=$DIR/../.tailscale"
        fi
        TAILSCALED_BIN="/usr/sbin/tailscaled"
        if [ ! -x "$TAILSCALED_BIN" ]; then
            TAILSCALED_BIN="/home/jovyan/samer/clara/.tailscale/tailscaled"
        fi
        setsid "$TAILSCALED_BIN" --tun=userspace-networking \
          $STATE_ARGS \
          >> /tmp/tailscaled.log 2>&1 < /dev/null &
        disown $! 2>/dev/null || true
        
        # Esperar hasta 10 segundos para que responda el socket
        for _ in {1..20}; do
            if tailscale status --json >/dev/null 2>&1; then
                break
            fi
            sleep 0.5
        done
    fi

    if ! tailscale status --json >/dev/null 2>&1; then
        echo "❌ Error: tailscaled no pudo iniciarse. Revisa /tmp/tailscaled.log" >&2
        exit 2
    fi
    echo "  ✅ tailscaled está activo."

    # ------------------------------------------------------------------------------
    # 2. Comprobar colisión de nombre Tailscale (-1 forzado)
    # ------------------------------------------------------------------------------
    echo "🔍 [2/4] Comprobando nombre y URL de Tailscale..."
    CHECK_OPTS=""
    if [ "$FORCE_COLLISION" -eq 1 ]; then
        CHECK_OPTS="--allow-collision"
    fi

    if ! python3 "$DIR/scripts/check_tailscale.py" $CHECK_OPTS; then
        # El script ya imprimió la alerta y las instrucciones de Tailscale admin
        exit 1
    fi

    TAILSCALE_URL="$(python3 "$DIR/scripts/check_tailscale.py" --url-only 2>/dev/null || true)"

    # ------------------------------------------------------------------------------
    # 3. Asegurar que Funnel está activo para el puerto 8000 (y 8443/10000) en el DNS actual
    # ------------------------------------------------------------------------------
    if ! check_funnel_for_dnsname "$TAILSCALE_URL"; then
        echo "  🌐 Configurando Tailscale Funnel (:443->8000, :8443->8010, :10000->8090)..."
        "$DIR/scripts/watchdog.sh" --once >/dev/null 2>&1 || tailscale funnel --bg --yes 8000 >/dev/null 2>&1 || true
    fi
else
    echo "⚡ Modo local activado: omitiendo configuración de Tailscale."
fi

# Si solo es chequeo de estado, verificar puerto 8000 y watchdog y salir
if [ "$CHECK_ONLY" -eq 1 ]; then
    echo ""
    echo "🔍 Verificando estado del servidor web (puerto 8000)..."
    if check_backend_healthy; then
        HEALTH_JSON="$(get_backend_health_json)"
        echo "  ✅ Backend activo y saludable."
        echo "  📊 Diagnóstico: $HEALTH_JSON"
        if [ -n "$TAILSCALE_URL" ]; then
            echo "  🔗 URL Pública: $TAILSCALE_URL/"
        fi
    else
        echo "  ❌ El backend no responde en http://127.0.0.1:8000."
    fi
    if [ -x "$DIR/scripts/watchdog.sh" ]; then
        "$DIR/scripts/watchdog.sh" --status || true
    fi
    exit 0
fi

# Bloquear el watchdog durante el proceso de reinicio para evitar condiciones de carrera
RESTART_LOCK="/tmp/vocalis-restart.lock"
echo "$$" > "$RESTART_LOCK"
trap 'rm -f "$RESTART_LOCK" 2>/dev/null || true' EXIT

# ------------------------------------------------------------------------------
# 4. Detener procesos existentes en los puertos 8000 y 8002
# ------------------------------------------------------------------------------
echo "🛑 [3/4] Deteniendo instancias anteriores en los puertos 8000 y 8002..."
PID_8000="$(python3 -c "
import os, glob
pids = set()
try:
    for tcp_file in ('/proc/net/tcp', '/proc/net/tcp6'):
        if os.path.exists(tcp_file):
            with open(tcp_file) as f:
                inodes = [l.split()[9] for l in f if len(l.split()) > 9 and (':1F40' in l.split()[1] or ':1F42' in l.split()[1])]
            if inodes:
                for p in glob.glob('/proc/[0-9]*/fd/*'):
                    try:
                        target = os.readlink(p)
                        for i in inodes:
                            if f'socket:[{i}]' == target:
                                pids.add(p.split('/')[2])
                    except Exception:
                        pass
except Exception:
    pass
if pids:
    print(' '.join(pids))
" 2>/dev/null || true)"
if [ -n "$PID_8000" ]; then
    echo "  Deteniendo PID(s) $PID_8000..."
    kill -15 $PID_8000 2>/dev/null || true
    sleep 0.5
    kill -9 $PID_8000 2>/dev/null || true
fi
pkill -f "[u]vicorn backend.app:app" 2>/dev/null || true
pkill -f "[u]vicorn backend.streaming_voice_server:app" 2>/dev/null || true
sleep 0.5

# Reconstruir frontend si es necesario o si se solicitó
if [ "$REBUILD_FRONTEND" -eq 1 ] || [ ! -f "$DIR/frontend/dist/index.html" ]; then
    echo "  📦 Construyendo frontend (Vite)..."
    (cd "$DIR/frontend" && npm run build)
fi

# ------------------------------------------------------------------------------
# 5. Iniciar worker CUDA-graph Qwen TTS (8002) y FastAPI / Uvicorn backend (8000)
# ------------------------------------------------------------------------------
echo "🚀 [4/4] Iniciando motores de voz rápida y backend Uvicorn (FastAPI)..."
PYTHON_BIN="$DIR/../qwen3-tts-runtime/.venv/bin/python"
if [ ! -x "$PYTHON_BIN" ]; then
    PYTHON_BIN="python3"
fi

# Use .venv cuDNN 9.24+ alongside .local cublas 12 so both CTranslate2 (Faster-Whisper)
# and PyTorch CUDA 13 (Parakeet-TDT / Qwen3-TTS) run cleanly on GPU without symbol conflicts.
VENV_CUDNN_LIB="$DIR/../qwen3-tts-runtime/.venv/lib/python3.12/site-packages/nvidia/cudnn/lib"
export CUDA_RUNTIME_LIBS="/home/jovyan/.local/lib/python3.12/site-packages/nvidia/cublas/lib:${VENV_CUDNN_LIB}"
export LD_LIBRARY_PATH="${CUDA_RUNTIME_LIBS}:${LD_LIBRARY_PATH:-}"
export HF_HOME="${HF_HOME:-/home/jovyan/.cache/huggingface}"

FAST_TTS_PYTHON="$DIR/../faster-qwen3-tts/.venv/bin/python"
if [ -x "$FAST_TTS_PYTHON" ]; then
    echo "  ⚡ Iniciando servidor de voz rápida CUDA-graph (puerto 8002)..."
    setsid env PYTHONUNBUFFERED=1 HF_HOME="$HF_HOME" "$FAST_TTS_PYTHON" -m uvicorn backend.streaming_voice_server:app \
        --host 127.0.0.1 --port 8002 --timeout-keep-alive 30 \
        > /tmp/vocalis-streaming-tts.log 2>&1 < /dev/null &
    disown $! 2>/dev/null || true
fi

setsid env PYTHONUNBUFFERED=1 LD_LIBRARY_PATH="$LD_LIBRARY_PATH" HF_HOME="$HF_HOME" "$PYTHON_BIN" -m uvicorn backend.app:app \
    --host 0.0.0.0 --port 8000 --timeout-keep-alive 30 \
    > /tmp/uvicorn.log 2>&1 < /dev/null &
UVICORN_PID=$!
disown "$UVICORN_PID" 2>/dev/null || true

# Esperar a que el backend responda en /api/health
echo "  Esperando a que el backend esté listo..."
READY=0
for _ in {1..120}; do
    if check_backend_healthy; then
        READY=1
        break
    fi
    sleep 0.5
done

if [ "$READY" -ne 1 ]; then
    echo "❌ Error: El backend no respondió después de 60s. Revisa /tmp/uvicorn.log" >&2
    tail -n 25 /tmp/uvicorn.log >&2
    exit 3
fi

rm -f "$RESTART_LOCK" 2>/dev/null || true

# Iniciar el demonio watchdog de auto-recuperación (salvo que se haya desactivado)
if [ "$LOCAL_ONLY" -eq 0 ] && [ "$NO_WATCHDOG" -eq 0 ] && [ -x "$DIR/scripts/watchdog.sh" ]; then
    "$DIR/scripts/watchdog.sh" --daemon
fi

# ------------------------------------------------------------------------------
# 6. Resumen de estado
# ------------------------------------------------------------------------------
echo ""
echo "=================================================================="
echo "✨ ¡Servidor reiniciado con éxito y conectado a Tailscale!"
echo "=================================================================="
if [ -n "$TAILSCALE_URL" ]; then
    echo "👉 URL Pública Tailscale:  $TAILSCALE_URL/"
    echo "👉 Backend API:            $TAILSCALE_URL/api/health"
fi
echo "👉 URL Local:              http://127.0.0.1:8000/"
echo "=================================================================="
