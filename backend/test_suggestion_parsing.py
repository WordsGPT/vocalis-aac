"""Regression tests: malformed Gemini suggestion JSON must never leak metadata into spoken replies."""
from backend import test_support  # noqa: F401  (must be first: isolates paths, blocks network)
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from backend.engine import clean_and_parse_responses  # noqa: E402
from backend.gemini_service import SUGGESTION_RESPONSE_SCHEMA  # noqa: E402

UNQUOTED = """{
  "should_suggest": true,
  "reason": "El interlocutor ha dado dos opciones de películas y pide la preferencia del usuario.",
  "direct_yes": "Me parece genial cualquiera de las dos.",
  "direct_no": "La verdad es que ninguna de esas me llama mucho hoy.",
  "suggestions": [
    Prefiero la de ciencia ficción, me apetece un montón ver una película espectacular.,
    Me tira más la comedia española, nos vamos a reír seguro.,
    ¿Cuál de las dos tiene mejores críticas de la gente?,
    ¿Y si miramos también los horarios de las sesiones antes de decidir?,
    ¡Qué ganas tenía de ir al cine este finde!,
    Déjame un segundo que lo piense.
  ],
  "topics": ["Cine"]
}"""

TRUNCATED_NO_COMMAS = """{
  "should_suggest": true,
  "reason": "El interlocutor ha dado dos opciones de cine y pide la preferencia de Carlos.",
  "direct_yes": "Me apetece cualquiera de las dos.",
  "direct_no": "Prefiero que elijáis vosotros esta vez.",
  "suggestions": [
    Prefiero la de ciencia ficción, me encantan las películas de ese género.
    La comedia española tiene muy buena pinta, podemos ver esa.
    ¿Cuál de las dos os apetece más a vosotros?
    Dame un segundo para mirar los horarios"""


class SuggestionParsingTests(unittest.TestCase):
    def assert_clean(self, parsed):
        for s in parsed["suggestions"]:
            self.assertNotIn("interlocutor", s.lower())
            self.assertNotIn("usuario", s.lower())
            self.assertFalse(s.endswith(","), s)
            self.assertFalse(s.endswith('"'), s)
            self.assertNotIn('",', s)

    def test_unquoted_array_items(self):
        parsed = clean_and_parse_responses(UNQUOTED, target_count=6, return_dict=True)
        self.assert_clean(parsed)
        self.assertEqual(parsed["suggestions"][1], "Me tira más la comedia española, nos vamos a reír seguro.")
        self.assertEqual(parsed["direct_yes"], "Me parece genial cualquiera de las dos.")
        self.assertEqual(parsed["direct_no"], "La verdad es que ninguna de esas me llama mucho hoy.")

    def test_truncated_unquoted_array(self):
        parsed = clean_and_parse_responses(TRUNCATED_NO_COMMAS, target_count=4, return_dict=True)
        self.assert_clean(parsed)
        self.assertEqual(parsed["suggestions"][0], "Prefiero la de ciencia ficción, me encantan las películas de ese género.")
        self.assertEqual(parsed["direct_yes"], "Me apetece cualquiera de las dos.")

    def test_schema_requires_all_fields(self):
        self.assertEqual(set(SUGGESTION_RESPONSE_SCHEMA["required"]),
                         {"should_suggest", "reason", "direct_yes", "direct_no", "suggestions", "topics"})


if __name__ == "__main__":
    unittest.main()
