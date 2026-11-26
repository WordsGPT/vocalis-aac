"""Exercise conversation and serverless endpoints through the deployed API entry point."""
import contextlib
import copy
import os
import shutil
import socket
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from fastapi.testclient import TestClient

# Belt and braces: if this module is the first to import the metering singleton, point it
# away from the live server's /tmp/vocalis_gemini_metering.json before it is created.
os.environ.setdefault(
    "VOCALIS_METERING_FILE",
    str(Path(tempfile.gettempdir()) / f"vocalis_test_metering_{os.getpid()}.json"),
)

from api.index import app  # noqa: E402
from backend.metering import metering  # noqa: E402


def _blocked_network(*args, **kwargs):
    raise OSError("Outbound network access is disabled in hermetic tests.")


@contextlib.contextmanager
def hermetic_environment():
    """Keep tests away from real state files and the network.

    - metering persists to a temp file (never the live /tmp/vocalis_gemini_metering.json)
    - agent state and audit logs go to a temp dir (never data/agent_state.json or data/audit_logs)
    - Edge-TTS is disabled and outbound TCP/DNS raise, so no real Gemini/Groq/Edge calls happen
    - auth is disabled unless a test opts in
    """
    temp_dir = Path(tempfile.mkdtemp(prefix="vocalis_hermetic_"))
    # Snapshot in-memory counters so tests don't leak into each other (file writes go to temp_dir).
    saved_metering = copy.deepcopy(getattr(metering, "_data", None))
    try:
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(metering, "file_path", temp_dir / "metering.json"))
            stack.enter_context(patch("backend.agent._get_agent_state_file",
                                      return_value=temp_dir / "agent_state.json"))
            stack.enter_context(patch("backend.audit.AUDIT_LOG_DIR", temp_dir / "audit_logs"))
            stack.enter_context(patch("api.index.edge_tts", None))
            stack.enter_context(patch("socket.socket.connect", _blocked_network))
            stack.enter_context(patch("socket.getaddrinfo", _blocked_network))
            env = stack.enter_context(patch.dict(os.environ, {}))
            for name in ("AUTH_PASSWORD", "AUTH_USERNAME", "AUTH_SECRET", "VERCEL"):
                env.pop(name, None)
            try:
                yield temp_dir
            finally:
                # Flush any debounced metering write while file_path still points at temp_dir,
                # so no timer/atexit flush can later hit the live metering file.
                timer = getattr(metering, "_save_timer", None)
                if timer is not None:
                    timer.cancel()
                if hasattr(metering, "flush"):
                    metering.flush()
    finally:
        if saved_metering is not None:
            metering._data = saved_metering
        shutil.rmtree(temp_dir, ignore_errors=True)


class HermeticTestCase(unittest.TestCase):
    def setUp(self):
        self._hermetic = hermetic_environment()
        self.temp_dir = self._hermetic.__enter__()
        self.addCleanup(self._hermetic.__exit__, None, None, None)
        self.client = TestClient(app)


AUTH_ENV = {"AUTH_USERNAME": "clara", "AUTH_PASSWORD": "test-password", "AUTH_SECRET": "test-secret"}


