# Despliegue de Vocalis AAC con Docker (Servidor GPU / CPU)

Esta guía explica cómo ejecutar **Vocalis AAC** en cualquier otro servidor utilizando Docker y Docker Compose con aceleración GPU NVIDIA.

---

## 🔐 Reglas de Autenticación y Acceso

* **Sin `AUTH_PASSWORD` (uso local)**: todas las funciones quedan abiertas sin contraseña
  (Qwen3-TTS y clonación de voz, Parakeet/Faster-Whisper, diarización WeSpeaker, sugerencias, Gemini).

* **Con `AUTH_PASSWORD`**: se requiere iniciar sesión para **todas** las rutas que pueden gastar
  dinero de API o tiempo de GPU: sugerencias (`/api/suggest`), guiones (`/api/plan/*`), síntesis
  de voz (`/api/tts`, `/api/tts/stream`, incluidas las voces Gemini), transcripción
  (`/api/transcribe`, `/api/transcribe-live`), clonación de voz (`/api/voice/clone`), métricas de
  gasto (`/api/metering`) y registros de auditoría.
  * Define también `AUTH_SECRET` con un valor aleatorio largo (`openssl rand -hex 32`). Si se deja
    vacío se genera uno aleatorio en cada arranque y las sesiones se pierden al reiniciar.
  * `VOCALIS_COOKIE_SECURE` (vacío = según el esquema de la petición / `X-Forwarded-Proto`).

* **CORS**: el frontend se sirve desde el mismo servidor y no necesita CORS. Para otros orígenes
  (p. ej. el servidor de desarrollo de Vite) usa `VOCALIS_CORS_ORIGINS` (lista separada por comas).

* **Perfiles de voz clonada**: se guardan en el volumen persistente `/app/data/voices`
  (`QWEN_VOICE_PROFILE_DIRECTORY`). Cada dispositivo usa solo su propio perfil; el perfil
  heredado `saved_voice.pt` solo se usa para los ids listados en `QWEN_LEGACY_PROFILE_CLIENT_IDS`.

---

## 📋 Requisitos Previos en el Servidor de Destino

1. **Docker Engine** (v24.0+ recomendado) y **Docker Compose** (v2+).
2. Para aceleración GPU:
   * Controladores NVIDIA instalados (`nvidia-smi` funcionando).
   * **NVIDIA Container Toolkit** instalado y configurado en Docker:
     ```bash
     # Ubuntu / Debian
     sudo apt-get update && sudo apt-get install -y nvidia-container-toolkit
     sudo nvidia-ctk runtime configure --runtime=docker
     sudo systemctl restart docker
     ```

---

## 🚀 Despliegue en 3 Pasos

### 1. Clonar el repositorio y preparar la configuración
```bash
git clone git@github.com:WordsGPT/vocalis-aac.git
cd vocalis-aac

# Copiar plantilla de entorno
cp .env.docker.example .env
```

Edita `.env` con tus preferencias:
```bash
nano .env
```
*(Define `GEMINI_API_KEY` para activar los servicios en la nube de Google Gemini y `AUTH_PASSWORD` si quieres restringir el gasto de API).*

### 2. Iniciar el contenedor con GPU
```bash
docker compose up -d --build
```

> **Servidores sin GPU (Modo CPU)**:
> Si el servidor no tiene tarjeta gráfica NVIDIA, ejecuta:
> ```bash
> docker compose -f docker-compose.cpu.yml up -d --build
> ```

### 3. Verificar el estado
```bash
# Ver los registros del contenedor
docker compose logs -f

# Comprobar el endpoint de salud
curl http://localhost:8000/api/health
```

Respuesta esperada:
```json
{
  "status": "healthy",
  "cuda": true,
  "tts": "qwen-clone ready",
  "whisper_ready": true
}
```

La aplicación web estará disponible inmediatamente en `http://<IP-DEL-SERVIDOR>:8000/`.

---

## 🛠️ Comandos de Mantenimiento

* **Detener el servicio**:
  ```bash
  docker compose down
  ```
* **Reiniciar**:
  ```bash
  docker compose restart
  ```
* **Actualizar y reconstruir tras cambios**:
  ```bash
  git pull
  docker compose up -d --build
  ```
* **Persistencia de datos**:
  * Los perfiles de voz, grabaciones de consentimiento, registros de auditoría y métricas de gasto de API se guardan automáticamente en la carpeta local `./data/`.
  * La caché de modelos descargados (HuggingFace) se mantiene en el volumen `vocalis-hf-cache` para evitar re-descargas tras reconstruir el contenedor.
