#!/usr/bin/env bash
# ==============================================================================
# Vocalis AAC - Persistent Self-Healing Watchdog for Tailscale & FastAPI
# ==============================================================================
# Continuously monitors and heals:
#   1. tailscaled daemon (userspace networking with persistent state)
#   2. Tailscale control-plane synchronization (fixes 'not-in-map-poll' hangs)
#   3. Tailscale Funnel mapping (:443 -> http://127.0.0.1:8000 for active DNSName)
#   4. FastAPI / Uvicorn backend (http://127.0.0.1:8000/api/health)
#   5. End-to-end public Funnel HTTPS reachability
#   6. Log size bounds & orphaned temporary audio files in /tmp
# ==============================================================================

set -u

SCRIPT_PATH="$(readlink -f "${BASH_SOURCE[0]}")"
SCRIPTS_DIR="$(cd "$(dirname "$SCRIPT_PATH")" >/dev/null 2>&1 && pwd)"
DIR="$(cd "$SCRIPTS_DIR/.." >/dev/null 2>&1 && pwd)"

export PATH="/home/jovyan/samer/clara/.tailscale:$PATH"

PID_FILE="/tmp/vocalis-watchdog.pid"
DISABLED_FILE="/tmp/vocalis-watchdog.disabled"
RESTART_LOCK="/tmp/vocalis-restart.lock"
LOG_FILE="/tmp/vocalis-watchdog.log"
UVICORN_LOG="/tmp/uvicorn.log"
STREAMING_TTS_LOG="/tmp/vocalis-streaming-tts.log"
TAILSCALED_LOG="/tmp/tailscaled.log"
CHECK_INTERVAL="${VOCALIS_WATCHDOG_INTERVAL:-15}"

log() {
    printf '[%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" >> "$LOG_FILE"
}

is_watchdog_pid_alive() {
    local pid="$1"
    if [[ -z "$pid" ]] || ! [[ "$pid" =~ ^[0-9]+$ ]]; then
        return 1
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
        return 1
    fi
    local cmdline
    cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
    [[ "$cmdline" == *"watchdog.sh"* ]]
}

get_running_watchdog_pid() {
    if [[ -f "$PID_FILE" ]]; then
        local pid
        pid="$(cat "$PID_FILE" 2>/dev/null || true)"
        if is_watchdog_pid_alive "$pid"; then
            echo "$pid"
            return 0
        fi
    fi
    return 1
}

is_restart_in_progress() {
    if [[ -f "$RESTART_LOCK" ]]; then
        local lock_pid
        lock_pid="$(cat "$RESTART_LOCK" 2>/dev/null || true)"
        if [[ "$lock_pid" =~ ^[0-9]+$ ]] && kill -0 "$lock_pid" 2>/dev/null; then
            return 0
        fi
        rm -f "$RESTART_LOCK" 2>/dev/null || true
    fi
    return 1
}

rotate_log_if_needed() {
    local file="$1"
    local max_bytes="${2:-10485760}" # 10 MB default
    if [[ -f "$file" ]]; then
        local size
        size="$(stat -c%s "$file" 2>/dev/null || echo 0)"
        if [[ "$size" -gt "$max_bytes" ]]; then
            tail -n 1000 "$file" > "${file}.tmp" 2>/dev/null && mv "${file}.tmp" "$file" 2>/dev/null || true
        fi
    fi
}

cleanup_stale_tmp_audio() {
    # Remove any orphaned /tmp/tmp*.wav or /tmp/tmp*.webm older than 30 minutes
    find /tmp -maxdepth 1 -type f \( -name 'tmp*.wav' -o -name 'tmp*.webm' -o -name 'tmp*.mp4' -o -name 'tmp*.ogg' \) -mmin +30 -delete 2>/dev/null || true
}