class HostedConversationTests(HermeticTestCase):

    def test_public_automatic_and_topic_requests_forward_context(self):
        result = {"suggestions": ["Volviendo al mercado."], "topics": ["Mercado"],
                  "should_suggest": True, "engine": "groq-conversation"}
        with patch('api.index.conversation_suggestions', return_value=result) as generate:
            for extra in ({"automatic": True}, {"focus_topic": "Mercado"}):
                response = self.client.post('/api/suggest', json={
                    "text": "Hola", "user_context": "Me llamo Clara.", **extra})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json(), result)
                self.assertEqual(generate.call_args.args[6], "Me llamo Clara.")
                self.assertEqual(generate.call_args.args[7], extra.get("focus_topic"))

    def test_manual_suggestions_forward_personal_context(self):
        with patch('api.index.get_smart_suggestions', return_value={"suggestions": []}) as generate:
            response = self.client.post('/api/suggest', json={
                "text": "Hola", "user_context": "Me llamo Clara."})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(generate.call_args.kwargs['user_context'], "Me llamo Clara.")

    def test_gemini_still_requires_login(self):
        with patch('api.index.valid_session', return_value=False), \
             patch('api.index.conversation_suggestions') as generate:
            response = self.client.post('/api/suggest', json={
                "text": "Hola", "preferred_engine": "gemini", "automatic": True})
        self.assertEqual(response.status_code, 401)
        generate.assert_not_called()

    def test_public_transcription_has_explicit_unknown_speaker(self):
        upstream = Mock()
        upstream.json.return_value = {"text": " Hola "}
        with patch('api.index.get_server_groq_api_key', return_value='test'), \
             patch('api.index.httpx.AsyncClient') as client:
            client.return_value.__aenter__.return_value.post = AsyncMock(return_value=upstream)
            response = self.client.post('/api/transcribe',
                data={"session_id": "conversation-1", "language": "es-ES"},
                files={"file": ("audio.webm", b'audio', 'audio/webm')})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['diarization'], 'unavailable')
        self.assertEqual(response.json()['turns'], [{"text": "Hola", "speaker": None,
                                                   "speaker_label": "Voz sin identificar"}])

    def test_transcription_filters_whisper_noise_hallucination(self):
        upstream = Mock()
        upstream.json.return_value = {
            "text": " Gracias. ",
            "segments": [{"no_speech_prob": 0.48, "avg_logprob": -0.88}]
        }
        with patch('api.index.get_server_groq_api_key', return_value='test'), \
             patch('api.index.httpx.AsyncClient') as client:
            client.return_value.__aenter__.return_value.post = AsyncMock(return_value=upstream)
            response = self.client.post('/api/transcribe',
                data={"session_id": "conversation-1", "language": "es-ES"},
                files={"file": ("audio.webm", b'audio', 'audio/webm')})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['text'], "")
        self.assertEqual(response.json()['turns'], [])

    def test_transcription_preserves_real_spoken_gracias_and_filters_subtitle_credits(self):
        for real_phrase in (
            "Gracias",
            "Muchas gracias",
            "Sí, gracias",
            "Vale, gracias, hasta luego",
        ):
            upstream = Mock()
            upstream.json.return_value = {
                "text": f" {real_phrase} ",
                "segments": [{"no_speech_prob": 0.04, "avg_logprob": -0.22}],
            }
            with patch('api.index.get_server_groq_api_key', return_value='test'), \
                 patch('api.index.httpx.AsyncClient') as client:
                client.return_value.__aenter__.return_value.post = AsyncMock(return_value=upstream)
                response = self.client.post(
                    '/api/transcribe',
                    data={"session_id": "conversation-real", "language": "es-ES"},
                    files={"file": ("audio.webm", b'audio', 'audio/webm')},
                )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['text'], real_phrase)

        subtitle_upstream = Mock()
        subtitle_upstream.json.return_value = {
            "text": "Subtítulos realizados por la comunidad de Amara.org",
            "segments": [{"no_speech_prob": 0.05, "avg_logprob": -0.30}],
        }
        with patch('api.index.get_server_groq_api_key', return_value='test'), \
             patch('api.index.httpx.AsyncClient') as client:
            client.return_value.__aenter__.return_value.post = AsyncMock(return_value=subtitle_upstream)
            response = self.client.post(
                '/api/transcribe',
                data={"session_id": "conversation-sub", "language": "es-ES"},
                files={"file": ("audio.webm", b'audio', 'audio/webm')},
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['text'], "")

    def test_health_indicates_vercel_and_gemini_tts(self):
        response = self.client.get('/api/health')
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data.get("status"), "healthy")
        self.assertEqual(data.get("platform"), "vercel")
        self.assertEqual(data.get("tts"), "gemini")
        self.assertFalse(data.get("cuda"))
        self.assertFalse(data.get("qwen_voice", {}).get("available"))

    def test_voices_returns_gemini_catalog(self):
        response = self.client.get('/api/voices')
        self.assertEqual(response.status_code, 200)
        voices = response.json()
        voice_ids = [v["id"] for v in voices]
        self.assertIn("Puck", voice_ids)
        self.assertIn("Kore", voice_ids)
        self.assertIn("Aoede", voice_ids)

    def test_plan_generate_storyboard_and_continuations(self):
        storyboard_mock = {"stages": [{"id": "apertura", "title": "1. Saludo", "options": ["Hola"]}], "engine": "test"}
        with patch('api.index.generate_guided_storyboard', return_value=storyboard_mock):
            res = self.client.post('/api/plan/generate', json={"type": "storyboard", "recipient": "medico", "goal": "Dolor"})
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json(), storyboard_mock)

        continuations_mock = {"suggestions": ["Necesito ayuda."], "engine": "test"}
        with patch('api.index.generate_plan_continuations', return_value=continuations_mock):
            res = self.client.post('/api/plan/generate', json={"type": "continuations", "recipient": "familia", "pictograms": ["casa"]})
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json(), continuations_mock)

    def test_audit_endpoints_on_vercel_api(self):
        import tempfile
        import shutil
        temp_dir = tempfile.mkdtemp(prefix="vocalis_hosted_audit_")
        try:
            with patch("backend.audit.AUDIT_LOG_DIR", Path(temp_dir)):
                # Log a turn
                res = self.client.post('/api/audit/log', json={"sender": "user", "text": "Hola mundo", "speaker_label": "Yo"},
                                       headers={"X-Vocalis-Client": "test-device"})
                self.assertEqual(res.status_code, 200)

                # Retrieve logs
                res = self.client.get('/api/audit/logs', headers={"X-Vocalis-Client": "test-device"})
                self.assertEqual(res.status_code, 200)
                self.assertEqual(res.json().get("status"), "success")

                # Export logs
                res = self.client.get('/api/audit/export', headers={"X-Vocalis-Client": "test-device"})
                self.assertEqual(res.status_code, 200)
                self.assertIn("text/plain", res.headers.get("content-type", ""))

                # Clear logs
                res = self.client.delete('/api/audit/logs', headers={"X-Vocalis-Client": "test-device"})
                self.assertEqual(res.status_code, 200)
                self.assertTrue(res.json().get("deleted"))
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)

    def test_agent_endpoints_on_vercel_api(self):
        # Shelved by default (parity with backend/app.py)
        shelved_res = self.client.get('/api/agent/state')
        self.assertEqual(shelved_res.status_code, 404)

        with patch('api.index.VOCALIS_ENABLE_AGENT', True):
            res = self.client.get('/api/agent/state')
            self.assertEqual(res.status_code, 200)
            state = res.json()
            self.assertIn("light", state)
            self.assertIn("calendar_events", state)

            # Test light control
            res = self.client.post('/api/agent/light', json={"state": "on", "color": "green", "brightness": 100})
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json().get("status"), "success")

    def test_gemini_tts_handles_riff_wav_and_raw_pcm_cleanly(self):
        import base64
        import io
        import wave

        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(24000)
            wf.writeframes(b"\x01\x02" * 400)
        riff_bytes = buf.getvalue()
        self.assertEqual(riff_bytes[:4], b"RIFF")

        with patch("api.index.google_post", new_callable=AsyncMock) as mock_google:
            mock_google.return_value = {
                "output_audio": {"data": base64.b64encode(riff_bytes).decode(), "mimeType": "audio/wav"}
            }
            res_wav = self.client.post("/api/tts", json={"text": "Hola", "voice": "Puck"})
            self.assertEqual(res_wav.status_code, 200)
            self.assertEqual(res_wav.content, riff_bytes)
            self.assertNotEqual(res_wav.content[44:48], b"RIFF")

            raw_pcm = b"\x03\x04" * 400
            mock_google.return_value = {
                "output_audio": {"data": base64.b64encode(raw_pcm).decode(), "mimeType": "audio/L16;codec=pcm;rate=24000"}
            }
            res_pcm = self.client.post("/api/tts", json={"text": "Hola", "voice": "Kore"})
            self.assertEqual(res_pcm.status_code, 200)
            self.assertEqual(res_pcm.content[:4], b"RIFF")
            self.assertEqual(len(res_pcm.content), 44 + len(raw_pcm))


