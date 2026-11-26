from backend import test_support  # noqa: F401  (must be first: isolates paths, blocks network)
import unittest
import io
import wave
from unittest.mock import patch
from fastapi.testclient import TestClient
from backend.app import app

class TestBackendAPI(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        # Offline Edge-TTS: outbound network is blocked in unit tests.
        import backend.app as app_module
        if app_module.edge_tts is not None:
            edge_patch = patch("backend.app.edge_tts", test_support.FakeEdgeTTS)
            edge_patch.start()
            self.addCleanup(edge_patch.stop)

    def test_health(self):
        response = self.client.get("/api/health")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["status"], "healthy")
        self.assertIn("cuda", data)

    def test_voices(self):
        response = self.client.get("/api/voices")
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertIsInstance(data, list)
        self.assertTrue(len(data) > 0)
        self.assertIn("id", data[0])

    def test_suggest_basic(self):
        response = self.client.post("/api/suggest", json={
            "text": "What do you want for lunch?",
            "tone": "casual"
        })
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertIn("suggestions", data)
        self.assertIn("engine", data)
        self.assertEqual(len(data["suggestions"]), 6)
        for s in data["suggestions"]:
            self.assertIsInstance(s, str)
            self.assertTrue(len(s) > 0)

        # Test with custom count
        res4 = self.client.post("/api/suggest", json={
            "text": "¿Cómo estás?",
            "count": 4
        })
        self.assertEqual(res4.status_code, 200)
        self.assertEqual(len(res4.json()["suggestions"]), 4)

    def test_tts(self):
        import backend.app as app_module
        if app_module.edge_tts is None:
            fake_wav = b"RIFF" + b"\x00" * 2048
            with patch("backend.app.qwen_voice.synthesize", return_value=fake_wav):
                response = self.client.post("/api/tts", json={
                    "text": "Hello, this is a test.",
                    "voice": "en-US-GuyNeural"
                })
        else:
            response = self.client.post("/api/tts", json={
                "text": "Hello, this is a test.",
                "voice": "en-US-GuyNeural"
            })
        self.assertEqual(response.status_code, 200)
        self.assertIn(response.headers.get("content-type"), ["audio/mpeg", "audio/wav"])
        self.assertTrue(len(response.content) > 1000)

    def test_tts_defaults_to_fast_neural_when_no_clone_ready(self):
        import backend.app as app_module
        headers = {"X-Vocalis-Client": "brand-new-uncloned-device"}
        voices_res = self.client.get("/api/voices", headers=headers)
        self.assertEqual(voices_res.status_code, 200)
        voices = voices_res.json()
        qwen_entry = next((v for v in voices if v["id"] == "qwen-clone"), None)
        self.assertIsNotNone(qwen_entry)
        self.assertFalse(qwen_entry.get("ready"))

        if app_module.edge_tts is not None:
            with patch("backend.app.qwen_voice.synthesize") as synth_mock:
                res = self.client.post("/api/tts", headers=headers, json={
                    "text": "Hola, esta es una prueba rápida.",
                    "voice": "qwen-clone",
                })
                self.assertEqual(res.status_code, 200)
                self.assertEqual(res.headers.get("content-type"), "audio/mpeg")
                self.assertTrue(len(res.content) > 1000)
                synth_mock.assert_not_called()

    def test_voice_sample_duration_and_shared_profile(self):
        def sample(seconds):
            output = io.BytesIO()
            with wave.open(output, "wb") as recording:
                recording.setnchannels(1)
                recording.setsampwidth(2)
                recording.setframerate(24000)
                recording.writeframes(b"\x00\x00" * 24000 * seconds)
            return output.getvalue()

        headers = {"X-Vocalis-Client": "test-device"}
        with patch("backend.app.qwen_voice.clone_from_audio") as clone:
            short = self.client.post("/api/voice/clone", headers=headers,
                files={"file": ("sample.wav", sample(3), "audio/wav")})
            self.assertEqual(short.status_code, 400)
            clone.assert_not_called()

            valid = self.client.post("/api/voice/clone", headers=headers,
                files={"file": ("sample.wav", sample(8), "audio/wav")})
            self.assertEqual(valid.status_code, 200)
            self.assertIn("rápido y estándar", valid.json()["message"])
            clone.assert_called_once()

    def test_audit_endpoints(self):
        headers = {"X-Vocalis-Client": "test-audit-device"}
        # Log a turn
        post_res = self.client.post("/api/audit/log", headers=headers, json={
            "sender": "user",
            "text": "Hola, esto es una auditoría.",
            "speaker_label": "Tú",
            "mode": "speak"
        })
        self.assertEqual(post_res.status_code, 200)
        self.assertEqual(post_res.json()["status"], "recorded")

        # Get logs
        get_res = self.client.get("/api/audit/logs", headers=headers)
        self.assertEqual(get_res.status_code, 200)
        entries = get_res.json()["entries"]
        self.assertTrue(len(entries) >= 1)
        self.assertEqual(entries[-1]["text"], "Hola, esto es una auditoría.")

        # Export transcript
        export_res = self.client.get("/api/audit/export", headers=headers)
        self.assertEqual(export_res.status_code, 200)
        self.assertIn("Hola, esto es una auditoría.", export_res.text)

        # Clear logs
        del_res = self.client.delete("/api/audit/logs", headers=headers)
        self.assertEqual(del_res.status_code, 200)
        self.assertEqual(del_res.json()["status"], "cleared")

    def test_agent_is_shelved(self):
        with patch("backend.app.agent.detect_and_execute_tools") as execute, \
             patch("backend.app.agent.load_agent_state") as load_state, \
             patch("backend.app.get_smart_suggestions", return_value={"suggestions": ["Hola"], "engine": "test"}):
            for method, url, payload in [
                ("get", "/api/agent/state", None),
                ("post", "/api/agent/process", {"text": "enciende la luz"}),
                ("post", "/api/agent/light", {"state": "on"}),
                ("post", "/api/agent/calendar", {"title": "Cita", "date": "2026-10-10", "time": "15:00"}),
                ("delete", "/api/agent/calendar/saved-event", None),
                ("post", "/api/agent/context", {"context": "Nuevo dato"}),
            ]:
                kwargs = {"json": payload} if payload is not None else {}
                self.assertEqual(self.client.request(method, url, **kwargs).status_code, 404)
            response = self.client.post("/api/suggest", json={"text": "enciende la luz"})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["suggestions"], ["Hola"])
            self.assertNotIn("agent_state", response.json())
            self.assertNotIn("tool_calls", response.json())
            execute.assert_not_called()
            load_state.assert_not_called()

if __name__ == "__main__":
    unittest.main()

