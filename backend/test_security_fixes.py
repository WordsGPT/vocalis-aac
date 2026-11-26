"""Regression tests for the audited backend fixes (standalone FastAPI app)."""
from backend import test_support  # noqa: F401  (must be first: isolates paths, blocks network)

import asyncio
import json
import os
import shutil
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

import backend.app as app_module
from backend import agent, audit, gemini_service, qwen_voice as qwen_module
from backend.metering import GeminiMetering

app = app_module.app


class AuditReservedClientTests(unittest.TestCase):
    """Finding 1: client ids must never alias the global audit log."""

    def setUp(self):
        self.temp_dir = Path(tempfile.mkdtemp(prefix="vocalis-audit-"))
        patcher = patch("backend.audit.AUDIT_LOG_DIR", self.temp_dir)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.temp_dir, True)
        self.client = TestClient(app)

    def test_sanitize_never_returns_global_log_stem(self):
        for raw in ("all_conversations", "ALL_CONVERSATIONS", "all conversations", "all_conversations "):
            safe = audit.sanitize_client_id(raw)
            self.assertNotEqual(safe.lower(), "all_conversations", raw)
            self.assertTrue(audit.is_reserved_client_id(raw), raw)
        self.assertFalse(audit.is_reserved_client_id("device-1"))
        self.assertEqual(audit.sanitize_client_id("device-1"), "device-1")

    def test_reserved_client_cannot_read_or_delete_global_log(self):
        audit.log_conversation_turn("device-a", "user", "secreto de otro dispositivo")
        global_log = self.temp_dir / "all_conversations.jsonl"
        before = global_log.read_text(encoding="utf-8")

        self.assertEqual(audit.get_audit_logs("all_conversations"), [])
        audit.clear_client_audit_logs("all_conversations")
        self.assertEqual(global_log.read_text(encoding="utf-8"), before)

        headers = {"X-Vocalis-Client": "all_conversations"}
        self.assertEqual(self.client.get("/api/audit/logs", headers=headers).status_code, 400)
        self.assertEqual(self.client.delete("/api/audit/logs", headers=headers).status_code, 400)
        self.assertEqual(self.client.get("/api/audit/export", headers=headers).status_code, 400)
        res = self.client.post("/api/audit/log", headers=headers, json={"sender": "user", "text": "x"})
        self.assertEqual(res.status_code, 400)
        self.assertEqual(global_log.read_text(encoding="utf-8"), before)

    def test_audit_payload_is_bounded(self):
        headers = {"X-Vocalis-Client": "device-b"}
        too_long = self.client.post("/api/audit/log", headers=headers, json={"sender": "user", "text": "a" * 5000})
        self.assertEqual(too_long.status_code, 422)
        big_meta = self.client.post(
            "/api/audit/log", headers=headers,
            json={"sender": "user", "text": "hola", "metadata": {"blob": "x" * 5000}},
        )
        self.assertEqual(big_meta.status_code, 422)

    def test_audit_requires_session_when_password_set(self):
        with patch.dict(os.environ, {"AUTH_PASSWORD": "pw", "AUTH_SECRET": "s"}):
            res = self.client.get("/api/audit/logs", headers={"X-Vocalis-Client": "device-c"})
            self.assertEqual(res.status_code, 401)


