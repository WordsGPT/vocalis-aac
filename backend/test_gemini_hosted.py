"""Unit tests for Gemini STT, Diarization, Suggestions, and Metering in Vocalis Vercel API."""
import unittest
from unittest.mock import AsyncMock, patch


from backend.test_hosted_conversation import HermeticTestCase  # sets up hermetic metering first
from api.index import app  # noqa: F401
from backend.metering import metering


class GeminiHostedAPITests(HermeticTestCase):
    def setUp(self):
        super().setUp()  # metering now persists to a temp file, never the live /tmp file
        metering.reset_metrics()

    def test_health_reports_gemini_and_metering(self):
        with patch("api.index.resolve_gemini_api_key", return_value="test-key-123"):
            res = self.client.get("/api/health")
            self.assertEqual(res.status_code, 200)
            data = res.json()
            self.assertTrue(data.get("gemini_ready"))
            self.assertEqual(data.get("stt_engine"), "gemini-flash")
            self.assertEqual(data.get("diarization_engine"), "gemini-flash")
            self.assertIn("metering", data)
            self.assertIn("spend_usd", data["metering"])

    def test_metering_endpoint_lifecycle(self):
        # 1. Initially 0
        res = self.client.get("/api/metering")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["total_spend_usd"], 0.0)
        self.assertEqual(data["total_calls"], 0)
        self.assertIn("by_operation", data)

        # 2. Record some dummy usage
        metering.record_usage(
            operation="stt_diarization",
            model="gemini-2.5-flash",
            input_text_tokens=200,
            input_audio_tokens=800,
            output_text_tokens=100,
        )

        res2 = self.client.get("/api/metering")
        self.assertEqual(res2.status_code, 200)
        data2 = res2.json()
        self.assertEqual(data2["total_calls"], 1)
        self.assertGreater(data2["total_spend_usd"], 0.0)
        self.assertEqual(data2["by_operation"]["stt_diarization"]["calls"], 1)

        # 3. Reset
        res_reset = self.client.post("/api/metering/reset")
        self.assertEqual(res_reset.status_code, 200)
        res3 = self.client.get("/api/metering")
        self.assertEqual(res3.json()["total_spend_usd"], 0.0)
        self.assertEqual(res3.json()["total_calls"], 0)

    def test_gemini_transcription_and_diarization(self):
        mock_result = {
            "text": "Hola, ¿cómo estás? Yo muy bien.",
            "engine": "gemini-flash",
            "diarization": "available",
            "turns": [
                {"speaker": 1, "speaker_label": "Persona 1", "text": "Hola, ¿cómo estás?"},
                {"speaker": 2, "speaker_label": "Persona 2", "text": "Yo muy bien."},
            ],
            "metering": {"cost_usd": 0.0008, "tokens": 1100},
        }

        with patch("api.index.resolve_gemini_api_key", return_value="test-key-123"), \
             patch("api.index.transcribe_and_diarize", new_callable=AsyncMock) as mock_stt:
            mock_stt.return_value = mock_result
            response = self.client.post(
                "/api/transcribe",
                data={"language": "es-ES", "session_id": "test-session"},
                files={"file": ("speech.webm", b"\x1a\x45\xdf\xa3webm_data", "audio/webm")},
            )
            self.assertEqual(response.status_code, 200)
            data = response.json()
            self.assertEqual(data["engine"], "gemini-flash")
            self.assertEqual(data["diarization"], "available")
            self.assertEqual(len(data["turns"]), 2)
            self.assertEqual(data["turns"][0]["speaker_label"], "Persona 1")
            self.assertEqual(data["turns"][1]["speaker_label"], "Persona 2")

    def test_gemini_suggestions_flow(self):
        mock_suggestions = {
            "should_suggest": True,
            "reason": "greeting",
            "direct_yes": "Sí, encantado",
            "direct_no": "No por ahora",
            "suggestions": ["Mucho gusto", "¿Qué tal todo?", "Todo bien por aquí"],
            "topics": ["Saludo"],
            "engine": "gemini-flash",
        }

        with patch("api.index.resolve_gemini_api_key", return_value="test-key-123"), \
             patch("api.index.valid_session", return_value=True), \
             patch("api.index.gemini_suggest_responses", new_callable=AsyncMock) as mock_sug:
            mock_sug.return_value = mock_suggestions
            response = self.client.post(
                "/api/suggest",
                json={
                    "text": "Hola, buenas tardes",
                    "preferred_engine": "gemini",
                    "count": 3,
                },
            )
            self.assertEqual(response.status_code, 200)
            data = response.json()
            self.assertEqual(data["engine"], "gemini-flash")
            self.assertEqual(data["direct_yes"], "Sí, encantado")
            self.assertEqual(len(data["suggestions"]), 3)

    def test_gemini_planning_flow(self):
        mock_plan = {
            "recipient": "doctor",
            "count": 3,
            "suggestions": ["Tengo dolor aquí", "¿Es grave?", "Gracias doctor"],
        }
        with patch("api.index.resolve_gemini_api_key", return_value="test-key-123"), \
             patch("api.index.gemini_generate_plan", new_callable=AsyncMock) as mock_plan_fn:
            mock_plan_fn.return_value = mock_plan
            response = self.client.post(
                "/api/plan/generate",
                json={
                    "type": "continuations",
                    "recipient": "doctor",
                    "pictograms": ["dolor"],
                    "count": 3,
                },
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), mock_plan)

        mock_storyboard = {
            "recipient": "medico",
            "goal": "Explicar síntomas",
            "stages": [
                {"id": "apertura", "title": "1. Saludo y Encuadre", "options": ["Hola doctor", "Buenos días", "Uso un comunicador"]},
                {"id": "nucleo", "title": "2. Mensaje Principal", "options": ["Me duele aquí", "Tengo fiebre", "Necesito revisión"]},
                {"id": "seguimiento", "title": "3. Si me preguntan detalles", "options": ["Desde ayer", "Es continuo", "No mejora"]},
                {"id": "cierre", "title": "4. Cierre y Agradecimiento", "options": ["Gracias", "Entendido", "Hasta luego"]},
            ],
        }
        with patch("api.index.resolve_gemini_api_key", return_value="test-key-123"), \
             patch("api.index.gemini_generate_plan", new_callable=AsyncMock) as mock_plan_fn:
            mock_plan_fn.return_value = mock_storyboard
            response = self.client.post(
                "/api/plan/generate",
                json={
                    "type": "storyboard",
                    "recipient": "medico",
                    "goal": "Explicar síntomas",
                },
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), mock_storyboard)


if __name__ == "__main__":
    unittest.main()
