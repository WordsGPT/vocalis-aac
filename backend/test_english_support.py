"""Unit tests verifying full English language support alongside Castilian Spanish defaults."""

from backend import test_support  # noqa: F401  (must be first: isolates paths, blocks network)
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

import api.index as vercel_api
import backend.app as backend_app
import backend.conversation as conv_module
import backend.diarization as diarization_module
import backend.engine as engine_module
import backend.gemini_service as gs


class EnglishSupportTests(unittest.TestCase):
    def test_language_helpers_and_personal_form_skip_english(self):
        self.assertTrue(engine_module.is_english_language("en"))
        self.assertTrue(engine_module.is_english_language("en-US"))
        self.assertTrue(engine_module.is_english_language("en_GB"))
        self.assertTrue(engine_module.is_english_language("English"))
        self.assertFalse(engine_module.is_english_language("es-ES"))
        self.assertFalse(engine_module.is_english_language(""))
        self.assertFalse(engine_module.is_english_language(None))

        en_instr = engine_module.grammatical_instruction("feminine", language="en-US")
        self.assertIn("English", en_instr)
        es_instr = engine_module.grammatical_instruction("feminine", language="es-ES")
        self.assertIn("femenino", es_instr)

        # Spanish feminine inflection applies in Spanish, skipped in English
        self.assertEqual(engine_module.personal_form("Estoy cansado.", "feminine", "es-ES"), "Estoy cansada.")
        self.assertEqual(engine_module.personal_form("Estoy cansado.", "feminine", "en-US"), "Estoy cansado.")

    def test_english_heuristic_and_preset_suggestions(self):
        res_empty = engine_module.get_smart_suggestions("", preferred_engine="heuristic", language="en-US")
        self.assertEqual(res_empty["engine"], "preset")
        self.assertTrue(res_empty["direct_yes"].startswith("Yes"))
        self.assertTrue(res_empty["direct_no"].startswith("No"))
        self.assertTrue(any("How are you" in s for s in res_empty["suggestions"]))

        res_coffee = engine_module.get_smart_suggestions(
            "Would you like some coffee?",
            preferred_engine="heuristic",
            language="en-US",
        )
        self.assertEqual(res_coffee["engine"], "heuristic")
        self.assertEqual(res_coffee["direct_yes"], "Yes, of course.")
        self.assertEqual(res_coffee["direct_no"], "No, thanks.")
        self.assertTrue(any("water" in s.lower() or "delicious" in s.lower() for s in res_coffee["suggestions"]))

        res_speak = engine_module.get_smart_suggestions(
            "Let's talk about the weekend",
            preferred_engine="heuristic",
            mode="speak",
            language="en-GB",
        )
        self.assertTrue(any("idea" in s.lower() or "plan" in s.lower() for s in res_speak["suggestions"]))

    def test_english_conversation_prompt_and_fallbacks(self):
        # Fallback without Groq key
        with patch("backend.conversation.get_server_groq_api_key", return_value=""):
            pivot = conv_module.conversation_suggestions(
                "What about lunch?",
                focus_topic="Dinner",
                language="en-US",
            )
            self.assertEqual(pivot["reason"], "topic_pivot")
            self.assertTrue(any("Dinner" in s for s in pivot["suggestions"]))
            self.assertTrue(pivot["direct_yes"].startswith("Yes"))
            self.assertTrue(pivot["direct_no"].startswith("No"))

            speak = conv_module.conversation_suggestions(
                "Talking about vacation plans",
                mode="speak",
                language="en-US",
            )
            self.assertEqual(speak["reason"], "speak_initiative")
            self.assertTrue(speak["direct_yes"].startswith("Yes"))

        # Prompt check with mocked Groq
        fake_resp = MagicMock()
        fake_resp.raise_for_status = MagicMock()
        fake_resp.json.return_value = {
            "choices": [{
                "message": {
                    "content": json.dumps({
                        "should_suggest": True,
                        "reason": "natural_opening",
                        "direct_yes": "Yes, sounds great.",
                        "direct_no": "No, maybe later.",
                        "suggestions": [
                            "I'd love to grab coffee.",
                            "How about tea instead?",
                            "Where were you thinking?",
                        ],
                        "topics": ["Coffee"],
                    })
                }
            }]
        }
        with patch("backend.conversation.requests.post", return_value=fake_resp) as mock_post:
            out = conv_module.conversation_suggestions(
                "Want to get coffee?",
                api_key="test-key",
                language="en-US",
            )
            self.assertEqual(out["engine"], "groq-conversation")
            sent_prompt = mock_post.call_args.kwargs["json"]["messages"][0]["content"]
            self.assertIn("ALWAYS IN NATURAL, EVERYDAY ENGLISH" if "ALWAYS IN NATURAL, EVERYDAY ENGLISH" in sent_prompt else "natural everyday ENGLISH", sent_prompt)
            self.assertNotIn("castellano peninsular", sent_prompt)

    def test_english_gemini_suggest_plan_and_transcribe_prompts(self):
        fake_suggest_data = {
            "candidates": [{
                "content": {
                    "parts": [{
                        "text": json.dumps({
                            "should_suggest": True,
                            "reason": "natural_opening",
                            "direct_yes": "Yes, definitely.",
                            "direct_no": "No, thank you.",
                            "suggestions": [
                                "That sounds wonderful.",
                                "Can we go a bit later?",
                                "What do you prefer?",
                            ],
                            "topics": ["Walk"],
                        })
                    }]
                }
            }],
            "usageMetadata": {"promptTokenCount": 50, "candidatesTokenCount": 40},
        }
        with patch("backend.gemini_service._post_gemini_generate", new_callable=AsyncMock, return_value=fake_suggest_data) as mock_gen:
            res = asyncio.run(gs.suggest_responses(
                text="Do you want to go for a walk?",
                api_key="fake-key",
                language="en-US",
                count=3,
            ))
            self.assertEqual(res["direct_yes"], "Yes, definitely.")
            self.assertEqual(len(res["suggestions"]), 3)
            sent_text = mock_gen.call_args.args[2]["contents"][0]["parts"][0]["text"]
            self.assertIn("ALWAYS use natural, idiomatic, everyday English", sent_text)
            self.assertNotIn("castellano peninsular", sent_text)

        fake_storyboard_data = {
            "candidates": [{
                "content": {
                    "parts": [{
                        "text": json.dumps({
                            "recipient": "medico",
                            "goal": "Discuss symptoms",
                            "stages": [
                                {"id": "apertura", "title": "1. Greeting & Framing", "options": ["Hello doctor.", "Good morning.", "Hi there."]},
                                {"id": "nucleo", "title": "2. Main Message", "options": ["I have pain.", "It started Monday.", "Please check it."]},
                                {"id": "seguimiento", "title": "3. If They Ask Details", "options": ["Mostly at night.", "No fever.", "Mild headache."]},
                                {"id": "cierre", "title": "4. Closing & Thanks", "options": ["Thank you.", "See you soon.", "I appreciate your help."]},
                            ],
                        })
                    }]
                }
            }],
            "usageMetadata": {"promptTokenCount": 50, "candidatesTokenCount": 80},
        }
        with patch("backend.gemini_service._post_gemini_generate", new_callable=AsyncMock, return_value=fake_storyboard_data) as mock_plan:
            plan_res = asyncio.run(gs.generate_plan(
                plan_type="storyboard",
                recipient="medico",
                goal="Discuss symptoms",
                api_key="fake-key",
                language="en-US",
            ))
            self.assertEqual(plan_res["stages"][0]["title"], "1. Greeting & Framing")
            plan_prompt = mock_plan.call_args.args[2]["contents"][0]["parts"][0]["text"]
            self.assertIn("1. Greeting & Framing", plan_prompt)
            self.assertNotIn("Saludo y Encuadre", plan_prompt)

        fake_stt_data = {
            "candidates": [{
                "content": {
                    "parts": [{
                        "text": json.dumps({
                            "text": "Hello how are you?",
                            "turns": [{"speaker": 1, "text": "Hello how are you?"}],
                        })
                    }]
                }
            }],
            "usageMetadata": {"promptTokenCount": 200, "candidatesTokenCount": 20},
        }
        with patch("backend.gemini_service._post_gemini_generate", new_callable=AsyncMock, return_value=fake_stt_data) as mock_stt:
            stt_res = asyncio.run(gs.transcribe_and_diarize(
                audio_bytes=b"fake-audio",
                mime_type="audio/webm",
                language="en-US",
                api_key="fake-key",
            ))
            self.assertEqual(stt_res["turns"][0]["speaker_label"], "Speaker 1")
            stt_prompt = mock_stt.call_args.args[2]["contents"][0]["parts"][1]["text"]
            self.assertIn("Speaker 1", stt_prompt)
            self.assertNotIn("Persona 1", stt_prompt)

    def test_english_plan_heuristics(self):
        with patch("backend.engine.get_server_groq_api_key", return_value=""):
            for rec in ("medico", "familia", "amigo", "tienda", "trabajo", "general"):
                cont = engine_module.generate_plan_continuations(
                    recipient=rec,
                    pictograms=["Pain", "Medicine"] if rec == "medico" else ["Help", "Water"],
                    language="en-US",
                )
                self.assertEqual(cont["engine"], "heuristic")
                self.assertGreaterEqual(len(cont["suggestions"]), 3)
                self.assertFalse(any("¿" in s or "¡" in s for s in cont["suggestions"]))

                sb = engine_module.generate_guided_storyboard(
                    recipient=rec,
                    goal="Explain how I feel",
                    language="en-US",
                )
                self.assertEqual(sb["engine"], "heuristic")
                self.assertEqual(len(sb["stages"]), 4)
                self.assertEqual(sb["stages"][0]["title"], "1. Greeting & Framing")
                self.assertEqual(sb["stages"][3]["title"], "4. Closing & Thanks")

    def test_diarization_speaker_labels_localized(self):
        self.assertEqual(diarization_module.speaker_label("speaker_1", "en-US"), "Speaker 1")
        self.assertEqual(diarization_module.speaker_label(None, "en-US"), "Unidentified voice")
        self.assertEqual(diarization_module.speaker_label("speaker_2", "es-ES"), "Persona 2")
        self.assertEqual(diarization_module.speaker_label(None, "es-ES"), "Voz sin identificar")
        self.assertEqual(diarization_module.speaker_label("speaker_1"), "Persona 1")

        aligned_en = diarization_module.align_words(
            [{"word": "Hello", "start": 0.1, "end": 0.4}],
            [[0.0, 1.0, "speaker_1"]],
            language="en-US",
        )
        self.assertEqual(aligned_en[0]["speaker_label"], "Speaker 1")

    def test_api_endpoints_english_language_and_tts_default_voices(self):
        client = TestClient(backend_app.app)

        # /api/suggest heuristic in English
        res = client.post("/api/suggest", json={
            "text": "How are you today?",
            "preferred_engine": "heuristic",
            "language": "en-US",
        })
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["direct_yes"], "Yes, of course.")
        self.assertTrue(any("thanks for asking" in s.lower() for s in body["suggestions"]))

        # /api/plan/generate heuristic storyboard in English
        with patch("backend.app.resolve_gemini_api_key", return_value=""), \
             patch("backend.engine.get_server_groq_api_key", return_value=""):
            plan_res = client.post("/api/plan/generate", json={
                "type": "storyboard",
                "recipient": "medico",
                "goal": "Check my headache",
                "language": "en-US",
            })
            self.assertEqual(plan_res.status_code, 200)
            self.assertEqual(plan_res.json()["stages"][0]["title"], "1. Greeting & Framing")

        # /api/tts default neural voice selects English voices when language=en-US
        class _FakeCommunicate:
            captured = []

            def __init__(self, text, voice, rate="+0%", pitch="+0Hz"):
                self.captured.append((text, voice))

            async def stream(self):
                yield {"type": "audio", "data": b"ID3fake-mp3-bytes"}

        fake_edge = MagicMock()
        fake_edge.Communicate = _FakeCommunicate
        with patch.object(backend_app, "edge_tts", fake_edge):
            _FakeCommunicate.captured.clear()
            r_en_m = client.post("/api/tts", json={"text": "Hello world", "language": "en-US", "grammatical_form": "masculine"})
            self.assertEqual(r_en_m.status_code, 200)
            self.assertEqual(_FakeCommunicate.captured[-1][1], "en-US-GuyNeural")

            r_en_f = client.post("/api/tts", json={"text": "Hello again", "language": "en-US", "grammatical_form": "feminine"})
            self.assertEqual(r_en_f.status_code, 200)
            self.assertEqual(_FakeCommunicate.captured[-1][1], "en-US-JennyNeural")

            r_es_default = client.post("/api/tts", json={"text": "Hola mundo"})
            self.assertEqual(r_es_default.status_code, 200)
            self.assertEqual(_FakeCommunicate.captured[-1][1], "es-ES-AlvaroNeural")

        # Vercel API mirror accepts language on Suggest and PlanGenerateRequest
        self.assertEqual(vercel_api.Suggest(text="Hi", language="en-US").language, "en-US")
        self.assertEqual(vercel_api.Suggest(text="Hola").language, "es-ES")
        self.assertEqual(vercel_api.PlanGenerateRequest(language="en-US").language, "en-US")
        self.assertEqual(vercel_api.PlanGenerateRequest().language, "es-ES")


if __name__ == "__main__":
    unittest.main()