start_tailscaled() {
    log "Starting tailscaled in userspace-networking mode..."
    pkill -x "tailscaled" 2>/dev/null || true
    sleep 0.5
    mkdir -p /var/run/tailscale /var/lib/tailscale
    local state_args="--state=/var/lib/tailscale/tailscaled.state"
    if [[ -f "$DIR/../.tailscale/tailscaled.state" ]]; then
        ln -sf "$DIR/../.tailscale/tailscaled.state" /var/lib/tailscale/tailscaled.state 2>/dev/null || true
        state_args="--state=$DIR/../.tailscale/tailscaled.state --statedir=$DIR/../.tailscale"
    fi
    local tailscaled_bin="/usr/sbin/tailscaled"
    if [[ ! -x "$tailscaled_bin" ]]; then
        tailscaled_bin="/home/jovyan/samer/clara/.tailscale/tailscaled"
    fi
    setsid "$tailscaled_bin" --tun=userspace-networking \
        $state_args \
        >> "$TAILSCALED_LOG" 2>&1 < /dev/null &
    disown $! 2>/dev/null || true

    for _ in {1..30}; do
        if python3 -c 'import json, subprocess, sys; d=json.loads(subprocess.check_output(["tailscale","status","--json"],stderr=subprocess.DEVNULL,timeout=3,text=True)); sys.exit(0 if d.get("BackendState")=="Running" else 1)' 2>/dev/null; then
            log "tailscaled is up and Running."
            return 0
        fi
        sleep 0.5
    done
    log "ERROR: tailscaled failed to respond within 10s."
    return 1
}