class AuthGatingTests(unittest.TestCase):
    """Findings 2/19/20: paid endpoints and metering need a session when a password is set."""

    def setUp(self):
        self.client = TestClient(app)

    def test_paid_endpoints_open_without_password(self):
        env = {k: v for k, v in os.environ.items() if k != "AUTH_PASSWORD"}
        with patch.dict(os.environ, env, clear=True), \
             patch("backend.app.get_smart_suggestions", return_value={"suggestions": ["Hola"], "engine": "test"}), \
             patch("backend.app.resolve_gemini_api_key", return_value=""):
            res = self.client.post("/api/suggest", json={"text": "hola", "preferred_engine": "heuristic"})
            self.assertEqual(res.status_code, 200)
            self.assertEqual(self.client.get("/api/metering").status_code, 200)

    def test_paid_endpoints_require_session_with_password(self):
        with patch.dict(os.environ, {"AUTH_PASSWORD": "pw", "AUTH_USERNAME": "admin", "AUTH_SECRET": "s"}):
            for path, kwargs in [
                ("/api/suggest", {"json": {"text": "hola"}}),
                ("/api/tts", {"json": {"text": "hola"}}),
                ("/api/tts/stream", {"json": {"text": "hola"}, "headers": {"X-Vocalis-Client": "d"}}),
                ("/api/plan/generate", {"json": {}}),
                ("/api/transcribe", {"files": {"file": ("a.webm", b"x", "audio/webm")}}),
                ("/api/transcribe-live", {"files": {"file": ("a.webm", b"x", "audio/webm")}}),
                ("/api/voice/clone", {"files": {"file": ("a.wav", b"x", "audio/wav")}}),
            ]:
                self.assertEqual(self.client.post(path, **kwargs).status_code, 401, path)
            self.assertEqual(self.client.get("/api/metering").status_code, 401)

            login = self.client.post("/api/login", json={"username": "admin", "password": "pw"})
            self.assertEqual(login.status_code, 200)
            self.assertEqual(self.client.get("/api/metering").status_code, 200)

    def test_auth_secret_is_random_when_unset(self):
        env = {k: v for k, v in os.environ.items() if k != "AUTH_SECRET"}
        with patch.dict(os.environ, env, clear=True):
            secret = app_module.get_auth_secret()
            self.assertNotEqual(secret, "vocalis_local_dev_secret_2026")
            self.assertGreaterEqual(len(secret), 32)
            self.assertEqual(secret, app_module.get_auth_secret())

    def test_health_hides_paths_errors_and_spend(self):
        data = self.client.get("/api/health").json()
        self.assertNotIn("metering", data)
        self.assertNotIn("profile", data["qwen_voice"])
        self.assertIsInstance(data["qwen_voice"]["error"], bool)
        self.assertEqual(self.client.head("/api/health").status_code, 200)

    def test_cors_does_not_reflect_arbitrary_origins(self):
        res = self.client.options(
            "/api/suggest",
            headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"},
        )
        self.assertNotEqual(res.headers.get("access-control-allow-origin"), "https://evil.example")
        ok = self.client.options(
            "/api/suggest",
            headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "POST"},
        )
        self.assertEqual(ok.headers.get("access-control-allow-origin"), "http://localhost:5173")

    def test_openapi_has_unique_operation_ids(self):
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            app.openapi_schema = None
            schema = app.openapi()
        ids = [op.get("operationId") for item in schema["paths"].values() for op in item.values()]
        self.assertEqual(len(ids), len(set(ids)))


class LegacyVoiceProfileTests(unittest.TestCase):
    """Finding 3: the owner's legacy profile must not be served to unknown devices."""

    def setUp(self):
        self.temp_dir = Path(tempfile.mkdtemp(prefix="vocalis-voices-"))
        self.addCleanup(shutil.rmtree, self.temp_dir, True)
        self.legacy = self.temp_dir / "saved_voice.pt"
        self.legacy.write_bytes(b"legacy")
        for name, value in (
            ("PROFILE_PATH", self.legacy),
            ("PROFILE_DIRECTORY", self.temp_dir / "profiles"),
        ):
            p = patch.object(qwen_module, name, value)
            p.start()
            self.addCleanup(p.stop)
        self.client = TestClient(app)

    def test_unknown_client_does_not_get_legacy_profile(self):
        with patch.object(qwen_module, "LEGACY_PROFILE_CLIENT_IDS", frozenset()):
            voice = qwen_module.QwenVoiceClone()
            self.assertFalse(voice.has_client_profile("stranger-device"))
            self.assertFalse(voice.has_client_profile("default-device"))
            with self.assertRaises(FileNotFoundError):
                voice.resolve_profile_path("stranger-device")

    def test_allow_listed_owner_keeps_legacy_profile(self):
        with patch.object(qwen_module, "LEGACY_PROFILE_CLIENT_IDS", frozenset({"owner-device"})):
            voice = qwen_module.QwenVoiceClone()
            self.assertTrue(voice.has_client_profile("owner-device"))
            self.assertEqual(voice.resolve_profile_path("owner-device"), self.legacy)
            self.assertFalse(voice.has_client_profile("other-device"))

    def test_tts_stream_rejects_uncloned_device(self):
        with patch.object(qwen_module, "LEGACY_PROFILE_CLIENT_IDS", frozenset()):
            res = self.client.post("/api/tts/stream", json={"text": "hola"},
                                   headers={"X-Vocalis-Client": "stranger-device"})
            self.assertEqual(res.status_code, 404)


