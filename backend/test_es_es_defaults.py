"""Unit tests verifying Castilian Spanish (es-ES, Español de España) defaults across Vocalis."""

from backend import test_support  # noqa: F401  (must be first: isolates paths, blocks network)
import base64
import io
import unittest
import wave
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

import api.index as vercel_api
import backend.app as backend_app
import backend.conversation as conv_module
import backend.engine as engine_module
import backend.gemini_service as gs
from backend.qwen_voice import normalize_qwen_language


def _make_riff_wav() -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(24000)
        wf.writeframes(b"\x05\x06" * 300)
    return buf.getvalue()


class CastilianSpanishDefaultsTests(unittest.TestCase):
    def test_locale_normalizer_defaults_to_es_es_and_preserves_explicit_overrides(self):
        for val in (None, "", "es", "es-es", "es_ES", "Spanish", "español", "espanol"):
            self.assertEqual(gs.normalize_tts_locale(val), "es-ES")

        self.assertEqual(gs.normalize_tts_locale("es-MX"), "es-MX")
        self.assertEqual(gs.normalize_tts_locale("es-US"), "es-US")
        self.assertEqual(gs.normalize_tts_locale("en-US"), "en-US")
        self.assertEqual(gs.normalize_tts_locale(None, voice="es-MX-DaliaNeural"), "es-MX")
        self.assertEqual(gs.normalize_tts_locale(None, voice="en-US-GuyNeural"), "en-US")
        self.assertEqual(gs.normalize_tts_locale(None, voice="es-ES-AlvaroNeural"), "es-ES")
        self.assertEqual(gs.normalize_tts_locale(None, voice="Puck"), "es-ES")

        # Qwen3-TTS normalizer maps es-ES / es to "Spanish" cleanly
        for qval in (None, "", "es", "es-ES", "es_ES", "Spanish", "español"):
            self.assertEqual(normalize_qwen_language(qval), "Spanish")
        self.assertEqual(normalize_qwen_language("en-US"), "English")
        self.assertEqual(normalize_qwen_language("fr-FR"), "French")

    def test_gemini_tts_payload_enforces_es_es_language_code_and_castilian_directors_notes(self):
        sentence = "Bienvenido a Vocalis: comunicación sencilla, eficaz y personalizada."
        payload = gs.build_gemini_tts_payload(sentence, voice="Aoede")

        speech_cfg = payload["generationConfig"]["speechConfig"]
        self.assertEqual(speech_cfg["languageCode"], "es-ES")
        self.assertEqual(speech_cfg["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"], "Aoede")

        prompt_text = payload["contents"][0]["parts"][0]["text"]
        self.assertIn("### DIRECTOR'S NOTES", prompt_text)
        self.assertIn("es-ES", prompt_text)
        self.assertIn("distinción", prompt_text)
        self.assertTrue(prompt_text.endswith(f"#### TRANSCRIPT\n{sentence}"))

        # Replicated personal voice ID uses voice field with es-ES locale
        personal_payload = gs.build_gemini_tts_payload(sentence, voice="voice_abc123")
        self.assertEqual(personal_payload["generationConfig"]["speechConfig"]["languageCode"], "es-ES")
        self.assertEqual(personal_payload["generationConfig"]["speechConfig"]["voiceConfig"], {"voice": "voice_abc123"})

        # Explicit non-es-ES override omits Spain director wrapper while setting languageCode
        mx_payload = gs.build_gemini_tts_payload("Hola, ¿qué tal?", voice="Aoede", language_code="es-MX")
        self.assertEqual(mx_payload["generationConfig"]["speechConfig"]["languageCode"], "es-MX")
        self.assertEqual(mx_payload["contents"][0]["parts"][0]["text"], "Hola, ¿qué tal?")

    def test_vercel_api_tts_calls_generate_content_with_es_es_castilian_payload(self):
        client = TestClient(vercel_api.app)
        riff_bytes = _make_riff_wav()

        with patch("api.index.google_post", new_callable=AsyncMock) as mock_google:
            mock_google.return_value = {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {
                                    "inlineData": {
                                        "mimeType": "audio/wav",
                                        "data": base64.b64encode(riff_bytes).decode("ascii"),
                                    }
                                }
                            ]
                        }
                    }
                ],
                "usageMetadata": {"promptTokenCount": 42, "candidatesTokenCount": 120},
            }
            res = client.post("/api/tts", json={"text": "Quiero zumo, por favor.", "voice": "Puck"})
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.content, riff_bytes)

            called_path, called_payload = mock_google.call_args.args[:2]
            self.assertEqual(called_path, f"models/{vercel_api.VOICE_MODEL}:generateContent")
            self.assertEqual(called_payload["generationConfig"]["speechConfig"]["languageCode"], "es-ES")
            self.assertIn("#### TRANSCRIPT\nQuiero zumo, por favor.", called_payload["contents"][0]["parts"][0]["text"])

    def test_backend_app_tts_and_transcribe_default_to_es_es(self):
        self.assertEqual(backend_app.TTSRequest(text="Hola").language, "es-ES")
        self.assertEqual(vercel_api.TTS(text="Hola").language, "es-ES")

        # Curated voices list places Castilian Spain (es-ES) voices first ahead of es-MX / es-US
        es_voices = [v for v in backend_app.CURATED_VOICES if v["lang"].startswith("es")]
        self.assertTrue(all(v["lang"] == "es-ES" for v in es_voices[:3]))

        client = TestClient(backend_app.app)
        riff_bytes = _make_riff_wav()
        with patch("backend.app.gemini_synthesize_speech", new_callable=AsyncMock, return_value=riff_bytes) as mock_synth:
            res = client.post("/api/tts", json={"text": "Hola desde Madrid.", "voice": "Aoede"})
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.content, riff_bytes)
            mock_synth.assert_awaited_once_with(text="Hola desde Madrid.", voice="Aoede", language_code="es-ES")

        # Default /api/transcribe (omitted or bare "es" language) passes "es-ES" to Gemini transcribe_and_diarize
        hosted_client = TestClient(vercel_api.app)
        with patch("api.index.resolve_gemini_api_key", return_value="fake-key"), \
             patch("api.index.transcribe_and_diarize", new_callable=AsyncMock) as mock_stt:
            mock_stt.return_value = {"text": "Vale, genial.", "engine": "gemini-flash", "diarization": "available", "turns": []}
            stt_res = hosted_client.post(
                "/api/transcribe",
                files={"file": ("clip.webm", b"\x1a\x45\xdf\xa3audio", "audio/webm")},
            )
            self.assertEqual(stt_res.status_code, 200)
            self.assertEqual(mock_stt.call_args.kwargs["language"], "es-ES")

    def test_llm_prompts_specify_peninsular_spain_spanish_es_es(self):
        for tone_desc in gs.TONE_INSTRUCTIONS_ES.values():
            self.assertIn("es-ES", tone_desc)

        gs_src = Path(gs.__file__).read_text(encoding="utf-8")
        eng_src = Path(engine_module.__file__).read_text(encoding="utf-8")
        conv_src = Path(conv_module.__file__).read_text(encoding="utf-8")

        self.assertIn("español de España (es-ES, castellano peninsular", gs_src)
        self.assertIn("ESPAÑOL DE ESPAÑA (es-ES, castellano peninsular", eng_src)
        self.assertIn("español de España (es-ES, castellano peninsular", conv_src)


if __name__ == "__main__":
    unittest.main()
