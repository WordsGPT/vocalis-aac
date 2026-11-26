# ==============================================================================
# Vocalis AAC - Production Dockerfile (GPU & CPU Ready)
# ==============================================================================
# Multi-stage build:
#   Stage 1: Build Vite frontend
#   Stage 2: NVIDIA CUDA 12.4 runtime + PyTorch + Parakeet STT + Qwen-TTS
# ==============================================================================

# ------------------------------------------------------------------------------
# Stage 1: Frontend Build
# ------------------------------------------------------------------------------
FROM node:20-slim AS frontend-builder
WORKDIR /app/frontend

COPY frontend/package*.json ./
RUN npm ci

COPY frontend/ ./
ENV VITE_SPEAKER_LABELS=true
RUN npm run build

# ------------------------------------------------------------------------------
# Stage 2: Python / PyTorch GPU Runtime
# ------------------------------------------------------------------------------
FROM nvidia/cuda:12.4.1-runtime-ubuntu22.04 AS runner

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8000 \
    STT_ENGINE=parakeet \
    VOCALIS_AUDIT_LOG_DIR=/app/data/audit_logs \
    VOCALIS_METERING_FILE=/app/data/metering.json \
    VOCALIS_AGENT_STATE_FILE=/app/data/agent_state.json \
    QWEN_VOICE_PROFILE_DIRECTORY=/app/data/voices \
    QWEN_VOICE_PROFILE=/app/data/voices/saved_voice.pt

# Install system dependencies (ffmpeg, sox, libsndfile for audio processing)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    python3-dev \
    curl \
    git \
    ffmpeg \
    sox \
    libsox-fmt-all \
    libsndfile1 \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Install uv for fast, reliable package management
# (pinned tag for reproducible builds; bump deliberately)
COPY --from=ghcr.io/astral-sh/uv:0.5.11 /uv /bin/uv

WORKDIR /app

# Install PyTorch with CUDA 12.4 wheels
RUN uv pip install --system --break-system-packages \
    torch==2.4.0 \
    torchaudio==2.4.0 \
    --index-url https://download.pytorch.org/whl/cu124

# Install Vocalis backend dependencies
COPY backend/requirements.txt /app/backend/requirements.txt
RUN uv pip install --system --break-system-packages -r /app/backend/requirements.txt

# Copy backend source code
COPY backend/ /app/backend/
COPY api/ /app/api/
COPY scripts/ /app/scripts/
# Bundled tutorial videos/subtitles served at /tutorials by backend/app.py
COPY tutorials/ /app/tutorials/

# Copy built frontend into public directory
COPY --from=frontend-builder /app/frontend/dist /app/public
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist

# Copy entrypoint and make executable
COPY docker/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

# Ensure persistent data directory exists
RUN mkdir -p /app/data/audit_logs /app/data/voices /root/.cache/huggingface

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD curl -f http://localhost:8000/api/health || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["python3", "-m", "uvicorn", "backend.app:app", "--host", "0.0.0.0", "--port", "8000"]
