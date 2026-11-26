#!/usr/bin/env bash
set -e

echo "=================================================================="
echo "  🚀 Iniciando Vocalis AAC en Contenedor Docker"
echo "=================================================================="

# Create persistent storage directories if they do not exist
mkdir -p /app/data/audit_logs /app/data/voices /root/.cache/huggingface

# Verify GPU availability
python3 -c "
import torch
print('==================================================================')
if torch.cuda.is_available():
    print(f'✅ GPU detectada: {torch.cuda.get_device_name(0)}')
    print(f'⚡ Memoria VRAM total: {torch.cuda.get_device_properties(0).total_memory / (1024**3):.2f} GiB')
    print('🚀 Motores locales en GPU listos (Parakeet-TDT STT y Qwen3-TTS).')
else:
    print('ℹ️ No se detectó GPU CUDA. Corriendo en modo CPU / Cloud fallback.')
print('==================================================================')
" 2>/dev/null || true

exec "$@"