keep_tailnet_peers_warm() {
    # Punch outbound UDP NAT pinholes from Kubernetes pod to all user tailnet peers
    # so incoming connections from laptop/phone never hang on expired NAT state.
    python3 -c '
import json, subprocess
try:
    raw = subprocess.check_output(["tailscale", "status", "--json"], stderr=subprocess.DEVNULL, timeout=4, text=True)
    data = json.loads(raw or "{}")
    self_dns = (data.get("Self") or {}).get("DNSName", "")
    for peer in (data.get("Peer") or {}).values():
        host = (peer.get("HostName") or "").lower()
        if "funnel-ingress" in host:
            continue
        ips = peer.get("TailscaleIPs") or []
        if ips and (peer.get("Online") or peer.get("Active")):
            subprocess.Popen(
                ["tailscale", "ping", "--c", "1", "--timeout", "2s", ips[0]],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
except Exception:
    pass
' 2>/dev/null || true
}

check_tailscale_state() {
    # Outputs: OK|<dnsname>, MAP_POLL_ERR|<dnsname>, OFFLINE|<dnsname>, or DOWN|
    python3 -c '
import json, subprocess, sys
try:
    raw = subprocess.check_output(["tailscale", "status", "--json"], stderr=subprocess.DEVNULL, timeout=5, text=True)
    data = json.loads(raw)
except Exception:
    print("DOWN|")
    sys.exit(0)

backend_state = data.get("BackendState", "")
if backend_state != "Running":
    print("DOWN|")
    sys.exit(0)

self_node = data.get("Self", {})
dnsname = (self_node.get("DNSName") or "").rstrip(".")
online = bool(self_node.get("Online", False))
health_warnings = data.get("Health") or []
map_poll_err = any("not-in-map-poll" in str(w) or "coordination server" in str(w) for w in health_warnings)

if map_poll_err:
    print(f"MAP_POLL_ERR|{dnsname}")
elif not online:
    print(f"OFFLINE|{dnsname}")
else:
    print(f"OK|{dnsname}")
' 2>/dev/null
}

check_funnel_8000_configured() {
    local dnsname="$1"
    python3 - "$dnsname" << 'PYEOF' 2>/dev/null
import json, subprocess, sys
dnsname = sys.argv[1] if len(sys.argv) > 1 else ""
if not dnsname:
    sys.exit(1)
try:
    raw = subprocess.check_output(["tailscale", "funnel", "status", "--json"], stderr=subprocess.DEVNULL, timeout=5, text=True)
    data = json.loads(raw or "{}")
except Exception:
    sys.exit(1)

host_443 = f"{dnsname}:443"
host_80 = f"{dnsname}:80"
host_8443 = f"{dnsname}:8443"
host_8444 = f"{dnsname}:8444"
host_8445 = f"{dnsname}:8445"
host_10000 = f"{dnsname}:10000"
web_cfg = data.get("Web") or {}
allow_cfg = data.get("AllowFunnel") or {}

# Check if any stale hostname entries exist in Web or AllowFunnel
stale_keys = [k for k in list(web_cfg.keys()) + list(allow_cfg.keys()) if not k.startswith(f"{dnsname}:")]
if stale_keys:
    sys.exit(1)

handlers_443 = (web_cfg.get(host_443) or {}).get("Handlers") or {}
handlers_80 = (web_cfg.get(host_80) or {}).get("Handlers") or {}
handlers_8443 = (web_cfg.get(host_8443) or {}).get("Handlers") or {}
handlers_8444 = (web_cfg.get(host_8444) or {}).get("Handlers") or {}
handlers_8445 = (web_cfg.get(host_8445) or {}).get("Handlers") or {}
handlers_10000 = (web_cfg.get(host_10000) or {}).get("Handlers") or {}

root_proxy_443 = (handlers_443.get("/") or {}).get("Proxy", "")
svenska_proxy_443 = (handlers_443.get("/svenska/") or {}).get("Proxy", "")
french_proxy_443 = (handlers_443.get("/french/") or {}).get("Proxy", "")
wake_path_443 = (handlers_443.get("/wake/") or {}).get("Path", "")
has_palestine_443 = bool(handlers_443.get("/palestine/"))
root_proxy_80 = (handlers_80.get("/") or {}).get("Proxy", "")
root_proxy_8443 = (handlers_8443.get("/") or {}).get("Proxy", "")
root_proxy_8444 = (handlers_8444.get("/") or {}).get("Proxy", "")
root_proxy_8445 = (handlers_8445.get("/") or {}).get("Proxy", "")
root_proxy_10000 = (handlers_10000.get("/") or {}).get("Proxy", "")

allow_funnel = (
    bool(allow_cfg.get(host_443, False))
    and bool(allow_cfg.get(host_8443, False))
    and bool(allow_cfg.get(host_10000, False))
)
tcp = data.get("TCP") or {}
tcp_https = (
    bool((tcp.get("443") or {}).get("HTTPS", False))
    and bool((tcp.get("8443") or {}).get("HTTPS", False))
    and bool((tcp.get("8444") or {}).get("HTTPS", False))
    and bool((tcp.get("8445") or {}).get("HTTPS", False))
    and bool((tcp.get("10000") or {}).get("HTTPS", False))
)
tcp_http = bool((tcp.get("80") or {}).get("HTTP", False))

if (
    root_proxy_443 == "http://127.0.0.1:8000"
    and svenska_proxy_443 == "http://127.0.0.1:8091"
    and french_proxy_443 == "http://127.0.0.1:8095"
    and wake_path_443 == "/home/jovyan/samer/LLMWRITING/site"
    and has_palestine_443
    and root_proxy_80 == "http://127.0.0.1:8000"
    and root_proxy_8443 == "http://127.0.0.1:8010"
    and root_proxy_8444 == "http://127.0.0.1:8091"
    and root_proxy_8445 == "http://127.0.0.1:8095"
    and root_proxy_10000 == "http://127.0.0.1:8090"
    and allow_funnel
    and tcp_https
    and tcp_http
):
    sys.exit(0)
sys.exit(1)
PYEOF
}

sync_funnel_config() {
    local dnsname="$1"
    if [[ -z "$dnsname" ]]; then
        return 1
    fi
    python3 - "$dnsname" << 'PYEOF' 2>/dev/null || true
import json, socket, subprocess, sys
dns = sys.argv[1]

existing = {}
try:
    raw = subprocess.check_output(["tailscale", "serve", "status", "--json"], stderr=subprocess.DEVNULL, timeout=5, text=True)
    existing = json.loads(raw or "{}")
except Exception:
    existing = {}

tcp = dict(existing.get("TCP") or {})
tcp.update({
    "80": {"HTTP": True},
    "443": {"HTTPS": True},
    "8443": {"HTTPS": True},
    "8444": {"HTTPS": True},
    "8445": {"HTTPS": True},
    "10000": {"HTTPS": True},
})

web = {k: v for k, v in (existing.get("Web") or {}).items() if k.startswith(f"{dns}:")}
existing_443_handlers = dict(((web.get(f"{dns}:443") or {}).get("Handlers")) or {})
existing_443_handlers["/"] = {"Proxy": "http://127.0.0.1:8000"}
existing_443_handlers["/wake/"] = {"Path": "/home/jovyan/samer/LLMWRITING/site"}
existing_443_handlers["/svenska/"] = {"Proxy": "http://127.0.0.1:8091"}
existing_443_handlers["/french/"] = {"Proxy": "http://127.0.0.1:8095"}
if "/palestine/" not in existing_443_handlers:
    existing_443_handlers["/palestine/"] = {"Path": "/home/jovyan/samer/palestine_series/site"}

web[f"{dns}:80"] = {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8000"}}}
web[f"{dns}:443"] = {"Handlers": existing_443_handlers}
web[f"{dns}:8443"] = {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8010"}}}
web[f"{dns}:8444"] = {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8091"}}}
web[f"{dns}:8445"] = {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8095"}}}
web[f"{dns}:10000"] = {"Handlers": {"/": {"Proxy": "http://127.0.0.1:8090"}}}

allow = {k: v for k, v in (existing.get("AllowFunnel") or {}).items() if k.startswith(f"{dns}:")}
allow.update({
    f"{dns}:443": True,
    f"{dns}:8443": True,
    f"{dns}:10000": True,
})

cfg = {
    "TCP": tcp,
    "Web": web,
    "AllowFunnel": allow,
}
body = json.dumps(cfg).encode("utf-8")
sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
sock.settimeout(5)
sock.connect("/var/run/tailscale/tailscaled.sock")
req = (
    "POST /localapi/v0/serve-config HTTP/1.1\r\n"
    "Host: local-tailscaled.sock\r\n"
    "Sec-Tailscale: localapi\r\n"
    "Content-Type: application/json\r\n"
    f"Content-Length: {len(body)}\r\n"
    "Connection: close\r\n\r\n"
).encode("utf-8") + body
sock.sendall(req)
resp = sock.recv(4096)
sock.close()
if b" 200 " not in resp[:32]:
    sys.exit(1)
PYEOF
}

ensure_funnel_8000() {
    local dnsname="$1"
    if [[ -z "$dnsname" ]]; then
        return 1
    fi
    if ! check_funnel_8000_configured "$dnsname"; then
        log "Tailscale Funnel/Serve for ${dnsname} is missing routes or has stale host entries; syncing..."
        sync_funnel_config "$dnsname"
        sleep 1
        if check_funnel_8000_configured "$dnsname"; then
            log "Tailscale Funnel/Serve synced for ${dnsname} (:80/:443 -> 8000 + /svenska/ + /wake/ + /palestine/; :8443 -> 8010; :8444 -> 8091; :10000 -> 8090)."
            return 0
        else
            log "WARNING: Could not verify Funnel config for ${dnsname}:443."
            return 1
        fi
    fi
    return 0
}

is_uvicorn_process_running() {
    pgrep -f "[u]vicorn backend.app:app" >/dev/null 2>&1
}

is_streaming_tts_running() {
    pgrep -f "[u]vicorn backend.streaming_voice_server:app" >/dev/null 2>&1
}

check_streaming_tts_health() {
    python3 -c "
import urllib.request, sys
try:
    with urllib.request.urlopen('http://127.0.0.1:8002/health', timeout=3) as r:
        sys.exit(0 if r.status == 200 else 1)
except Exception:
    sys.exit(1)
" >/dev/null 2>&1
}

restart_streaming_tts_worker() {
    if is_restart_in_progress; then
        return 0
    fi
    local fast_tts_python="$DIR/../faster-qwen3-tts/.venv/bin/python"
    if [[ ! -x "$fast_tts_python" ]]; then
        return 0
    fi
    log "Restarting CUDA-graph streaming Qwen TTS worker on port 8002..."
    pkill -f "[u]vicorn backend.streaming_voice_server:app" 2>/dev/null || true
    sleep 0.4
    cd "$DIR"
    local hf_home="${HF_HOME:-/home/jovyan/.cache/huggingface}"
    setsid env PYTHONUNBUFFERED=1 HF_HOME="$hf_home" "$fast_tts_python" -m uvicorn backend.streaming_voice_server:app \
        --host 127.0.0.1 --port 8002 --timeout-keep-alive 30 \
        >> "$STREAMING_TTS_LOG" 2>&1 < /dev/null &
    local tts_pid=$!
    disown "$tts_pid" 2>/dev/null || true
    log "Started streaming Qwen TTS worker (PID $tts_pid)."
}

check_local_backend_health() {
    python3 -c "
import urllib.request, sys
try:
    with urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4) as r:
        sys.exit(0 if r.status == 200 else 1)
except Exception:
    sys.exit(1)
" >/dev/null 2>&1
}

check_public_url_health() {
    local dnsname="$1"
    if [[ -z "$dnsname" ]]; then
        return 0
    fi
    python3 - "$dnsname" << 'PYEOF' >/dev/null 2>&1
import sys, urllib.request
dns = sys.argv[1]
try:
    with urllib.request.urlopen(f"https://{dns}/api/health", timeout=8) as r:
        sys.exit(0 if r.status == 200 else 1)
except Exception:
    sys.exit(1)
PYEOF
}

restart_uvicorn_backend() {
    if is_restart_in_progress; then
        return 0
    fi
    log "Restarting Uvicorn backend on port 8000..."
    local pid_8000
    pid_8000="$(python3 -c "
import os, glob
pids = set()
try:
    for tcp_file in ('/proc/net/tcp', '/proc/net/tcp6'):
        if os.path.exists(tcp_file):
            with open(tcp_file) as f:
                inodes = [l.split()[9] for l in f if len(l.split()) > 9 and ':1F40' in l.split()[1]]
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

    if [[ -n "$pid_8000" ]]; then
        kill -15 $pid_8000 2>/dev/null || true
        sleep 0.5
        kill -9 $pid_8000 2>/dev/null || true
    fi
    pkill -f "[u]vicorn backend.app:app" 2>/dev/null || true
    sleep 0.5

    local python_bin="$DIR/../qwen3-tts-runtime/.venv/bin/python"
    if [[ ! -x "$python_bin" ]]; then
        python_bin="python3"
    fi

    cd "$DIR"
    local venv_cudnn_lib="$DIR/../qwen3-tts-runtime/.venv/lib/python3.12/site-packages/nvidia/cudnn/lib"
    local cuda_runtime_libs="/home/jovyan/.local/lib/python3.12/site-packages/nvidia/cublas/lib:${venv_cudnn_lib}"
    local ld_path="${cuda_runtime_libs}:${LD_LIBRARY_PATH:-}"
    local hf_home="${HF_HOME:-/home/jovyan/.cache/huggingface}"
    setsid env PYTHONUNBUFFERED=1 LD_LIBRARY_PATH="$ld_path" HF_HOME="$hf_home" "$python_bin" -m uvicorn backend.app:app \
        --host 0.0.0.0 --port 8000 --timeout-keep-alive 30 \
        >> "$UVICORN_LOG" 2>&1 < /dev/null &
    local uvicorn_pid=$!
    disown "$uvicorn_pid" 2>/dev/null || true

    for _ in {1..60}; do
        if check_local_backend_health; then
            log "Uvicorn backend is healthy (PID $uvicorn_pid)."
            return 0
        fi
        sleep 0.5
    done
    log "ERROR: Uvicorn backend did not become healthy within 30s."
    return 1
}

# Counters for consecutive failures
tailscale_down_streak=0
tailscale_map_poll_streak=0
backend_fail_streak=0
streaming_tts_fail_streak=0
svenska_fail_streak=0
public_fail_streak=0
cycle_count=0

run_single_check() {
    if is_restart_in_progress; then
        return 0
    fi

    cycle_count=$((cycle_count + 1))

    # Periodic housekeeping every 20 cycles (~5 minutes)
    if (( cycle_count % 20 == 1 )); then
        rotate_log_if_needed "$LOG_FILE"
        rotate_log_if_needed "$UVICORN_LOG"
        rotate_log_if_needed "$STREAMING_TTS_LOG"
        rotate_log_if_needed "$TAILSCALED_LOG"
        cleanup_stale_tmp_audio
    fi

    # 1. Check tailscaled & control-plane state
    local ts_info ts_state dnsname
    ts_info="$(check_tailscale_state)"
    ts_state="${ts_info%%|*}"
    dnsname="${ts_info#*|}"

    if [[ "$ts_state" == "DOWN" ]]; then
        tailscale_down_streak=$((tailscale_down_streak + 1))
        log "WARNING: tailscaled state is DOWN (streak=$tailscale_down_streak)."
        if (( tailscale_down_streak >= 1 )); then
            start_tailscaled
            ts_info="$(check_tailscale_state)"
            ts_state="${ts_info%%|*}"
            dnsname="${ts_info#*|}"
            tailscale_down_streak=0
        fi
    else
        tailscale_down_streak=0
    fi

    if [[ "$ts_state" == "MAP_POLL_ERR" || "$ts_state" == "OFFLINE" ]]; then
        tailscale_map_poll_streak=$((tailscale_map_poll_streak + 1))
        log "WARNING: Tailscale control-plane issue: $ts_state (streak=$tailscale_map_poll_streak, dns=$dnsname)."
        if (( tailscale_map_poll_streak == 2 )); then
            log "Poking Tailscale control plane via netcheck & tailscale up..."
            tailscale netcheck >/dev/null 2>&1 || true
            tailscale up --accept-routes=false >/dev/null 2>&1 || true
        elif (( tailscale_map_poll_streak >= 4 )); then
            log "Control plane still stuck after $tailscale_map_poll_streak checks; restarting tailscaled to force fresh port-443 dial..."
            start_tailscaled
            tailscale_map_poll_streak=0
            ts_info="$(check_tailscale_state)"
            ts_state="${ts_info%%|*}"
            dnsname="${ts_info#*|}"
        fi
    else
        tailscale_map_poll_streak=0
    fi

    # 2. Verify Funnel config for port 8000 & keep peer UDP NAT pinholes warm
    if [[ -n "$dnsname" && "$ts_state" != "DOWN" ]]; then
        ensure_funnel_8000 "$dnsname"
        keep_tailnet_peers_warm
    fi

    # 3. Verify local backend on 127.0.0.1:8000
    if ! is_uvicorn_process_running; then
        log "WARNING: Uvicorn process is not running! Restarting immediately..."
        restart_uvicorn_backend
        backend_fail_streak=0
    elif ! check_local_backend_health; then
        backend_fail_streak=$((backend_fail_streak + 1))
        log "WARNING: Local backend /api/health failed (streak=$backend_fail_streak/3)."
        if (( backend_fail_streak >= 3 )); then
            restart_uvicorn_backend
            backend_fail_streak=0
        fi
    else
        backend_fail_streak=0
    fi

    # 3a-tts. Verify local CUDA-graph Qwen TTS worker on 127.0.0.1:8002
    if [[ -x "$DIR/../faster-qwen3-tts/.venv/bin/python" ]]; then
        if ! is_streaming_tts_running; then
            log "WARNING: Streaming Qwen TTS worker (port 8002) is not running! Starting..."
            restart_streaming_tts_worker
            streaming_tts_fail_streak=0
        elif ! check_streaming_tts_health; then
            streaming_tts_fail_streak=$((streaming_tts_fail_streak + 1))
            log "WARNING: Streaming Qwen TTS /health failed (streak=$streaming_tts_fail_streak/3)."
            if (( streaming_tts_fail_streak >= 3 )); then
                restart_streaming_tts_worker
                streaming_tts_fail_streak=0
            fi
        else
            streaming_tts_fail_streak=0
        fi
    fi

    # 3b. Verify local Inspirator GPU backend on 127.0.0.1:8010 (unless intentionally stopped)
    if [[ ! -f /tmp/inspirator-watchdog.disabled ]] && [[ -x /home/jovyan/samer/inspirator-gpu/scripts/start.sh ]]; then
        if ! pgrep -f "/home/jovyan/samer/inspirator-gpu/scripts/run_server.py" >/dev/null 2>&1; then
            log "WARNING: Inspirator GPU server (port 8010) is not running! Starting..."
            bash /home/jovyan/samer/inspirator-gpu/scripts/start.sh >> "$LOG_FILE" 2>&1 || true
        fi
    fi

    # 3c. Verify local Svenska WebGL2 + KB-Whisper STT server on 127.0.0.1:8091 (after 2 consecutive checks so intentional restarts don't race)
    if [[ ! -f /tmp/svenska-watchdog.disabled ]] && [[ -f /home/jovyan/samer/roleplay/serve_svenska.py ]]; then
        if ! pgrep -f "/home/jovyan/samer/roleplay/serve_svenska.py" >/dev/null 2>&1; then
            svenska_fail_streak=$((svenska_fail_streak + 1))
            log "WARNING: Svenska server (port 8091) is not running (streak=$svenska_fail_streak/2)."
            if (( svenska_fail_streak >= 2 )); then
                log "Restarting Svenska server on port 8091..."
                setsid python3 /home/jovyan/samer/roleplay/serve_svenska.py 8091 /home/jovyan/samer/roleplay/build/web >> /tmp/svenska.log 2>&1 < /dev/null &
                disown $! 2>/dev/null || true
                svenska_fail_streak=0
            fi
        else
            svenska_fail_streak=0
        fi
    fi

    # 3d. Verify local French Video-Call server on 127.0.0.1:8095
    if [[ ! -f /tmp/french-watchdog.disabled ]] && [[ -x /home/jovyan/samer/french_videocall/run_french_call.sh ]]; then
        if ! pgrep -f "uvicorn backend.server:app.*8095" >/dev/null 2>&1; then
            log "WARNING: French video-call server (port 8095) is not running! Starting..."
            setsid /home/jovyan/samer/french_videocall/run_french_call.sh 8095 >> /tmp/french_videocall.log 2>&1 < /dev/null &
            disown $! 2>/dev/null || true
        fi
    fi

    # 4. Every 4th cycle (~60s), verify public HTTPS Funnel reachability end-to-end
    if (( cycle_count % 4 == 0 )) && [[ "$ts_state" == "OK" && -n "$dnsname" && "$backend_fail_streak" -eq 0 ]]; then
        if ! check_public_url_health "$dnsname"; then
            public_fail_streak=$((public_fail_streak + 1))
            log "WARNING: Public Funnel URL https://${dnsname}/api/health unreachable while local backend is healthy (streak=$public_fail_streak/3)."
            if (( public_fail_streak == 2 )); then
                log "Re-applying Tailscale Funnel multi-port configuration..."
                sync_funnel_config "$dnsname"
            elif (( public_fail_streak >= 3 )); then
                log "Public Funnel still unreachable after 3 checks; restarting tailscaled to refresh ingress connections..."
                start_tailscaled
                ensure_funnel_8000 "$dnsname"
                public_fail_streak=0
            fi
        else
            public_fail_streak=0
        fi
    fi
}

case "${1:---run}" in
    --daemon|-d)
        rm -f "$DISABLED_FILE" 2>/dev/null || true
        if existing_pid="$(get_running_watchdog_pid)"; then
            echo "  ✅ Watchdog ya está activo (PID $existing_pid)."
            exit 0
        fi
        setsid "$SCRIPT_PATH" --run >> "$LOG_FILE" 2>&1 < /dev/null &
        new_pid=$!
        disown "$new_pid" 2>/dev/null || true
        echo "$new_pid" > "$PID_FILE"
        sleep 0.3
        echo "  🛡️  Watchdog iniciado en segundo plano (PID $new_pid)."
        exit 0
        ;;
    --stop|-s)
        touch "$DISABLED_FILE" 2>/dev/null || true
        if existing_pid="$(get_running_watchdog_pid)"; then
            kill -15 "$existing_pid" 2>/dev/null || true
            sleep 0.3
            kill -9 "$existing_pid" 2>/dev/null || true
            rm -f "$PID_FILE" 2>/dev/null || true
            log "Watchdog stopped via --stop."
            echo "  🛑 Watchdog detenido (PID $existing_pid)."
        else
            rm -f "$PID_FILE" 2>/dev/null || true
            echo "  ℹ️  El watchdog no estaba en ejecución."
        fi
        exit 0
        ;;
    --status)
        if existing_pid="$(get_running_watchdog_pid)"; then
            echo "  ✅ Watchdog activo (PID $existing_pid) | Log: $LOG_FILE"
            exit 0
        else
            echo "  ❌ Watchdog inactivo."
            exit 1
        fi
        ;;
    --once)
        run_single_check
        exit 0
        ;;
    --run)
        if existing_pid="$(get_running_watchdog_pid)"; then
            if [[ "$existing_pid" != "$$" ]]; then
                exit 0
            fi
        fi
        echo "$$" > "$PID_FILE"
        trap 'rm -f "$PID_FILE" 2>/dev/null || true' EXIT
        log "Vocalis watchdog daemon started (PID $$, interval ${CHECK_INTERVAL}s)."
        while true; do
            run_single_check
            sleep "$CHECK_INTERVAL"
        done
        ;;
    *)
        echo "Uso: $0 [--daemon | --stop | --status | --once | --run]"
        exit 1
        ;;
esac