class GeminiServiceTests(unittest.TestCase):
    def test_resolve_key_with_shallow_install_path(self):
        """Finding 5: /app/backend has no parents[4]; must not raise IndexError."""
        env = {k: v for k, v in os.environ.items() if k != "GEMINI_API_KEY"}
        with patch.dict(os.environ, env, clear=True), \
             patch.object(gemini_service, "__file__", "/app/backend/gemini_service.py"):
            self.assertIsInstance(gemini_service.resolve_gemini_api_key(), str)

    def _fake_client(self, responses):
        client = MagicMock()
        client.post = AsyncMock(side_effect=responses)
        return client

    def _resp(self, status, body):
        resp = MagicMock()
        resp.status_code = status
        resp.text = json.dumps(body)
        resp.json.return_value = body
        if status >= 400:
            import httpx
            resp.raise_for_status.side_effect = httpx.HTTPStatusError(
                "err", request=MagicMock(), response=MagicMock(status_code=status))
        else:
            resp.raise_for_status.return_value = None
        return resp

    def test_unrelated_400_does_not_poison_thinking_config_cache(self):
        """Finding 7."""
        bad_key = self._resp(400, {"error": {"message": "API key not valid. Please pass a valid API key."}})
        client = self._fake_client([bad_key, bad_key, bad_key])
        gemini_service._no_thinking_cfg_models.clear()
        with patch.object(gemini_service, "_get_gemini_client", AsyncMock(return_value=client)):
            with self.assertRaises(Exception):
                asyncio.run(gemini_service._post_gemini_generate("gemini-2.5-flash", "bad", {"contents": []}))
        self.assertEqual(gemini_service._no_thinking_cfg_models, set())

    def test_thinking_400_is_remembered_and_answering_model_reported(self):
        """Findings 7 and 14."""
        thinking_err = self._resp(400, {"error": {"message": "thinkingConfig is not supported for this model"}})
        ok = self._resp(200, {"candidates": [], "usageMetadata": {"candidatesTokenCount": 5, "thoughtsTokenCount": 7}})
        client = self._fake_client([thinking_err, ok])
        gemini_service._no_thinking_cfg_models.clear()
        try:
            with patch.object(gemini_service, "_get_gemini_client", AsyncMock(return_value=client)):
                data = asyncio.run(gemini_service._post_gemini_generate("gemini-2.5-flash", "k", {"contents": []}))
            self.assertIn("gemini-2.5-flash", gemini_service._no_thinking_cfg_models)
            self.assertEqual(gemini_service.answered_model(data), "gemini-2.5-flash")
            self.assertEqual(gemini_service.output_tokens_with_thinking(data["usageMetadata"]), 12)
        finally:
            gemini_service._no_thinking_cfg_models.clear()


class SuggestValidationTests(unittest.TestCase):
    """Finding 8."""

    def setUp(self):
        self.client = TestClient(app)
        patches = [
            patch("backend.app.resolve_gemini_api_key", return_value=""),
            patch("backend.app.get_smart_suggestions", return_value={"suggestions": ["Vale"], "engine": "test"}),
        ]
        for p in patches:
            self.mock = p.start()
            self.addCleanup(p.stop)

    def test_null_history_fields_are_tolerated(self):
        res = self.client.post("/api/suggest", json={
            "text": "¿Vienes?",
            "history": [{"role": "partner", "text": None}, {"speaker": 2, "text": "hola"}, "junk"],
        })
        self.assertEqual(res.status_code, 200)
        history = self.mock.call_args.kwargs["history"]
        self.assertEqual(history[0]["text"], "")
        self.assertEqual(history[1]["speaker"], "2")
        self.assertEqual(len(history), 2)

    def test_field_limits(self):
        self.assertEqual(self.client.post("/api/suggest", json={"text": "a" * 2001}).status_code, 422)
        self.assertEqual(self.client.post("/api/suggest", json={"text": "a", "focus_topic": "b" * 101}).status_code, 422)
        self.assertEqual(self.client.post("/api/suggest", json={"text": "a", "topic_context": "b" * 2001}).status_code, 422)
        self.assertEqual(self.client.post("/api/suggest", json={"text": "a", "user_context": "b" * 2001}).status_code, 422)
        long_history = [{"role": "partner", "text": "x"}] * 200
        res = self.client.post("/api/suggest", json={"text": "a", "history": long_history})
        self.assertEqual(res.status_code, 200)
        self.assertLessEqual(len(self.mock.call_args.kwargs["history"]), app_module.MAX_HISTORY_TURNS)