class HostedAuthAndHardeningTests(HermeticTestCase):
    def _enable_auth(self):
        patcher = patch.dict(os.environ, AUTH_ENV)
        patcher.start()
        self.addCleanup(patcher.stop)

    def _login(self):
        res = self.client.post('/api/login', json={"username": "clara", "password": "test-password"})
        self.assertEqual(res.status_code, 200)

    def test_transcribe_requires_session_when_auth_configured(self):
        self._enable_auth()
        with patch('api.index.resolve_gemini_api_key', return_value='test-key'), \
             patch('api.index.transcribe_and_diarize', new_callable=AsyncMock) as gemini_stt, \
             patch('api.index.httpx.AsyncClient') as groq_client:
            res = self.client.post('/api/transcribe', data={"language": "es-ES"},
                                   files={"file": ("audio.webm", b'audio', 'audio/webm')})
            self.assertEqual(res.status_code, 401)
            gemini_stt.assert_not_called()
            groq_client.assert_not_called()

            gemini_stt.return_value = {"text": "Hola", "engine": "gemini-flash", "turns": []}
            self._login()
            res = self.client.post('/api/transcribe', data={"language": "es-ES"},
                                   files={"file": ("audio.webm", b'audio', 'audio/webm')})
            self.assertEqual(res.status_code, 200)
            gemini_stt.assert_awaited_once()

    def test_plan_generate_requires_session_when_auth_configured(self):
        self._enable_auth()
        with patch('api.index.resolve_gemini_api_key', return_value='test-key'), \
             patch('api.index.gemini_generate_plan', new_callable=AsyncMock) as gemini_plan, \
             patch('api.index.generate_plan_continuations') as groq_plan:
            for payload in ({"type": "continuations", "pictograms": ["casa"]},
                            {"type": "storyboard", "goal": "Dolor"},
                            {"type": "continuations", "groq_api_key": "user-key"}):
                res = self.client.post('/api/plan/generate', json=payload)
                self.assertEqual(res.status_code, 401, payload)
            gemini_plan.assert_not_called()
            groq_plan.assert_not_called()

            gemini_plan.return_value = {"suggestions": ["Hola"]}
            groq_plan.return_value = {"suggestions": ["Hola"]}
            self._login()
            res = self.client.post('/api/plan/generate', json={"type": "continuations", "pictograms": ["casa"]})
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json(), {"suggestions": ["Hola"]})

    def test_suggest_any_engine_requires_session_when_auth_configured(self):
        self._enable_auth()
        with patch('api.index.get_smart_suggestions') as smart, \
             patch('api.index.conversation_suggestions') as convo:
            for extra in ({"preferred_engine": "groq"}, {"preferred_engine": "heuristic", "automatic": True},
                          {"preferred_engine": "gemini"}):
                res = self.client.post('/api/suggest', json={"text": "Hola", **extra})
                self.assertEqual(res.status_code, 401, extra)
            smart.assert_not_called()
            convo.assert_not_called()

    def test_suggest_history_tolerates_null_fields_and_is_capped(self):
        history = [{"sender": "user", "text": None, "speaker_label": None}] * 80
        with patch('api.index.get_smart_suggestions', return_value={"suggestions": []}) as generate:
            res = self.client.post('/api/suggest', json={"text": "Hola", "preferred_engine": "groq",
                                                          "history": history})
        self.assertEqual(res.status_code, 200)
        forwarded = generate.call_args.args[1]
        self.assertEqual(len(forwarded), 50)
        self.assertEqual(forwarded[0], {"sender": "user", "text": "", "speaker_label": ""})
        res = self.client.post('/api/suggest', json={"text": "x" * 2001})
        self.assertEqual(res.status_code, 422)
        res = self.client.post('/api/suggest', json={"text": "Hola", "focus_topic": "x" * 101})
        self.assertEqual(res.status_code, 422)

    def test_unhandled_errors_return_generic_500(self):
        client = TestClient(app, raise_server_exceptions=False)
        with patch('api.index.get_smart_suggestions', side_effect=RuntimeError("secret upstream detail")):
            res = client.post('/api/suggest', json={"text": "Hola", "preferred_engine": "groq"})
        self.assertEqual(res.status_code, 500)
        self.assertNotIn("secret", res.text)

    def test_audit_list_returns_entries_and_rejects_reserved_ids(self):
        headers = {"X-Vocalis-Client": "device-1"}
        self.assertEqual(self.client.post('/api/audit/log', json={"sender": "user", "text": "Hola"},
                                          headers=headers).status_code, 200)
        data = self.client.get('/api/audit/logs', headers=headers).json()
        self.assertEqual(len(data["entries"]), 1)
        self.assertEqual(data["entries"], data["logs"])
        for reserved in ("all_conversations", "ALL_conversations"):
            bad = {"X-Vocalis-Client": reserved}
            self.assertEqual(self.client.post('/api/audit/log', json={"sender": "user", "text": "x"},
                                              headers=bad).status_code, 400)
            self.assertEqual(self.client.get('/api/audit/logs', headers=bad).status_code, 400)
            self.assertEqual(self.client.delete('/api/audit/logs', headers=bad).status_code, 400)
            self.assertEqual(self.client.get('/api/audit/logs?client_id=' + reserved,
                                             headers=headers).status_code, 400)

    def test_audit_read_and_delete_require_session_when_auth_configured(self):
        self._enable_auth()
        headers = {"X-Vocalis-Client": "device-1"}
        self.assertEqual(self.client.get('/api/audit/logs', headers=headers).status_code, 401)
        self.assertEqual(self.client.delete('/api/audit/logs', headers=headers).status_code, 401)
        self.assertEqual(self.client.get('/api/audit/export', headers=headers).status_code, 401)

    def test_tts_stream_returns_501_without_pcm_engine(self):
        res = self.client.post('/api/tts/stream', json={"text": "Hola", "voice": "qwen-clone"})
        self.assertEqual(res.status_code, 501)

    def test_tail_gap_strips_trailing_gracias(self):
        from api.index import strip_hallucinated_clauses
        segments = [{"no_speech_prob": 0.02, "avg_logprob": -0.2}]
        words = [{"word": "Quiero", "start": 0.0, "end": 0.3}, {"word": "agua.", "start": 0.3, "end": 0.6},
                 {"word": "Gracias.", "start": 1.6, "end": 2.0}]
        self.assertEqual(strip_hallucinated_clauses("Quiero agua. Gracias.", segments, words), "Quiero agua.")
        words[-1]["start"] = 0.7
        self.assertEqual(strip_hallucinated_clauses("Quiero agua. Gracias.", segments, words),
                         "Quiero agua. Gracias.")


if __name__ == '__main__':
    unittest.main()
