from backend import test_support  # noqa: F401  (must be first: isolates paths, blocks network)
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

import backend.app as backend_app
import backend.audit as audit_module
from backend.engine import clean_and_parse_responses, personal_form


class CarbonUpgradesTest(unittest.TestCase):
    def test_expanded_personal_form_feminine(self):
        self.assertEqual(personal_form("Estoy muy agotado.", "feminine"), "Estoy muy agotada.")
        self.assertEqual(personal_form("Soy alérgico al polen.", "feminine"), "Soy alérgica al polen.")
        self.assertEqual(personal_form("Quiero descansar un poco tranquilo.", "feminine"), "Quiero descansar un poco tranquila.")
        self.assertEqual(personal_form("Me quedo sentado aquí.", "feminine"), "Me quedo sentada aquí.")
        self.assertEqual(personal_form("Cansado", "feminine"), "Cansada")
        self.assertEqual(personal_form("Mi primo está cansado.", "feminine"), "Mi primo está cansado.")

    def test_clean_and_parse_responses_handles_nested_json_and_wrappers(self):
        wrapped = (
            'Aquí tienes las opciones:\n'
            '{"meta": {"nested": true}, "suggestions": ["Claro, vamos ahora.", "Un momento, por favor."], '
            '"direct_yes": "Sí, vamos.", "direct_no": "Ahora no."}\n'
            'Espero que sirva.'
        )
        parsed = clean_and_parse_responses(wrapped, target_count=2, return_dict=True)
        self.assertEqual(parsed["suggestions"], ["Claro, vamos ahora.", "Un momento, por favor."])
        self.assertEqual(parsed["direct_yes"], "Sí, vamos.")
        self.assertEqual(parsed["direct_no"], "Ahora no.")

    def test_word_tail_trimming_preserves_legitimate_earlier_gracias(self):
        class FakeWord:
            def __init__(self, word, start, end):
                self.word = word
                self.start = start
                self.end = end

        class FakeSegment:
            def __init__(self, text, start, end, words, no_speech_prob=0.05):
                self.text = text
                self.start = start
                self.end = end
                self.words = words
                self.no_speech_prob = no_speech_prob

        class FakeModel:
            def transcribe(self, *args, **kwargs):
                seg = FakeSegment(
                    "Gracias por venir. Gracias.",
                    0.0,
                    3.0,
                    [
                        FakeWord(" Gracias", 0.0, 0.5),
                        FakeWord(" por", 0.5, 0.8),
                        FakeWord(" venir.", 0.8, 1.4),
                        FakeWord(" Gracias.", 2.2, 2.9),
                    ],
                )
                return [seg], object()

        res = backend_app._run_faster_whisper_transcribe(FakeModel(), "/tmp/fake.wav", "es")
        self.assertEqual(res["text"], "Gracias por venir.")
        self.assertEqual(len(res["segments"]), 1)
        self.assertAlmostEqual(res["segments"][0]["end"], 1.4)

    def test_audit_logs_isolated_per_client_and_scrubbed_from_combined_log(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            with mock.patch.object(audit_module, "get_audit_dir", return_value=tmp_path):
                client = TestClient(backend_app.app)
                client.post(
                    "/api/audit/log",
                    headers={"X-Vocalis-Client": "client_alpha"},
                    json={"sender": "user", "text": "Secreta alfa"},
                )
                client.post(
                    "/api/audit/log",
                    headers={"X-Vocalis-Client": "client_beta"},
                    json={"sender": "user", "text": "Secreta beta"},
                )

                # Missing header defaults to anonymous_client, never leaking alpha/beta
                anon_res = client.get("/api/audit/logs")
                self.assertEqual(anon_res.status_code, 200)
                self.assertEqual(anon_res.json()["entries"], [])

                alpha_res = client.get("/api/audit/logs", headers={"X-Vocalis-Client": "client_alpha"})
                self.assertEqual(len(alpha_res.json()["entries"]), 1)
                self.assertEqual(alpha_res.json()["entries"][0]["text"], "Secreta alfa")

                # Clearing client_alpha also scrubs client_alpha from all_conversations.jsonl
                del_res = client.delete("/api/audit/logs", headers={"X-Vocalis-Client": "client_alpha"})
                self.assertEqual(del_res.status_code, 200)
                combined_lines = [
                    json.loads(line)
                    for line in (tmp_path / "all_conversations.jsonl").read_text(encoding="utf-8").splitlines()
                    if line.strip()
                ]
                self.assertEqual(len(combined_lines), 1)
                self.assertEqual(combined_lines[0]["client_id"], "client_beta")

                # Cross-client query parameter tampering is rejected with 403
                tamper_get = client.get(
                    "/api/audit/logs?client_id=client_beta",
                    headers={"X-Vocalis-Client": "client_alpha"},
                )
                self.assertEqual(tamper_get.status_code, 403)
                tamper_export = client.get(
                    "/api/audit/export?client_id=client_beta",
                    headers={"X-Vocalis-Client": "client_alpha"},
                )
                self.assertEqual(tamper_export.status_code, 403)
                tamper_del = client.delete(
                    "/api/audit/logs?client_id=client_beta",
                    headers={"X-Vocalis-Client": "client_alpha"},
                )
                self.assertEqual(tamper_del.status_code, 403)

                # Unauthenticated /api/audit/sessions never enumerates other clients
                anon_sessions = client.get("/api/audit/sessions")
                self.assertEqual(anon_sessions.status_code, 200)
                self.assertEqual(anon_sessions.json()["sessions"], [])
                alpha_sessions = client.get("/api/audit/sessions", headers={"X-Vocalis-Client": "client_alpha"})
                self.assertEqual(alpha_sessions.json()["sessions"], [])
                beta_sessions = client.get("/api/audit/sessions", headers={"X-Vocalis-Client": "client_beta"})
                self.assertEqual(len(beta_sessions.json()["sessions"]), 1)
                self.assertEqual(beta_sessions.json()["sessions"][0]["client_id"], "client_beta")

                # Empty audit export returns empty string (not bogus error text)
                empty_export = client.get("/api/audit/export", headers={"X-Vocalis-Client": "client_alpha"})
                self.assertEqual(empty_export.status_code, 200)
                self.assertEqual(empty_export.text, "")

                # When AUTH_PASSWORD is set, unauthenticated audit/metering reset calls return 401
                with mock.patch.dict("os.environ", {"AUTH_PASSWORD": "secret-password-123"}):
                    self.assertEqual(client.get("/api/audit/logs", headers={"X-Vocalis-Client": "client_beta"}).status_code, 401)
                    self.assertEqual(client.post("/api/metering/reset").status_code, 401)

    def test_gemini_client_closes_previous_instance_on_loop_change_and_preserves_gracias(self):
        import asyncio
        import backend.gemini_service as gs

        loop1 = asyncio.new_event_loop()
        c1 = loop1.run_until_complete(gs._get_gemini_client())
        self.assertFalse(c1.is_closed)

        loop2 = asyncio.new_event_loop()
        c2 = loop2.run_until_complete(gs._get_gemini_client())
        self.assertIsNot(c1, c2)
        self.assertTrue(c1.is_closed)
        loop1.close()
        loop2.close()
        self.assertTrue(c2.is_closed)

        for phrase in ("Gracias", "Muchas gracias", "Sí, gracias", "Vale, gracias, hasta luego"):
            self.assertEqual(gs._strip_gemini_hallucinated_clauses(phrase), phrase)
        self.assertEqual(gs._strip_gemini_hallucinated_clauses("Subtítulos realizados por Amara.org"), "")

    def test_suggest_does_not_double_retry_gemini_on_primary_gemini_failure(self):
        client = TestClient(backend_app.app)
        captured_kwargs = {}

        def fake_smart_suggestions(**kwargs):
            captured_kwargs.update(kwargs)
            return {
                "suggestions": ["Entiendo.", "Cuéntame más."],
                "should_suggest": True,
                "reason": "partner_turn",
                "engine": "groq",
                "topics": [],
                "direct_yes": "Sí",
                "direct_no": "No",
            }

        with (
            mock.patch.object(backend_app, "resolve_gemini_api_key", return_value="fake-gemini-key"),
            mock.patch.object(backend_app, "gemini_suggest_responses", return_value=None) as primary_gemini,
            mock.patch.object(backend_app, "get_smart_suggestions", new=fake_smart_suggestions),
        ):
            res = client.post(
                "/api/suggest",
                json={"text": "¿Cómo te encuentras hoy?", "preferred_engine": "gemini"},
            )
            self.assertEqual(res.status_code, 200)
            self.assertEqual(primary_gemini.call_count, 1)
            self.assertEqual(captured_kwargs["preferred_engine"], "groq")
            self.assertIsNone(captured_kwargs["gemini_api_key"])

    def test_spanish_stt_fixes_decode_hallucination_and_long_diarization(self):
        import wave
        import numpy as np
        from backend.diarization import _is_hallucinated_clause, diarizer

        # 1. Real WAV decodes to float32 ndarray (bypassing PyAV 19 metadata_errors)
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            wav_path = tf.name
        try:
            tone = (np.sin(np.linspace(0, 200 * np.pi, 16000)) * 12000).astype(np.int16)
            with wave.open(wav_path, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(16000)
                wf.writeframes(tone.tobytes())
            arr = backend_app._decode_audio_for_whisper(wav_path)
            self.assertIsInstance(arr, np.ndarray)
            self.assertEqual(arr.dtype, np.float32)
            self.assertEqual(arr.shape[0], 16000)
        finally:
            Path(wav_path).unlink(missing_ok=True)

        # 2. Anti-hallucination preserves legitimate Spanish sentences & polite thanks
        for valid_sentence in (
            "Muchas gracias.",
            "Vale, muchas gracias, hasta luego.",
            "¿Me puedes traer un vaso de agua? Muchas gracias.",
            "Hola doctora, gracias por escucharme hoy, me duele bastante la cabeza.",
            "Bueno familia, gracias por su atención.",
        ):
            self.assertFalse(_is_hallucinated_clause(valid_sentence), valid_sentence)
            self.assertEqual(backend_app.strip_hallucinated_clauses(valid_sentence), valid_sentence)

        # Comma-glued Whisper artifact after '?' is still stripped
        self.assertEqual(
            backend_app.strip_hallucinated_clauses("¿Quieres agua?, gracias."),
            "¿Quieres agua?",
        )

        # 3. Diarizer annotates clauses beyond 30 seconds when pre-decoded wav is provided
        long_wav = (np.sin(np.linspace(0, 800 * np.pi, 16000 * 48)) * 0.25).astype(np.float32)
        fake_emb = np.ones(256, dtype=np.float32) / np.sqrt(256.0)
        with mock.patch.object(diarizer, "_embed_slice", return_value=fake_emb):
            out = diarizer.annotate(
                "/tmp/nonexistent.webm",
                {
                    "text": "Primera parte antes de treinta segundos. Segunda parte después de cuarenta segundos.",
                    "words": [
                        {"word": "Primera", "start": 1.0, "end": 1.5},
                        {"word": "parte.", "start": 1.5, "end": 2.1},
                        {"word": "Segunda", "start": 41.0, "end": 41.6},
                        {"word": "parte.", "start": 41.6, "end": 42.4},
                    ],
                },
                "test-long-session-48s",
                wav=long_wav,
            )
        self.assertEqual(out["diarization"], "estimated")
        self.assertTrue(all(t["speaker"] == "speaker_1" for t in out["turns"]))

        # 4. Live interim endpoint (/api/transcribe-live) returns structured interim preview without cloud calls
        client = TestClient(backend_app.app)
        # Never load the real (multi-GB) Faster-Whisper model in unit tests.
        with mock.patch.object(backend_app, "FasterWhisperModel", object()), \
             mock.patch.object(backend_app, "get_faster_whisper_model", return_value=object()), \
             mock.patch.object(
            backend_app,
            "_run_faster_whisper_interim",
            return_value={"text": "Hola buenos", "words": ["Hola", "buenos"], "interim": True, "engine": "faster-whisper-live"},
        ):
            live_res = client.post(
                "/api/transcribe-live",
                data={"language": "es-ES"},
                files={"file": ("live.webm", b"\x1a\x45\xdf\xa3" + b"\x00" * 1200, "audio/webm")},
            )
        self.assertEqual(live_res.status_code, 200)
        self.assertEqual(live_res.json()["text"], "Hola buenos")
        self.assertEqual(live_res.json()["words"], ["Hola", "buenos"])
        self.assertTrue(live_res.json()["interim"])

    def test_final_whisper_disables_hallucination_silence_skip_and_preserves_soft_speech(self):
        captured_kwargs = {}

        class FakeWord:
            def __init__(self, word, start, end):
                self.word = word
                self.start = start
                self.end = end

        class FakeSegment:
            def __init__(self, text, start, end, words, no_speech_prob=0.38, avg_logprob=-0.88):
                self.text = text
                self.start = start
                self.end = end
                self.words = words
                self.no_speech_prob = no_speech_prob
                self.avg_logprob = avg_logprob
                self.compression_ratio = 1.4

        class FakeModel:
            def transcribe(self, *args, **kwargs):
                captured_kwargs.update(kwargs)
                seg = FakeSegment(
                    "¿Te apetece dar una vuelta luego?",
                    0.2,
                    2.1,
                    [
                        FakeWord(" ¿Te", 0.2, 0.5),
                        FakeWord(" apetece", 0.5, 1.0),
                        FakeWord(" dar", 1.0, 1.3),
                        FakeWord(" una", 1.3, 1.5),
                        FakeWord(" vuelta", 1.5, 1.8),
                        FakeWord(" luego?", 1.8, 2.1),
                    ],
                )
                return [seg], object()

        res = backend_app._run_faster_whisper_transcribe(FakeModel(), "/tmp/fake_soft.wav", "es")
        self.assertIsNone(captured_kwargs.get("hallucination_silence_threshold"))
        self.assertEqual(res["text"], "¿Te apetece dar una vuelta luego?")

    def test_user_context_prompts_enforce_relevance_gating_and_forbid_shoehorning(self):
        import asyncio
        import backend.conversation as conv_mod
        import backend.engine as eng_mod
        import backend.gemini_service as gs

        # 1. Gemini primary suggestion prompt
        captured_gemini_payload = {}

        async def fake_post_gemini(model, key, payload, timeout=8.0):
            captured_gemini_payload.update(payload)
            return {
                "candidates": [{
                    "content": {
                        "parts": [{
                            "text": json.dumps({
                                "should_suggest": True,
                                "reason": "natural_opening",
                                "direct_yes": "Sí, claro.",
                                "direct_no": "No, gracias.",
                                "suggestions": ["¡Menuda lluvia cae!", "Sí, habrá que coger paraguas.", "¿Tú te has mojado?"],
                                "topics": ["Lluvia"],
                            })
                        }]
                    }
                }]
            }

        with mock.patch.object(gs, "_post_gemini_generate", side_effect=fake_post_gemini):
            loop = asyncio.new_event_loop()
            try:
                loop.run_until_complete(
                    gs.suggest_responses(
                        text="¡Menuda lluvia está cayendo hoy!",
                        user_context="Me llamo Carlos, juego al ajedrez y tengo un perro llamado Toby.",
                        api_key="fake-key",
                        count=3,
                    )
                )
            finally:
                loop.close()

        gemini_prompt_text = captured_gemini_payload["contents"][0]["parts"][0]["text"]
        self.assertIn("<contexto_usuario>", gemini_prompt_text)
        self.assertIn("SOLO DE CONSULTA PASIVA", gemini_prompt_text)
        self.assertIn("PROHIBIDO meter con calzador", gemini_prompt_text)

        # 2. Groq conversation_suggestions prompt
        captured_groq_conv = {}

        class FakeGroqResp:
            status_code = 200

            def raise_for_status(self):
                return None

            def json(self):
                return {
                    "choices": [{
                        "message": {
                            "content": json.dumps({
                                "should_suggest": True,
                                "suggestions": ["¡Qué chaparrón!", "Menos mal que estamos dentro.", "¿Seguirá lloviendo tarde?"],
                                "topics": ["Lluvia"],
                            })
                        }
                    }]
                }

        def fake_conv_post(url, headers=None, json=None, timeout=None):
            captured_groq_conv.update(json or {})
            return FakeGroqResp()

        with mock.patch.object(conv_mod.requests, "post", side_effect=fake_conv_post):
            conv_mod.conversation_suggestions(
                "¡Menuda lluvia está cayendo hoy!",
                api_key="fake-groq-key",
                user_context="Me llamo Carlos, juego al ajedrez.",
                count=3,
            )

        conv_sys = captured_groq_conv["messages"][0]["content"]
        self.assertIn("<contexto_usuario>", conv_sys)
        self.assertIn("IGNORA por completo", conv_sys)
        self.assertIn("PROHIBIDO mencionarlos o meterlos con calzador", conv_sys)

        # 3. Engine Groq fallback prompt
        captured_eng_groq = {}

        def fake_eng_post(url, headers=None, json=None, timeout=None):
            captured_eng_groq.update(json or {})
            return FakeGroqResp()

        with mock.patch.object(eng_mod.requests, "post", side_effect=fake_eng_post):
            eng_mod.generate_responses_groq(
                "¡Menuda lluvia está cayendo hoy!",
                api_key="fake-groq-key",
                user_context="Me llamo Carlos, juego al ajedrez.",
                count=3,
            )

        eng_sys = captured_eng_groq["messages"][0]["content"]
        self.assertIn("<contexto_usuario>", eng_sys)
        self.assertIn("IGNORA por completo", eng_sys)
        self.assertIn("PROHIBIDO mencionarlos o meterlos con calzador", eng_sys)


if __name__ == "__main__":
    unittest.main()