class TTSValidationTests(unittest.TestCase):
    """Finding 15."""

    def setUp(self):
        self.client = TestClient(app)

    def test_invalid_voice_rate_pitch_rejected(self):
        with patch("backend.app.gemini_synthesize_speech", new_callable=AsyncMock) as gemini_tts:
            self.assertEqual(self.client.post("/api/tts", json={"text": "hola", "voice": "../../etc"}).status_code, 422)
            self.assertEqual(self.client.post("/api/tts", json={"text": "hola", "rate": "fast"}).status_code, 422)
            self.assertEqual(self.client.post("/api/tts", json={"text": "hola", "pitch": "+5%"}).status_code, 422)
            gemini_tts.assert_not_called()

    def test_valid_edge_voice_accepted(self):
        with patch("backend.app.edge_tts", test_support.FakeEdgeTTS):
            res = self.client.post("/api/tts", json={
                "text": "hola", "voice": "es-MX-DaliaNeural", "rate": "-10%", "pitch": "+2Hz"})
        self.assertEqual(res.status_code, 200)


class AgentParsingTests(unittest.TestCase):
    """Finding 18."""

    def setUp(self):
        self.calls = []

        def fake_add(title, date_str, time_str, **kwargs):
            self.calls.append((title, date_str, time_str))
            return {"status": "success"}

        p = patch.object(agent, "execute_add_calendar_event", side_effect=fake_add)
        p.start()
        self.addCleanup(p.stop)

    def test_pasado_manana_and_12_hour_clock(self):
        agent.detect_and_execute_tools("añade una cita con el médico pasado mañana a las 12 am")
        self.assertEqual(self.calls[-1][1], (date.today() + timedelta(days=2)).isoformat())
        self.assertEqual(self.calls[-1][2], "00:00")
        agent.detect_and_execute_tools("add an appointment with the doctor tomorrow at 12 pm")
        self.assertEqual(self.calls[-1][1], (date.today() + timedelta(days=1)).isoformat())
        self.assertEqual(self.calls[-1][2], "12:00")

    def test_partner_speech_never_triggers_tools(self):
        client = TestClient(app)
        with patch.object(app_module, "AGENT_ENABLED", True), \
             patch("backend.app.agent.detect_and_execute_tools", return_value=([], None)) as execute, \
             patch("backend.app.agent.load_agent_state", return_value={}), \
             patch("backend.app.resolve_gemini_api_key", return_value=""), \
             patch("backend.app.get_smart_suggestions", return_value={"suggestions": ["Hola"], "engine": "test"}):
            client.post("/api/suggest", json={"text": "enciende la luz", "mode": "reply"})
            execute.assert_not_called()


class MeteringTests(unittest.TestCase):
    """Finding 14: coalesced writes."""

    def test_coalesced_save_and_flush(self):
        temp_dir = Path(tempfile.mkdtemp(prefix="vocalis-metering-"))
        self.addCleanup(shutil.rmtree, temp_dir, True)
        meter = GeminiMetering(temp_dir / "m.json", save_interval=60)
        for _ in range(5):
            meter.record_usage("suggestions", "gemini-2.5-flash", input_text_tokens=10, output_text_tokens=5)
        self.assertFalse((temp_dir / "m.json").exists())
        meter.flush()
        saved = json.loads((temp_dir / "m.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["total_calls"], 5)
        if meter._save_timer is not None:
            meter._save_timer.cancel()


class FasterWhisperLockTests(unittest.TestCase):
    """Finding 10: cached model is returned without taking the transcription lock."""

    def test_cached_model_returned_while_lock_held(self):
        sentinel = object()
        with patch.object(app_module, "_faster_whisper_model", sentinel):
            acquired = app_module._faster_whisper_lock.acquire()
            try:
                self.assertIs(app_module.get_faster_whisper_model(), sentinel)
            finally:
                if acquired:
                    app_module._faster_whisper_lock.release()


if __name__ == "__main__":
    unittest.main()
