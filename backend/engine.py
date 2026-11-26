import os
import json
import re
import time
import logging
import requests
from pathlib import Path
from typing import List, Optional, Dict, Any

logger = logging.getLogger("echo_flow_engine")
logging.basicConfig(level=logging.INFO)

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://localhost:11434")
DEFAULT_OLLAMA_MODEL = os.environ.get("OLLAMA_MODEL", "gemma3:4b")
GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions"
GROQ_API_KEY_FILE = Path(os.environ.get(
    "GROQ_API_KEY_FILE",
    Path(__file__).resolve().parents[2] / "qwen3-tts-runtime" / ".groq_api_key",
))
DEFAULT_GROQ_MODEL = "qwen/qwen3.8-27b"


def get_server_groq_api_key() -> str:
    key = os.environ.get("GROQ_API_KEY", "").strip()
    if key:
        return key
    try:
        return GROQ_API_KEY_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        return ""

def is_english_language(language: Optional[str]) -> bool:
    raw = (language or "").strip().lower().replace("_", "-")
    return raw == "en" or raw == "english" or raw.startswith("en-")


def grammatical_instruction(form: str, language: str = "es-ES") -> str:
    if is_english_language(language):
        return 'Use natural, everyday first-person English ("I", "me", "my").'
    if form == "feminine":
        return "Al describirme usa el femenino singular (estoy cansada, estoy segura). No cambies el género de otras personas."
    return "Al describirme usa el masculino singular (estoy cansado, estoy seguro). No cambies el género de otras personas."


_PERSONAL_ADJECTIVES = (
    "contento|enfadado|nervioso|tranquilo|sorprendido|aburrido|preocupado|emocionado|"
    "solo|cansado|mareado|seguro|ocupado|listo|encantado|agradecido|agotado|agobiado|"
    "preparado|acostumbrado|incómodo|incomodo|cómodo|comodo|enfermo|alérgico|alergico|"
    "celíaco|celiaco|vegetariano|vegano|satisfecho|orgulloso|aliviado|animado|motivado|"
    "ilusionado|frustrado|confundido|asustado|angustiado|relajado|despierto|dormido|"
    "sentado|tumbado|callado|atento|dispuesto|decidido|convencido|interesado|concentrado|"
    "distraído|distraido|bloqueado|saturado|intolerante"
)
_PERSONAL_VERBS = (
    r"estoy|me siento|no estoy|aún no estoy|aun no estoy|todavía no estoy|todavia no estoy|"
    r"ya estoy|me quedo|me encuentro|sigo|vine|llegué|llegue|soy|no soy|"
    r"descansar(?:\s+un\s+poco)?|^un poco|^muy|^bastante"
)
_PERSONAL_INTENSIFIERS = (
    r"muy|totalmente|un poco|bastante|demasiado|tan|más|mas|algo|súper|super|bien|medio|"
    r"completamente|realmente"
)
_PERSONAL_FORM_RE = re.compile(
    rf"(\b(?:{_PERSONAL_VERBS})\s+(?:(?:{_PERSONAL_INTENSIFIERS})\s+)?)({_PERSONAL_ADJECTIVES})\b",
    flags=re.IGNORECASE,
)
_PERSONAL_STANDALONE_RE = re.compile(
    rf"^(\s*)({_PERSONAL_ADJECTIVES})([.!?]?\s*)$",
    flags=re.IGNORECASE,
)


def _to_feminine_adj(word: str) -> str:
    if not word or not word.lower().endswith("o"):
        return word
    fem = word[:-1] + ("A" if word[-1].isupper() else "a")
    return fem


def personal_form(text: str, form: str, language: str = "es-ES") -> str:
    if is_english_language(language) or form != "feminine" or not text:
        return text
    adapted = _PERSONAL_FORM_RE.sub(lambda m: m.group(1) + _to_feminine_adj(m.group(2)), text)
    return _PERSONAL_STANDALONE_RE.sub(lambda m: m.group(1) + _to_feminine_adj(m.group(2)) + m.group(3), adapted)


HEURISTIC_TEMPLATES = [
    # Question patterns in Spanish (and English):
    {
        "patterns": [r"\bc[oó]mo est[aá]s\b", r"\bc[oó]mo va\b", r"\bc[oó]mo te sientes\b", r"\bhow are you\b", r"\bhow'?s it going\b"],
        "responses": [
            "¡Estoy bien, gracias por preguntar! ¿Y tú qué tal?",
            "Todo tranquilo hoy, llevando el día con calma.",
            "Un poco cansado hoy, pero todo bien.",
            "¿Cómo ha ido tu día hasta ahora?",
            "Con ganas de hacer cosas interesantes hoy.",
            "Necesito descansar un poco, la verdad."
        ]
    },
    {
        "patterns": [r"\bqu[eé] opinas\b", r"\bqu[eé] piensas\b", r"\btu opini[oó]n\b", r"\bwhat do you think\b"],
        "responses": [
            "¡Me parece una idea estupenda, adelante!",
            "Me parece bien, cuenta con mi apoyo.",
            "¿Podrías darme un poco más de detalles?",
            "¿Y si consideramos otra alternativa diferente?",
            "Tengo algunas dudas, ¿podríamos revisarlo?",
            "Aún no estoy seguro, déjame pensarlo un momento."
        ]
    },
    {
        "patterns": [r"\bcaf[eé]\b|\bt[eé]\b|\bbeber\b|\bbebida\b|\balmorzar\b|\bcomer\b|\bcomida\b|\bagua\b|\bcoffee\b|\bfood\b"],
        "responses": [
            "¡Qué rico suena, me apunto!",
            "Me apetece mucho, vamos cuando quieras.",
            "¿Qué sitios tienes en mente para ir?",
            "¿Prefieres que vayamos a un lugar tranquilo?",
            "Ahora mismo no tengo hambre, pero pide tú sin problema.",
            "Solo un poco de agua para mí, por favor."
        ]
    },
    {
        "patterns": [r"\blibre\b|\bdisponible\b|\btiempo\b|\bunirte\b|\bquedar\b|\bvamos\b|\bfree\b|\bmeet\b"],
        "responses": [
            "¡Sí, estoy totalmente libre! Me parece perfecto.",
            "Tengo tiempo libre, me viene genial.",
            "¿A qué hora tenías pensado que nos veamos?",
            "¿Podríamos dejarlo para un poco más tarde?",
            "Lo siento, ahora mismo estoy ocupado con algo.",
            "Te aviso en un rato en cuanto termine esto."
        ]
    },
    {
        "patterns": [r"\bayuda\b|\bechar una mano\b|\bnecesitas algo\b|\bhelp\b|\bassist\b"],
        "responses": [
            "¡Sí por favor, te agradecería mucho la ayuda!",
            "Cualquier apoyo me vendría estupendo ahora.",
            "¿Qué necesitas exactamente que hagamos?",
            "¿Podemos hacerlo con calma paso a paso?",
            "Estoy bien por ahora, ¡muchas gracias de todos modos!",
            "Dame un momento y te voy indicando cómo ayudarme."
        ]
    },
    {
        "patterns": [r"\bd[oó]nde\b|\blugar\b|\bsitio\b|\bwhere\b"],
        "responses": [
            "Cualquier sitio que prefieras me viene bien.",
            "En casa o en un lugar tranquilo me gusta más.",
            "¿Dónde te viene mejor a ti quedar?",
            "¿Hay algún sitio cerca que conozcas?",
            "Prefiero quedarme por aquí si no te importa.",
            "Vamos a donde digas, me adapto a lo que prefieras."
        ]
    },
    {
        "patterns": [r"\bgracias\b|\bmuchas gracias\b|\bagradezco\b|\bthanks\b|\bthank you\b"],
        "responses": [
            "¡De nada, ha sido un auténtico placer!",
            "¡Muchas gracias a ti también por todo!",
            "¿Hay algo más en lo que pueda colaborar?",
            "¡Para eso estamos, cuenta conmigo!",
            "No te preocupes por nada, no tiene importancia.",
            "Me alegro mucho de haber sido de ayuda."
        ]
    },
    {
        "patterns": [r"\bhola\b|\bbuenos d[ií]as\b|\bbuenas tardes\b|\bhello\b|\bhi\b"],
        "responses": [
            "¡Hola! Qué alegría verte, ¿cómo va todo?",
            "¡Hola! Me alegro mucho de saludarte.",
            "¿Qué tal ha ido tu semana hasta ahora?",
            "¡Buenas! Dame un segundo que estoy usando mi comunicador.",
            "Aquí andamos, con calma y buen ánimo.",
            "¿De qué te gustaría que habláramos hoy?"
        ]
    }
]

DEFAULT_FALLBACK = [
    "Entiendo lo que me dices.",
    "De acuerdo, me parece bien.",
    "¿Podrías contarme un poco más sobre eso?",
    "¿Y si buscamos otra opción diferente?",
    "Ahora mismo no estoy muy seguro, disculpa.",
    "Déjame pensarlo con calma un momento."
]

HEURISTIC_TEMPLATES_EN = [
    {
        "patterns": [r"\bhow are you\b", r"\bhow'?s it going\b", r"\bhow do you feel\b", r"\bc[oó]mo est[aá]s\b"],
        "responses": [
            "I'm doing well, thanks for asking! How about you?",
            "Things are calm today, taking it easy.",
            "A bit tired today, but doing okay overall.",
            "How has your day been going so far?",
            "I'm looking forward to doing something nice today.",
            "Honestly, I could use a little rest."
        ]
    },
    {
        "patterns": [r"\bwhat do you think\b", r"\byour opinion\b", r"\bthoughts\b", r"\bqu[eé] opinas\b"],
        "responses": [
            "That sounds like a great idea, let's go for it!",
            "Sounds good to me, you have my support.",
            "Could you give me a few more details?",
            "What if we consider a different option?",
            "I have a few doubts — could we look it over?",
            "I'm not sure yet, let me think about it for a moment."
        ]
    },
    {
        "patterns": [r"\bcoffee\b|\btea\b|\bdrink\b|\blunch\b|\beat\b|\bfood\b|\bwater\b|\bdinner\b|\bbreakfast\b"],
        "responses": [
            "That sounds delicious, count me in!",
            "I'd love to, whenever you're ready.",
            "What places did you have in mind?",
            "Would you prefer somewhere quiet?",
            "I'm not hungry right now, but go ahead and order.",
            "Just some water for me, please."
        ]
    },
    {
        "patterns": [r"\bfree\b|\bavailable\b|\btime\b|\bjoin\b|\bmeet\b|\blet'?s go\b"],
        "responses": [
            "Yes, I'm completely free! That works great.",
            "I have some free time, that's perfect.",
            "What time were you thinking of meeting?",
            "Could we push it a little bit later?",
            "Sorry, I'm busy with something right now.",
            "I'll let you know as soon as I finish this."
        ]
    },
    {
        "patterns": [r"\bhelp\b|\bassist\b|\bneed anything\b|\bhand\b"],
        "responses": [
            "Yes please, I would really appreciate the help!",
            "Any support right now would be wonderful.",
            "What exactly do you need us to do?",
            "Can we take it slowly, step by step?",
            "I'm fine for now, thank you so much anyway!",
            "Give me a second and I'll show you how to help."
        ]
    },
    {
        "patterns": [r"\bwhere\b|\bplace\b|\bspot\b|\blocation\b"],
        "responses": [
            "Wherever you prefer works for me.",
            "At home or somewhere quiet sounds best to me.",
            "Where is easiest for you to meet?",
            "Is there a nice spot nearby that you know?",
            "I'd rather stay around here if you don't mind.",
            "Let's go wherever you say, I'm flexible."
        ]
    },
    {
        "patterns": [r"\bthanks\b|\bthank you\b|\bappreciate\b"],
        "responses": [
            "You're welcome, it was my pleasure!",
            "Thank you too for everything!",
            "Is there anything else I can help with?",
            "Anytime, you can count on me!",
            "Don't worry about it at all, happy to help.",
            "I'm really glad I could help."
        ]
    },
    {
        "patterns": [r"\bhello\b|\bhi\b|\bhey\b|\bgood morning\b|\bgood afternoon\b|\bgood evening\b"],
        "responses": [
            "Hi! So great to see you, how's everything going?",
            "Hello! I'm really glad to talk with you.",
            "How has your week been so far?",
            "Hi there! Give me a second, I'm using my communicator.",
            "Doing well here, taking things easy.",
            "What would you like to talk about today?"
        ]
    }
]

DEFAULT_FALLBACK_EN = [
    "I understand what you're saying.",
    "Okay, that sounds good to me.",
    "Could you tell me a little more about that?",
    "What if we look for another option?",
    "I'm not quite sure right now, sorry.",
    "Let me think about it for a moment."
]

def generate_heuristic_responses(text: str, count: int = 6, mode: str = "reply", language: str = "es-ES") -> List[str]:
    """Pattern matching fallback when LLM is unavailable or offline."""
    if is_english_language(language):
        if mode == "speak":
            return [
                "I have an idea about that we could try.",
                "I wanted to share what I think about this.",
                "What if we approach it in a completely different way?",
                "I'd really like us to make a plan for that.",
                "Changing the subject a bit, I wanted to tell you something.",
                "How about we take the lead on this?"
            ][:count]
        lower = text.lower().strip()
        if not lower:
            return [
                "Hi! How are you doing today?",
                "One moment please, I'm using my communicator.",
                "It's so nice to see you!",
                "What would you like to talk about?",
                "I'm ready to chat whenever you are.",
                "Thank you for your patience with me."
            ][:count]
        for entry in HEURISTIC_TEMPLATES_EN:
            for pat in entry["patterns"]:
                if re.search(pat, lower):
                    return entry["responses"][:count]
        if lower.endswith("?"):
            return [
                "Yes, of course, go ahead!",
                "I think so, that sounds reasonable.",
                "Could you explain a little more?",
                "What if we look at it from another angle?",
                "I think I'd rather pass this time.",
                "I'm not sure yet, give me a moment."
            ][:count]
        return [
            "That sounds great!",
            "I completely agree with you.",
            "What happened next?",
            "Do you have any other ideas about this?",
            "Got it, thanks for letting me know.",
            "Sounds good, let's keep that in mind."
        ][:count]

    if mode == "speak":
        return [
            "Tengo una idea sobre eso que podríamos probar.",
            "Quería decirte lo que opino sobre este tema.",
            "¿Y si lo enfocamos de otra manera totalmente distinta?",
            "A mí me gustaría mucho que hiciéramos un plan con eso.",
            "Cambiando un poco de rumbo, quería comentarte algo.",
            "¿Qué te parecería si tomamos la iniciativa nosotros?"
        ][:count]
    lower = text.lower().strip()
    if not lower:
        return [
            "¡Hola! ¿Cómo estás hoy?",
            "Un momento, por favor, estoy usando mi comunicador.",
            "¡Qué alegría verte por aquí!",
            "¿De qué te gustaría que habláramos?",
            "Estoy listo para conversar cuando quieras.",
            "Gracias por tu paciencia conmigo."
        ][:count]
    
    for entry in HEURISTIC_TEMPLATES:
        for pat in entry["patterns"]:
            if re.search(pat, lower):
                return entry["responses"][:count]
    
    # Generic question vs statement in Spanish
    if lower.endswith("?") or lower.startswith("¿"):
        return [
            "¡Sí, por supuesto, adelante!",
            "Me parece que sí, suena razonable.",
            "¿Podrías explicarme un poco más?",
            "¿Y si lo miramos desde otro punto de vista?",
            "Creo que en esta ocasión preferiría no hacerlo.",
            "No lo tengo claro todavía, dame un momento."
        ][:count]
    else:
        return [
            "¡Me parece estupendo!",
            "Totalmente de acuerdo contigo.",
            "¿Qué más ocurrió después?",
            "¿Tienes alguna otra idea sobre esto?",
            "Entendido, muchas gracias por avisarme.",
            "Me parece bien, tomemos nota de ello."
        ][:count]

RESPONSE_SCHEMA = {
    "type": "object",
    "properties": {
        "suggestions": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Lista de opciones habladas en primera persona en español"
        }
    },
    "required": ["suggestions"]
}

def sanitize_sentence(text: Any, default: str) -> str:
    """Cleans punctuation, html tags, and filters out incomplete fragments."""
    if not text or not isinstance(text, str):
        return default
    t = text.replace('“', '"').replace('”', '"').replace('’', "'").replace('‘', "'")
    t = re.sub(r'<[^>]+>', '', t)  # remove html tags
    t = re.sub(r'\[.*?\]', '', t)  # remove brackets / placeholders
    t = t.strip().strip('"\'').strip()
    words = t.split()
    # Check if incomplete fragment
    if len(words) < 2 or len(t) < 4 or t.lower() in ["i", "yo", "yo quiero", "i want", "i am", "yes", "no", "ok", "null", "none"]:
        return default
    return t

def clean_and_parse_responses(
    raw_text: str,
    default_fallback: List[str] = DEFAULT_FALLBACK,
    target_count: int = 6,
    return_dict: bool = False
) -> Any:
    """Extracts up to target_count concise, complete response strings from LLM output.
    If return_dict is True, returns {'suggestions': [...], 'direct_yes': str, 'direct_no': str}."""
    if not raw_text:
        return None

    cleaned_raw = raw_text.replace('“', '"').replace('”', '"').replace('’', "'").replace('‘', "'")
    cleaned_raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned_raw.strip(), flags=re.IGNORECASE)
    cleaned_raw = re.sub(r",\s*([\]}])", r"\1", cleaned_raw)
    direct_yes = None
    direct_no = None

    # 1. First, try finding a JSON object (full string, balanced outer braces, then non-greedy)
    obj_candidates = []
    if cleaned_raw.startswith("{") and cleaned_raw.endswith("}"):
        obj_candidates.append(cleaned_raw)
    first_brace = cleaned_raw.find("{")
    last_brace = cleaned_raw.rfind("}")
    if first_brace != -1 and last_brace > first_brace:
        span = cleaned_raw[first_brace:last_brace + 1]
        if span not in obj_candidates:
            obj_candidates.append(span)
    match_obj = re.search(r'\{.*?\}', cleaned_raw, re.DOTALL)
    if match_obj and match_obj.group(0) not in obj_candidates:
        obj_candidates.append(match_obj.group(0))

    for candidate_json in obj_candidates:
        try:
            data = json.loads(candidate_json)
            if isinstance(data, dict):
                if "direct_yes" in data and isinstance(data["direct_yes"], str) and data["direct_yes"].strip():
                    direct_yes = data["direct_yes"].strip().strip('"\'')
                if "direct_no" in data and isinstance(data["direct_no"], str) and data["direct_no"].strip():
                    direct_no = data["direct_no"].strip().strip('"\'')

                # Check list keys like suggestions, responses, options, choices
                for key in ["suggestions", "responses", "options", "answers", "choices"]:
                    if key in data and isinstance(data[key], list) and len(data[key]) > 0:
                        items = [sanitize_sentence(x, "") for x in data[key] if str(x).strip()]
                        valid = list(dict.fromkeys(x for x in items if x))
                        if len(valid) >= 2:
                            for fb in default_fallback:
                                if len(valid) >= target_count:
                                    break
                                if fb not in valid:
                                    valid.append(fb)
                            res_list = valid[:target_count]
                            if return_dict:
                                return {"suggestions": res_list, "direct_yes": direct_yes, "direct_no": direct_no}
                            return res_list

                # Plain dict values or named stances
                valid_vals = []
                for k, val in data.items():
                    if k in ["direct_yes", "direct_no", "topics", "should_suggest", "reason"]:
                        continue
                    if isinstance(val, str) and val.strip():
                        s = sanitize_sentence(val, "")
                        if s and s not in valid_vals:
                            valid_vals.append(s)
                    elif isinstance(val, list):
                        for item in val:
                            s = sanitize_sentence(item, "")
                            if s and s not in valid_vals:
                                valid_vals.append(s)
                if len(valid_vals) >= 2:
                    for fb in default_fallback:
                        if len(valid_vals) >= target_count:
                            break
                        if fb not in valid_vals:
                            valid_vals.append(fb)
                    res_list = valid_vals[:target_count]
                    if return_dict:
                        return {"suggestions": res_list, "direct_yes": direct_yes, "direct_no": direct_no}
                    return res_list
        except Exception:
            continue

    # Recover scalar fields from malformed JSON (e.g. unquoted strings elsewhere in the object)
    if direct_yes is None:
        m = re.search(r'"direct_yes"\s*:\s*"([^"\n]+)"', cleaned_raw)
        if m and m.group(1).strip():
            direct_yes = m.group(1).strip()
    if direct_no is None:
        m = re.search(r'"direct_no"\s*:\s*"([^"\n]+)"', cleaned_raw)
        if m and m.group(1).strip():
            direct_no = m.group(1).strip()

    def _clean_item(line: str) -> str:
        item = line.strip()
        item = re.sub(r'^\s*(\d+[\.\)]|\-|\*)\s*', '', item)
        item = item.rstrip(',').strip().strip('"\'').strip().rstrip(',').strip()
        return sanitize_sentence(item, "")

    # 1b. Malformed object whose "suggestions" array holds unquoted lines: read that array only
    m_arr = re.search(r'"(?:suggestions|responses|options)"\s*:\s*\[(.*?)(?:\]|$)', cleaned_raw, re.DOTALL)
    if m_arr:
        body = m_arr.group(1)
        quoted = re.findall(r'"((?:[^"\\]|\\.)+)"', body)
        raw_items = quoted if len(quoted) >= 2 else body.split("\n")
        items = [_clean_item(x) for x in raw_items]
        valid = list(dict.fromkeys(x for x in items if x))
        if len(valid) >= 2:
            for fb in default_fallback:
                if len(valid) >= target_count:
                    break
                if fb not in valid:
                    valid.append(fb)
            res_list = valid[:target_count]
            if return_dict:
                return {"suggestions": res_list, "direct_yes": direct_yes, "direct_no": direct_no}
            return res_list

    # 2. Look for JSON array [ ... ] (balanced outer brackets first, then non-greedy)
    arr_candidates = []
    first_bracket = cleaned_raw.find("[")
    last_bracket = cleaned_raw.rfind("]")
    if first_bracket != -1 and last_bracket > first_bracket:
        arr_candidates.append(cleaned_raw[first_bracket:last_bracket + 1])
    match_arr = re.search(r'\[.*?\]', cleaned_raw, re.DOTALL)
    if match_arr and match_arr.group(0) not in arr_candidates:
        arr_candidates.append(match_arr.group(0))

    for arr_json in arr_candidates:
        try:
            data = json.loads(arr_json)
            if isinstance(data, list) and len(data) >= 2:
                items = [sanitize_sentence(x, "") for x in data if str(x).strip()]
                valid = list(dict.fromkeys(x for x in items if x))
                for fb in default_fallback:
                    if len(valid) >= target_count:
                        break
                    if fb not in valid:
                        valid.append(fb)
                res_list = valid[:target_count]
                if return_dict:
                    return {"suggestions": res_list, "direct_yes": direct_yes, "direct_no": direct_no}
                return res_list
        except Exception:
            continue

    # 3. Line-by-line fallback
    lines = cleaned_raw.strip().split("\n")
    cleaned_items = []
    for line in lines:
        # Never surface metadata fields (reasoning, flags, yes/no buttons, topics) as spoken replies
        if re.match(r'^\s*"(?:should_suggest|reason|direct_yes|direct_no|topics|engine)"\s*:', line):
            continue
        cleaned = re.sub(r'^\s*(\d+[\.\)]|\-|\*|"[a-zA-Z0-9_\-]+":)\s*', '', line).strip()
        cleaned = cleaned.rstrip(',').strip().strip('"\'').strip().rstrip(',').strip()
        s = sanitize_sentence(cleaned, "")
        if s and not s.startswith("{") and not s.startswith("[") and not s.endswith(":"):
            cleaned_items.append(s)

    if len(cleaned_items) >= 2:
        while len(cleaned_items) < target_count and len(cleaned_items) < len(default_fallback):
            cleaned_items.append(default_fallback[len(cleaned_items)])
        res_list = cleaned_items[:target_count]
        if return_dict:
            return {"suggestions": res_list, "direct_yes": direct_yes, "direct_no": direct_no}
        return res_list

    return None

def generate_responses_ollama(
    partner_text: str,
    history: Optional[List[Dict[str, str]]] = None,
    tone: str = "natural",
    count: int = 6,
    model: str = DEFAULT_OLLAMA_MODEL,
    grammatical_form: str = "masculine",
    language: str = "es-ES",
) -> Optional[List[str]]:
    """Calls local Ollama server with structured JSON schema for AAC responses."""
    is_en = is_english_language(language)
    if is_en:
        tone_instruction = {
            "casual": "Relaxed, informal, and very friendly replies.",
            "professional": "Polite, formal, and clear replies.",
            "concise": "Short and direct replies (3 to 6 words).",
            "warm": "Warm, enthusiastic, and empathetic replies."
        }.get(tone, "Natural, conversational, and direct replies.")

        prompt = f"""You are an augmentative and alternative communication (AAC) assistant in English for a non-speaking person in a live conversation.
Someone just said to them:
"{partner_text}"

Generate exactly {count} natural, varied, first-person spoken replies ALWAYS IN ENGLISH that they can tap to speak aloud.
Adapt the intents with common sense based on what was heard:
- Open-ended or factual question: answer directly, return the question politely, or add a detail (NEVER force "yes" or "no").
- Choice question: pick one option, pick the other, or suggest an alternative.
- Invitation or proposal: accept, accept with a condition, decline politely, or suggest another plan.
- Story or opinion: show empathy, support, curiosity, or validation.

Tone: {tone_instruction}
{grammatical_instruction(grammatical_form, language)}
Rules:
- Speak directly in the first person ("I", "me", "we").
- Every response MUST be a complete, natural sentence in English.
- Do not repeat redundant options.
- NEVER use brackets or placeholders like [topic].
- Ready to be spoken aloud immediately by a TTS voice."""
        schema = {
            "type": "object",
            "properties": {
                "suggestions": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "List of first-person spoken options in English"
                }
            },
            "required": ["suggestions"]
        }
        fallback = DEFAULT_FALLBACK_EN
    else:
        tone_instruction = {
            "casual": "Respuestas relajadas, informales y muy amigables.",
            "professional": "Respuestas educadas, formales y claras.",
            "concise": "Respuestas cortas y directas (3 a 6 palabras).",
            "warm": "Respuestas cálidas, entusiastas y empáticas."
        }.get(tone, "Respuestas naturales, conversacionales y directas.")

        prompt = f"""Eres un asistente comunicador aumentativo (AAC) en español de España (es-ES, castellano peninsular) para una persona que no puede hablar y se comunica en una conversación en vivo.
Alguien le acaba de decir:
"{partner_text}"

Genera exactamente {count} respuestas habladas naturales, variadas, en primera persona y SIEMPRE EN ESPAÑOL DE ESPAÑA (es-ES, castellano peninsular natural, evitando americanismos) que pueda pulsar para hablar en voz alta.
Adapta las intenciones con sentido común según lo escuchado:
- Si es una pregunta abierta o de datos: responde directamente con el dato, devuelve la pregunta amablemente, o añade un detalle (NUNCA fuerces "sí" o "no").
- Si es una elección: ofrece una opción, la otra o una alternativa.
- Si es una invitación o propuesta: aceptación, condición/matiz, declinación educada o alternativa.
- Si es una anécdota u opinión: empatía, apoyo, curiosidad por saber más o validación.

Tono: {tone_instruction}
{grammatical_instruction(grammatical_form, language)}
Reglas:
- Habla directamente en primera persona ("yo", "me", "nosotros").
- Cada respuesta DEBE ser una frase completa y natural en ESPAÑOL DE ESPAÑA (es-ES, castellano peninsular).
- Prohibido repetir opciones redundantes.
- NUNCA uses corchetes ni marcadores como [tema].
- Listas para ser reproducidas por un sintetizador de voz (TTS) de inmediato."""
        schema = RESPONSE_SCHEMA
        fallback = DEFAULT_FALLBACK

    try:
        resp = requests.post(
            f"{OLLAMA_URL}/api/generate",
            json={
                "model": model,
                "prompt": prompt,
                "stream": False,
                "format": schema,
                "options": {
                    "temperature": 0.6,
                    "top_p": 0.9,
                    "num_predict": 240
                }
            },
            timeout=8
        )
        if resp.status_code == 200:
            result = resp.json()
            raw = result.get("response", "")
            parsed = clean_and_parse_responses(raw, default_fallback=fallback, target_count=count)
            if parsed:
                return parsed
    except Exception as e:
        logger.warning(f"Ollama generation failed or timed out: {e}")
        
    return None

def generate_responses_gemini(
    partner_text: str,
    api_key: Optional[str] = None,
    tone: str = "natural",
    count: int = 6,
    grammatical_form: str = "masculine",
    mode: str = "reply",
    user_context: Optional[str] = None,
    focus_topic: Optional[str] = None,
    topic_context: Optional[str] = None,
    language: str = "es-ES",
) -> Optional[List[str]]:
    """Calls Gemini REST API with configured key."""
    from backend.gemini_service import resolve_gemini_api_key, DEFAULT_FLASH_MODEL
    key = (api_key or "").strip() or resolve_gemini_api_key()
    if not key:
        return None
    
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{DEFAULT_FLASH_MODEL}:generateContent"
    is_en = is_english_language(language)
    if is_en:
        topic_extra = f"\nFocus on returning to the topic '{focus_topic}'. Prior context: {topic_context}" if focus_topic else ""
        user_extra = (
            f"\nUser background memory (PASSIVE reference only: ignore completely unless explicitly asked or directly relevant to an immediate plan; NEVER shoehorn it in, max 1-2 options): {user_context.strip()[:1500]}"
            if user_context and user_context.strip()
            else ""
        )
        if mode == "speak":
            guidance = f"""SPEAK / LEAD CONVERSATION MODE:
Do not just react passively to what was said. Offer {count} options so the non-speaking person TAKES THE INITIATIVE, steers the conversation, proposes new plans or ideas, and expresses what they think or want to do based on the conversation.{topic_extra}{user_extra}"""
        else:
            guidance = f"""Adapt options intelligently to what was said:
- Open-ended or factual question: answer directly, return the question, or add nuance (without forcing "yes" or "no").
- Choice: choose one option, the other, or an alternative.
- Proposal: accept, add a condition, decline politely, or suggest another plan.
- Story or news: show empathy, support, or curiosity.{topic_extra}{user_extra}"""

        prompt = f"""You are an augmentative and alternative communication (AAC) assistant in English for a non-speaking person in a live conversation.
Someone just said to them:
"{partner_text}"

{grammatical_instruction(grammatical_form, language)}
Suggest exactly {count} diverse first-person spoken replies ALWAYS IN NATURAL ENGLISH.
{guidance}

Respond ONLY with a valid JSON array of {count} strings in English."""
        fallback = DEFAULT_FALLBACK_EN
    else:
        topic_extra = f"\nEnfoque en volver al tema '{focus_topic}'. Contexto previo: {topic_context}" if focus_topic else ""
        user_extra = (
            f"\nMemoria de fondo del usuario (SOLO consulta pasiva: ignórala por completo salvo que pregunten explícitamente por ese dato o afecte directamente a un plan inmediato; PROHIBIDO meterla con calzador y, si aplica, úsala en máximo 1-2 opciones): {user_context.strip()[:1500]}"
            if user_context and user_context.strip()
            else ""
        )
        if mode == "speak":
            guidance = f"""MODO HABLAR / DIRIGIR LA CONVERSACIÓN:
No te limites a contestar de forma reactiva a lo que dijeron. Ofrece {count} opciones para que la persona no verbal TOME LA INICIATIVA, dirija la conversación, proponga nuevos planes o ideas, y diga lo que piensa o quiere hacer basándose en lo hablado.{topic_extra}{user_extra}"""
        else:
            guidance = f"""Adapta las opciones inteligentemente a lo que se ha dicho:
- Si es pregunta abierta o de datos: responde directamente, devuelve la pregunta o añade un matiz (sin forzar "sí" o "no").
- Si es una elección: elige una opción, la otra o una alternativa.
- Si es una propuesta: acepta, matiza, declina educadamente o propón otro plan.
- Si es una anécdota o noticia: muestra empatía, apoyo o curiosidad.{topic_extra}{user_extra}"""

        prompt = f"""Eres un comunicador aumentativo (AAC) en español de España (es-ES, castellano peninsular) para una persona que no puede hablar y está conversando en vivo.
Le acaban de decir:
"{partner_text}"

{grammatical_instruction(grammatical_form, language)}
Sugiere exactamente {count} respuestas habladas diversas en primera persona SIEMPRE EN ESPAÑOL DE ESPAÑA (es-ES, castellano peninsular natural, evitando americanismos).
{guidance}

Responde ÚNICAMENTE con un array JSON válido de {count} cadenas de texto en español de España (es-ES)."""
        fallback = DEFAULT_FALLBACK

    try:
        payload = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.7
            }
        }
        res = requests.post(url, json=payload, headers={"x-goog-api-key": key}, timeout=20)
        if res.status_code == 200:
            data = res.json()
            text = data["candidates"][0]["content"]["parts"][0]["text"]
            parsed = clean_and_parse_responses(text, default_fallback=fallback, target_count=count)
            if parsed:
                return parsed
    except Exception as e:
        logger.warning(f"Gemini API request failed: {e}")
        
    return None

def generate_responses_groq(
    partner_text: str,
    api_key: Optional[str] = None,
    history: Optional[List[Dict[str, str]]] = None,
    tone: str = "natural",
    count: int = 6,
    model: str = DEFAULT_GROQ_MODEL,
    grammatical_form: str = "masculine",
    user_context: Optional[str] = None,
    mode: str = "reply",
    focus_topic: Optional[str] = None,
    topic_context: Optional[str] = None,
    language: str = "es-ES",
) -> Optional[List[str]]:
    """Calls Groq API for ultra-fast (100ms) high quality LLM inference."""
    key = (api_key or "").strip() or get_server_groq_api_key()
    if not key:
        return None

    is_en = is_english_language(language)
    if is_en:
        tone_instruction = {
            "casual": "Relaxed, informal, and friendly replies.",
            "professional": "Polite, formal, and clear replies.",
            "concise": "Very brief replies (3 to 6 words).",
            "warm": "Warm, empathetic, and affectionate replies."
        }.get(tone, "Natural, conversational, and direct replies.")

        user_info = ""
        if user_context and user_context.strip():
            user_info = f"""
USER BACKGROUND MEMORY (PASSIVE REFERENCE ONLY — DO NOT FORCE):
<user_context>
{user_context.strip()[:2000]}
</user_context>
STRICT RELEVANCE RULE:
- During greetings, weather, small talk, or the other person's topics, completely IGNORE <user_context> and DO NOT mention personal user facts.
- Use a fact from <user_context> ONLY if explicitly asked about it or if a practical condition directly affects the immediate plan (and in at most 1 or 2 options, never forced).
"""
        topic_extra = ""
        if focus_topic and focus_topic.strip():
            topic_extra = f"\nFOCUS ON RETURNING TO TOPIC: '{focus_topic}'. Prior context: {topic_context or 'Mentioned earlier in the conversation.'}\n"

        if mode == "speak":
            guidance = f"""ACTIVE MODE: SPEAK / LEAD CONVERSATION MODE.
The user activated SPEAK MODE. Suggestions MUST NOT be passive or purely reactive.
Instead, LEAD THE CONVERSATION and propose what the user WANTS TO SAY, PROPOSE, OR SHARE, building on what was discussed while taking initiative:
1. LEAD & PROPOSE: Introduce new topics, plans, or next steps connected to the conversation.
2. EXPRESS PERSONAL THOUGHTS: Share opinions, convictions, or desires assertively.
3. LEADING QUESTIONS: Ask questions that guide the conversation toward action or a new direction.
4. CONNECT WITHOUT BEING PASSIVE: Build on what was heard while taking the lead.{topic_extra}"""
        else:
            guidance = f"""SMART ADAPTATION BY MESSAGE TYPE:
1. OPEN OR FACTUAL QUESTIONS (e.g. "What's your name?", "Where do you live?", "How are you?"):
   - Offer direct, natural answers focused on what was asked, plus returning the question politely or adding a related detail.
   - NEVER force "Yes", "No", or defensive replies.
2. CHOICE QUESTIONS (e.g. "Pizza or burgers?", "Movie or walk?"):
   - Offer choosing option A, option B, proposing an alternative, or letting the other person decide.
3. PROPOSALS, INVITATIONS, OR YES/NO QUESTIONS (e.g. "Want some coffee?", "Shall we go to the park?"):
   - Offer enthusiastic acceptance, conditional acceptance, polite decline, or counter-proposal.
4. STORIES, OPINIONS, OR NEWS:
   - Offer empathy, support, curiosity, validation, or a related thought.
5. GREETINGS OR PLEASANTRIES:
   - Offer warm greetings, returned greetings, thanks, or casual remarks.{topic_extra}"""

        system_prompt = f"""You are the suggestion engine of an augmentative and alternative communication (AAC) app for a non-speaking person in a live conversation.
In the message history:
- 'user' represents what the conversation partner said aloud.
- 'assistant' represents what the non-speaking user previously chose to speak aloud.
{user_info}
The partner just said the latest message.
The communicator UI has two dedicated fixed buttons for direct Yes and No replies: 'direct_yes' and 'direct_no'.
Therefore, the {count} main options in 'suggestions' MUST NOT be a plain yes or no; they must be richer and more varied (nuances, counter-proposals, follow-up questions, comments, or alternatives).

{guidance}

Tone: {tone_instruction}
{grammatical_instruction(grammatical_form, language)}
Strict rules:
- Generate exactly {count} first-person replies in 'suggestions', ALWAYS IN NATURAL, EVERYDAY ENGLISH.
- None of the options in 'suggestions' may be a plain yes or no.
- Generate 'direct_yes' with a short, natural contextual affirmative reply (e.g. "Yes, that sounds great", "Yes, I'd love to").
- Generate 'direct_no' with a short, polite contextual negative reply (e.g. "No, I'd rather not right now", "No thanks, maybe another time").
- Each option in 'suggestions' must represent a distinct conversational intent (agreement, nuance, curiosity, alternative, or empathy).
- Use facts from <user_context> ONLY when explicitly asked or directly relevant to the immediate plan; otherwise DO NOT mention them.
- Complete, natural sentences ready for TTS.
- Do not repeat the same idea or generate redundant questions.
- No labels, explanations, numbering, or placeholders like [name].
Return ONLY a JSON object with keys "direct_yes", "direct_no", and "suggestions"."""
        default_speaker_label = "Speaker"
        fallback = DEFAULT_FALLBACK_EN
    else:
        tone_instruction = {
            "casual": "Respuestas relajadas, informales y amigables.",
            "professional": "Respuestas educadas, formales y claras.",
            "concise": "Respuestas muy breves (3 a 6 palabras).",
            "warm": "Respuestas cálidas, empáticas y afectuosas."
        }.get(tone, "Respuestas naturales, conversacionales y directas.")

        user_info = ""
        if user_context and user_context.strip():
            user_info = f"""
MEMORIA DE FONDO DEL USUARIO (SOLO DE CONSULTA PASIVA — NO FORZAR):
<contexto_usuario>
{user_context.strip()[:2000]}
</contexto_usuario>
REGLA DE RELEVANCIA ESTRICTA:
- En saludos, el tiempo, charla general o temas del interlocutor, IGNORA por completo <contexto_usuario> y NO menciones datos personales del usuario.
- Usa un dato de <contexto_usuario> SOLO si preguntan explícitamente por él o si una condición práctica afecta directamente al plan actual (y en máximo 1 o 2 opciones, nunca con calzador).
"""
        topic_extra = ""
        if focus_topic and focus_topic.strip():
            topic_extra = f"\nENFOQUE EN RETOMAR EL TEMA: '{focus_topic}'. Contexto previo: {topic_context or 'Mencionado antes en la conversación.'}\n"

        if mode == "speak":
            guidance = f"""MODO ACTIVO: MODO HABLAR / DIRIGIR LA CONVERSACIÓN.
El usuario ha activado el MODO HABLAR. En este modo, las sugerencias NO DEBEN SER REACTIVAS NI LIMITARSE A RESPONDER pasivamente a lo que acaban de decir.
En su lugar, deben DIRIGIR LA CONVERSACIÓN y proponer lo que el usuario QUIERE DECIR, PROPONER O CONTAR, basándose en lo hablado pero tomando la iniciativa y llevando el rumbo del diálogo:
1. DIRIGIR Y PROPONER: Plantear nuevos temas, planes o siguientes pasos relacionados con lo hablado.
2. EXPRESAR LO QUE QUIERE DECIR: Compartir opiniones propias, convicciones o deseos sobre el tema actual de forma asertiva.
3. PREGUNTAS DE LIDERAZGO: Preguntas que orientan al interlocutor hacia una acción o nuevo rumbo.
4. CONECTAR CON LO DICHO: Construye sobre lo escuchado sin ser pasivo.{topic_extra}"""
        else:
            guidance = f"""ADAPTACIÓN INTELIGENTE SEGÚN EL TIPO DE MENSAJE:
1. PREGUNTAS ABIERTAS O DE DATOS (ej. "¿Cómo te llamas?", "¿Dónde vives?", "¿Qué tal estás?", "¿Qué hora es?", "¿A qué te dedicas?"):
   - Ofrece respuestas directas, naturales y centradas en lo que acaban de preguntar.
   - Ofrece variedad de intenciones útiles: respuesta directa cordial, respuesta que devuelve la pregunta amablemente ("¿Y tú cómo te llamas?"), añadir un detalle relacionado agradable, o preguntar un detalle afín.
   - NUNCA fuerces "Sí", "No" ni respuestas defensivas o cortantes como "No te lo digo".
2. PREGUNTAS DE ELECCIÓN (ej. "¿Pizza o hamburguesa?", "¿Cine o paseo?"):
   - Ofrece elegir una opción, elegir la otra, proponer una alternativa diferente, o dejar que elija la otra persona ("Lo que tú prefieras", "Me da igual, tú mandas").
3. PROPUESTAS, INVITACIONES O PREGUNTAS DE SÍ/NO (ej. "¿Quieres un café?", "¿Vamos al parque?", "¿Tienes hambre?"):
   - Ofrece aceptación positiva, aceptación con condición o matiz ("sí, pero solo un rato"), declinación educada, o contrapropuesta.
4. HISTORIAS, OPINIONES O NOTICIAS (ej. "He tenido un mal día", "Mira lo que compré", "Mi abuela está enferma"):
   - Ofrece empatía, apoyo, curiosidad por saber más, validación o una opinión/experiencia afín.
5. SALUDOS O CORDIALIDAD (ej. "¡Hola!", "¿Qué tal?", "Muchas gracias"):
   - Ofrece saludos cálidos, devoluciones de saludo, agradecimiento o comentarios casuales según el estado de ánimo.{topic_extra}"""

        system_prompt = f"""Eres el sistema de sugerencias de un comunicador aumentativo (AAC) para una persona no verbal en una conversación real en vivo.
En el historial de mensajes:
- 'user' representa lo que dijo el interlocutor en voz alta.
- 'assistant' representa lo que la persona no verbal eligió previamente decir en voz alta.
{user_info}
El interlocutor acaba de decir el último mensaje.
La interfaz del comunicador cuenta con dos botones fijos dedicados para respuestas directas de Sí y No: 'direct_yes' y 'direct_no'.
Por tanto, las {count} opciones principales en 'suggestions' NO deben ser un simple sí o no; deben ser más ricas, variadas y diversas (matices, contrapropuestas, preguntas de vuelta, comentarios o alternativas).

{guidance}

Tono: {tone_instruction}
{grammatical_instruction(grammatical_form, language)}
Reglas estrictas:
- Genera exactamente {count} respuestas en 'suggestions' en primera persona, en ESPAÑOL DE ESPAÑA (es-ES, castellano peninsular natural y fluido: usa vocabulario y giros de España como «vale», «genial», «apetece», «móvil», «ordenador», «coche», «zumo», y «vosotros» en plural cercano; evita americanismos como «ahorita», «platicar», «celular», «computadora» o «carro»).
- Ninguna de las opciones en 'suggestions' debe ser un simple sí o no.
- Genera 'direct_yes' con una respuesta afirmativa directa contextualizada a lo que acaban de decir (ej: "Sí, me parece perfecto", "Sí, me encantaría").
- Genera 'direct_no' con una respuesta negativa directa contextualizada a lo que acaban de decir (ej: "No, prefiero no hacerlo ahora", "No, no me apetece, gracias").
- Cada opción en 'suggestions' debe tener una postura conversacional distinta (afinidad, matiz, curiosidad, alternativa o empatía), adaptada con sentido común al tema.
- Usa datos de <contexto_usuario> SOLO cuando pregunten directamente por ellos o afecten de lleno al plan actual; en cualquier otro turno está PROHIBIDO mencionarlos o meterlos con calzador.
- Frases completas, naturales y listas para voz artificial.
- Prohibido repetir la misma idea con palabras similares o generar múltiples preguntas redundantes.
- No incluyas etiquetas, explicaciones, numeración ni texto como "opción 1".
Devuelve exclusivamente un objeto JSON con las claves "direct_yes", "direct_no" y "suggestions"."""
        default_speaker_label = "Interlocutor"
        fallback = DEFAULT_FALLBACK

    messages = [{"role": "system", "content": system_prompt}]

    # Include recent dialogue history (both what was heard and what was spoken)
    if history:
        for msg in history[-8:]:
            sender = (msg.get("role") or msg.get("sender") or "").lower()
            content = (msg.get("content") or msg.get("text") or "").strip()
            if not content:
                continue
            
            # Partner is 'user', AAC mute user is 'assistant'
            if sender in ["partner", "them", "other", "speaker"]:
                label = msg.get("speaker_label") or default_speaker_label
                messages.append({"role": "user", "content": f"{label}: {content}"})
            else:
                messages.append({"role": "assistant", "content": content})

    # Append current partner statement if not already the last message
    if not (messages and messages[-1]["role"] == "user" and messages[-1]["content"] == partner_text):
        messages.append({
            "role": "user",
            "content": partner_text
        })

    headers = {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json"
    }

    # Attempt Groq twice with fallback models before giving up
    candidate_models = [model, "openai/gpt-oss-20b"]
    for attempt, curr_model in enumerate(candidate_models, start=1):
        payload = {
            "model": curr_model,
            "messages": messages,
            "response_format": {"type": "json_object"},
            "temperature": 0.6
        }

        try:
            res = requests.post(GROQ_API_URL, headers=headers, json=payload, timeout=6)
            if res.status_code == 200:
                data = res.json()
                content = data["choices"][0]["message"]["content"]
                parsed = clean_and_parse_responses(content, default_fallback=fallback, target_count=count, return_dict=True)
                if parsed and parsed.get("suggestions"):
                    if attempt > 1:
                        logger.info(f"Groq succeeded on retry attempt {attempt} using {curr_model}")
                    return parsed
            else:
                logger.warning(f"Groq attempt {attempt} ({curr_model}) error: {res.status_code} {res.text[:100]}")
        except Exception as e:
            logger.warning(f"Groq attempt {attempt} ({curr_model}) failed: {e}")

        # Brief pause before second attempt
        if attempt < len(candidate_models):
            time.sleep(0.2)

    return None

def get_smart_suggestions(
    partner_text: str,
    history: Optional[List[Dict[str, str]]] = None,
    tone: str = "natural",
    count: int = 6,
    gemini_api_key: Optional[str] = None,
    groq_api_key: Optional[str] = None,
    preferred_engine: str = "gemini",
    grammatical_form: str = "masculine",
    user_context: Optional[str] = None,
    mode: str = "reply",
    focus_topic: Optional[str] = None,
    topic_context: Optional[str] = None,
    language: str = "es-ES",
) -> Dict[str, Any]:
    """
    Returns up to `count` (default 6) smart responses using the best available engine.
    Order of preference:
    1. Gemini (Default / Primary with Google API key)
    2. Groq (ultra fast 100ms inference fallback)
    3. Ollama (local Gemma 3)
    4. Heuristic (0ms offline fallback)
    """
    target_count = max(3, min(count, 8))
    partner_text = (partner_text or "").strip()
    is_en = is_english_language(language)
    default_yes = "Yes, that sounds good." if is_en else "Sí, me parece bien."
    default_no = "No, not right now." if is_en else "No, ahora mismo no."
    default_yes_short = "Yes, of course." if is_en else "Sí, por supuesto."
    default_no_short = "No, thanks." if is_en else "No, gracias."

    if not partner_text:
        if is_en:
            if mode == "speak":
                presets = [
                    "I have an idea about this that we could try.",
                    "I wanted to share what I think about this topic.",
                    "What if we approach it in a completely different way?",
                    "I'd really like us to make a plan for that.",
                    "Changing direction a bit, I wanted to mention something.",
                    "How about we take the initiative on this?"
                ]
            else:
                presets = [
                    "Hi! How are you doing today?",
                    "I completely agree, that sounds good.",
                    "Could you tell me a little more about that?",
                    "What if we look for a different option?",
                    "I can't this time, thank you though.",
                    "Give me a moment to think it over."
                ]
        elif mode == "speak":
            presets = [
                "Tengo una propuesta sobre esto que podríamos probar.",
                "Quería decirte lo que opino sobre este tema.",
                "¿Y si lo enfocamos de otra manera totalmente distinta?",
                "A mí me gustaría mucho que hiciéramos un plan con eso.",
                "Cambiando un poco de rumbo, quería comentarte algo.",
                "¿Qué te parecería si tomamos la iniciativa nosotros?"
            ]
        else:
            presets = [
                "¡Hola! ¿Cómo estás hoy?",
                "Estoy totalmente de acuerdo, me parece bien.",
                "¿Podrías contarme un poco más sobre eso?",
                "¿Y si buscamos otra opción diferente?",
                "No puedo en esta ocasión, muchas gracias.",
                "Dame un momento para pensarlo con calma."
            ]
        return {
            "suggestions": presets[:target_count],
            "direct_yes": default_yes,
            "direct_no": default_no,
            "engine": "preset"
        }

    # 1. Try Gemini (Default / Primary)
    if preferred_engine in ["gemini", "auto"]:
        responses = generate_responses_gemini(
            partner_text, gemini_api_key, tone,
            count=target_count, grammatical_form=grammatical_form,
            mode=mode, user_context=user_context,
            focus_topic=focus_topic, topic_context=topic_context,
            language=language,
        )
        if responses:
            return {
                "suggestions": [personal_form(text, grammatical_form, language) for text in responses],
                "direct_yes": default_yes_short,
                "direct_no": default_no_short,
                "engine": "gemini"
            }

    # 2. Try Groq (Fallback or if explicitly requested)
    if preferred_engine in ["groq", "auto", "gemini"]:
        res_data = generate_responses_groq(
            partner_text, groq_api_key, history, tone,
            count=target_count, grammatical_form=grammatical_form,
            user_context=user_context, mode=mode,
            focus_topic=focus_topic, topic_context=topic_context,
            language=language,
        )
        if res_data:
            suggestions = [personal_form(text, grammatical_form, language) for text in res_data.get("suggestions", [])]
            direct_yes = personal_form(res_data.get("direct_yes") or default_yes, grammatical_form, language)
            direct_no = personal_form(res_data.get("direct_no") or default_no, grammatical_form, language)
            return {
                "suggestions": suggestions,
                "direct_yes": direct_yes,
                "direct_no": direct_no,
                "engine": "groq"
            }

    # 3. Try Ollama (local gemma3)
    if preferred_engine in ["auto", "ollama"]:
        responses = generate_responses_ollama(
            partner_text, history, tone, count=target_count,
            grammatical_form=grammatical_form, language=language,
        )
        if responses:
            return {
                "suggestions": [personal_form(text, grammatical_form, language) for text in responses],
                "direct_yes": default_yes_short,
                "direct_no": default_no_short,
                "engine": "ollama"
            }

    # 4. Instant heuristic fallback
    responses = generate_heuristic_responses(partner_text, count=target_count, mode=mode, language=language)
    return {
        "suggestions": [personal_form(text, grammatical_form, language) for text in responses],
        "direct_yes": default_yes_short,
        "direct_no": default_no_short,
        "engine": "heuristic"
    }


RECIPIENT_DESCRIPTIONS = {
    "medico": "Médico, enfermero/a o personal sanitario en una consulta clínica.",
    "familia": "Miembro cercano de la familia, pareja o conviviente en casa.",
    "amigo": "Amigo/a o compañero/a en un ambiente social y distendido.",
    "tienda": "Dependiente, camarero/a o personal de atención al público en comercio o servicios.",
    "trabajo": "Profesor/a, tutor/a, jefe o compañero de trabajo en un entorno formal.",
    "general": "Cualquier persona en una conversación cotidiana."
}

RECIPIENT_DESCRIPTIONS_EN = {
    "medico": "Doctor, nurse, or healthcare professional during a clinical appointment.",
    "familia": "Close family member, partner, or household member at home.",
    "amigo": "Friend or companion in a relaxed social setting.",
    "tienda": "Shop assistant, server, or customer service staff.",
    "trabajo": "Teacher, tutor, manager, or coworker in a formal setting.",
    "general": "Anyone in an everyday conversation."
}


def generate_plan_continuations(
    recipient: str = "general",
    pictograms: Optional[List[str]] = None,
    tone: str = "natural",
    grammatical_form: str = "masculine",
    user_context: Optional[str] = None,
    count: int = 5,
    groq_api_key: Optional[str] = None,
    language: str = "es-ES",
) -> Dict[str, Any]:
    """Generates natural sentence continuations expanding selected pictograms for a specific recipient."""
    is_en = is_english_language(language)
    recipient_key = (recipient or "general").lower()
    desc_map = RECIPIENT_DESCRIPTIONS_EN if is_en else RECIPIENT_DESCRIPTIONS
    recipient_desc = desc_map.get(recipient_key, desc_map["general"])
    picto_list = [p.strip() for p in (pictograms or []) if p and p.strip()]
    picto_str = ", ".join(picto_list) if picto_list else ("general conversation" if is_en else "conversación general")

    target_count = max(3, min(count, 8))
    key = (groq_api_key or "").strip() or get_server_groq_api_key()

    if key:
        user_info = ""
        if user_context and user_context.strip():
            if is_en:
                user_info = f"\nUSER BACKGROUND MEMORY (use ONLY if directly relevant to the recipient and chosen pictograms; ignore the rest and never force it):\n\"\"\"\n{user_context.strip()[:1500]}\n\"\"\"\n"
            else:
                user_info = f"\nMEMORIA DE FONDO DEL USUARIO (úsala SOLO si algún dato es directamente pertinente para el destinatario y los pictogramas elegidos; ignora el resto sin meterlo con calzador):\n\"\"\"\n{user_context.strip()[:1500]}\n\"\"\"\n"

        if is_en:
            prompt = f"""You are the advance planning engine of an augmentative and alternative communication (AAC) app for a person with motor or speech difficulties.
The user cannot easily type, so they plan what they want to say by selecting:
- Recipient: {recipient_desc}
- Ideas / concepts selected via pictograms: {picto_str}
{user_info}
Generate {target_count} complete, first-person sentences ready to be spoken aloud by a TTS voice.
Each sentence must naturally and respectfully develop those ideas for the chosen recipient.
{grammatical_instruction(grammatical_form, language)}
Tone: {tone}
Rules:
- Complete, natural, expressive sentences ALWAYS IN ENGLISH.
- Each option should offer a different nuance or intent (e.g., question, detailed statement, polite request, proposal).
- Do not use numbering or bullet points in the strings.
Return ONLY a JSON object: {{"suggestions": ["sentence 1", "sentence 2", ...]}}"""
        else:
            prompt = f"""Eres el motor de planificación anticipada de un comunicador aumentativo (AAC) para una persona con dificultades motoras o del habla.
El usuario no puede escribir fácilmente con teclado, por lo que planifica lo que quiere decir seleccionando:
- Destinatario: {recipient_desc}
- Ideas / conceptos elegidos mediante pictogramas: {picto_str}
{user_info}
Genera {target_count} frases completas, en primera persona, listas para ser habladas con voz artificial.
Cada frase debe desarrollar de forma natural y respetuosa esas ideas en el contexto del destinatario.
{grammatical_instruction(grammatical_form, language)}
Tono: {tone}
Reglas:
- Frases completas, naturales, expresivas y en ESPAÑOL DE ESPAÑA (es-ES, castellano peninsular natural, evitando americanismos).
- Cada opción debe ofrecer un matiz o intención diferente (ej. pregunta, afirmación con detalle, petición de ayuda, propuesta).
- No uses numeración ni viñetas en los textos.
Devuelve EXCLUSIVAMENTE un objeto JSON: {{"suggestions": ["frase 1", "frase 2", ...]}}"""

        try:
            res = requests.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json={
                    "model": DEFAULT_GROQ_MODEL,
                    "messages": [{"role": "system", "content": prompt}],
                    "response_format": {"type": "json_object"},
                    "temperature": 0.65,
                    "max_tokens": 600,
                },
                timeout=3.5,
            )
            if res.status_code == 200:
                data = res.json()
                raw = json.loads(data["choices"][0]["message"]["content"])
                suggestions = raw.get("suggestions", [])
                if isinstance(suggestions, list) and len(suggestions) > 0:
                    clean = [personal_form(str(s).strip(), grammatical_form, language) for s in suggestions if s][:target_count]
                    if clean:
                        return {"suggestions": clean, "engine": "groq", "recipient": recipient_key}
        except Exception as e:
            logger.warning(f"Groq plan continuations error: {e}")

    # Rich heuristic fallback
    heuristics = []
    p_lower = picto_str.lower()
    has_dolor = any(w in p_lower for w in ["dolor", "mal", "cansado", "salud", "pain", "hurt", "tired", "sick", "discomfort", "head", "stomach", "back"])
    has_medicina = any(w in p_lower for w in ["medicina", "pastilla", "receta", "duda", "medicine", "medication", "pill", "prescription", "doctor"])
    has_necesidad = any(w in p_lower for w in ["necesito", "quiero", "ayuda", "favor", "need", "want", "help", "please", "rest"])
    has_comida = any(w in p_lower for w in ["comida", "agua", "beber", "comer", "cena", "food", "water", "drink", "eat", "dinner", "lunch"])

    if is_en:
        if recipient_key == "medico":
            if has_dolor:
                heuristics.extend([
                    "I've been having pain and discomfort in this area for a few days.",
                    "The pain gets worse at night and makes it hard for me to rest.",
                    "Could you check what might be causing this pain?",
                    "My current medication doesn't seem to be relieving the discomfort.",
                    "I'd like to know what test or treatment you recommend."
                ])
            elif has_medicina:
                heuristics.extend([
                    "I wanted to ask if we can adjust the schedule or dose of my medication.",
                    "I think one of the pills is causing me some discomfort.",
                    "Could you renew my prescription for next month?",
                    "I have some questions about how to take this treatment properly."
                ])
            else:
                heuristics.extend([
                    f"I wanted to ask about {picto_str} and hear your medical opinion.",
                    "I prepared these notes with my communicator to explain my situation.",
                    "I'd like to know what steps you recommend I follow from here.",
                    "I have a few questions about my progress and well-being."
                ])
        elif recipient_key == "familia":
            if has_necesidad:
                heuristics.extend([
                    "Could you help me with something when you have a free moment?",
                    "I need to rest quietly at home for a bit, please.",
                    "I wanted to talk with you about how to organize things today.",
                    "I really appreciate your patience and support."
                ])
            elif has_comida:
                heuristics.extend([
                    "I'd like something light to eat and some fresh water.",
                    "What do we have planned for food today?",
                    "I'd like to help pick what we're having for dinner together."
                ])
            else:
                heuristics.extend([
                    f"I wanted to talk to you about {picto_str}.",
                    "I'm really looking forward to spending a relaxed time together.",
                    "Can we plan something together for this weekend?",
                    "I feel like having a nice chat with you today."
                ])
        elif recipient_key == "amigo":
            heuristics.extend([
                f"Hey! I wanted to tell you something about {picto_str}.",
                "Would you like to hang out and chat for a while?",
                "I've really been wanting to catch up and hear how you're doing.",
                "Great idea! I'm so glad we're talking today.",
                "Give me a second to put together what I want to say."
            ])
        elif recipient_key == "tienda":
            heuristics.extend([
                f"Hello. I'd like to ask for information about {picto_str}.",
                "Could you tell me how much this costs, please?",
                "Do you have another size or a different option available?",
                "I'll pay by card, thank you very much for your help."
            ])
        elif recipient_key == "trabajo":
            heuristics.extend([
                f"Hello. I prepared these points about {picto_str} to go over together.",
                "I wanted to check on this question to coordinate better with the team.",
                "Thank you for your time and attention during this meeting.",
                "Could we agree on the next step for this project?"
            ])
        else:
            heuristics.extend([
                f"I want to talk about something important regarding {picto_str}.",
                "I use this communicator to speak — thank you for your patience.",
                "Can we talk about this calmly for a moment?",
                "That sounds interesting and I'd like to take part.",
                "I have a question I'd like to ask you."
            ])
        return {"suggestions": heuristics[:target_count], "engine": "heuristic", "recipient": recipient_key}

    if recipient_key == "medico":
        if has_dolor:
            heuristics.extend([
                "Tengo dolor y molestias en esta zona desde hace unos días.",
                "El dolor aumenta por las noches y no me deja descansar bien.",
                "¿Podría comprobar de dónde puede venir este dolor?",
                "La medicación actual no parece aliviar la molestia.",
                "Quisiera saber qué prueba o tratamiento me recomienda hacer."
            ])
        elif has_medicina:
            heuristics.extend([
                "Quería consultar si puedo ajustar el horario o la dosis de la medicación.",
                "Creo que una de las pastillas me provoca algo de malestar.",
                "¿Podría renovar mi receta para el próximo mes?",
                "Tengo dudas sobre cómo tomar este tratamiento correctamente."
            ])
        else:
            heuristics.extend([
                f"Quería consultar sobre {picto_str} y saber su valoración.",
                "He preparado estas notas con mi comunicador para explicarle mi situación.",
                "Me gustaría saber qué pautas me aconseja seguir a partir de ahora.",
                "Tengo algunas preguntas sobre mi evolución y bienestar."
            ])
    elif recipient_key == "familia":
        if has_necesidad:
            heuristics.extend([
                "¿Podéis ayudarme con una cosa cuando tengáis un momento libre?",
                "Necesito descansar un poco tranquilo en casa, por favor.",
                "Quería hablar con vosotros sobre cómo organizar mejor las cosas hoy.",
                "Agradezco mucho vuestra paciencia y apoyo."
            ])
        elif has_comida:
            heuristics.extend([
                "Me apetece comer algo ligero y beber agua fresca.",
                "¿Qué tenemos planeado para la comida hoy?",
                "Me gustaría elegir lo que vamos a cenar juntos."
            ])
        else:
            heuristics.extend([
                f"Quería comentaros algo sobre {picto_str}.",
                "Me hace mucha ilusión pasar un rato tranquilo en familia.",
                "¿Podemos planear algo juntos para este fin de semana?",
                "Hoy me siento con ganas de charlar un poco con vosotros."
            ])
    elif recipient_key == "amigo":
        heuristics.extend([
            f"¡Hola! Quería contarte algo sobre {picto_str} que me pasó.",
            "¿Te apetece que quedemos un rato a tomar algo y charlar?",
            "Me apetecía mucho saber cómo te van las cosas últimamente.",
            "¡Qué buena idea! Me alegro mucho de hablar contigo hoy.",
            "Dame un segundo para preparar lo que quiero decirte."
        ])
    elif recipient_key == "tienda":
        heuristics.extend([
            f"Buenos días. Quisiera pedir información sobre {picto_str}.",
            "¿Podría decirme cuánto cuesta esto, por favor?",
            "¿Tiene otra talla o una opción diferente disponible?",
            "Voy a pagar con tarjeta, muchas gracias por su ayuda."
        ])
    elif recipient_key == "trabajo":
        heuristics.extend([
            f"Buenos días. He preparado estos puntos sobre {picto_str} para revisarlos.",
            "Quería consultar esta duda para coordinarme mejor con el equipo.",
            "Agradezco su atención y el tiempo dedicado a esta reunión.",
            "¿Podríamos acordar el siguiente paso para este proyecto?"
        ])
    else:
        heuristics.extend([
            f"Quiero comentar algo importante sobre {picto_str}.",
            "Uso este comunicador para hablar, gracias por tu paciencia.",
            "¿Podemos hablar de esto con calma un momento?",
            "Me parece una propuesta interesante y quiero participar.",
            "Tengo una pregunta que me gustaría hacerte."
        ])

    clean = [personal_form(h, grammatical_form, language) for h in heuristics][:target_count]
    return {"suggestions": clean, "engine": "heuristic", "recipient": recipient_key}


def generate_guided_storyboard(
    recipient: str = "general",
    goal: Optional[str] = None,
    tone: str = "natural",
    grammatical_form: str = "masculine",
    user_context: Optional[str] = None,
    groq_api_key: Optional[str] = None,
    language: str = "es-ES",
) -> Dict[str, Any]:
    """Generates a 4-stage conversational storyboard (Apertura -> Núcleo -> Seguimiento -> Cierre)."""
    is_en = is_english_language(language)
    recipient_key = (recipient or "general").lower()
    desc_map = RECIPIENT_DESCRIPTIONS_EN if is_en else RECIPIENT_DESCRIPTIONS
    recipient_desc = desc_map.get(recipient_key, desc_map["general"])
    goal_str = (goal or "").strip() or ("Guided conversation" if is_en else "Conversación guiada")

    key = (groq_api_key or "").strip() or get_server_groq_api_key()
    if key:
        user_info = ""
        if user_context and user_context.strip():
            if is_en:
                user_info = f"\nUSER BACKGROUND MEMORY (use ONLY if directly relevant to the recipient and goal; ignore the rest and never force it):\n\"\"\"\n{user_context.strip()[:1500]}\n\"\"\"\n"
            else:
                user_info = f"\nMEMORIA DE FONDO DEL USUARIO (úsala SOLO si algún dato es directamente pertinente para el destinatario y el objetivo elegido; ignora el resto sin meterlo con calzador):\n\"\"\"\n{user_context.strip()[:1500]}\n\"\"\"\n"

        if is_en:
            prompt = f"""You are an augmentative and alternative communication (AAC) assistant helping a non-speaking person plan and guide a conversation in 4 stages.
- Recipient: {recipient_desc}
- Conversation goal: {goal_str}
{user_info}
{grammatical_instruction(grammatical_form, language)}
Tone: {tone}

Structure the conversation into 4 logical stages:
1. "apertura": Greeting and framing (friendly greeting and polite note that they use a communicator).
2. "nucleo": Main message or request expressed clearly.
3. "seguimiento": Prepared replies to likely follow-up questions or extra details.
4. "cierre": Closing, thanks, and warm goodbye.

For EACH of the 4 stages, provide exactly 3 natural first-person sentence options ALWAYS IN ENGLISH (variations: direct, warm/polite, detailed).
Return ONLY this JSON format:
{{
  "stages": [
    {{ "id": "apertura", "title": "1. Greeting & Framing", "options": ["option1", "option2", "option3"] }},
    {{ "id": "nucleo", "title": "2. Main Message", "options": ["option1", "option2", "option3"] }},
    {{ "id": "seguimiento", "title": "3. If They Ask Details", "options": ["option1", "option2", "option3"] }},
    {{ "id": "cierre", "title": "4. Closing & Thanks", "options": ["option1", "option2", "option3"] }}
  ]
}}"""
        else:
            prompt = f"""Eres un asistente de comunicación aumentativa (AAC) que ayuda a una persona no verbal a planificar y guiar una conversación por etapas.
- Destinatario: {recipient_desc}
- Objetivo de la conversación: {goal_str}
{user_info}
{grammatical_instruction(grammatical_form, language)}
Tono: {tone}

Estructura la conversación en 4 etapas lógicas:
1. "apertura": Saludo y encuadre inicial (saludo cordial y aviso respetuoso de que usa un comunicador).
2. "nucleo": Mensaje o petición central de forma clara.
3. "seguimiento": Respuesta prevista a posibles preguntas o detalles adicionales.
4. "cierre": Cierre, agradecimiento y despedida cordial.

Para CADA una de las 4 etapas, proporciona exactamente 3 opciones de frases en primera persona en español de España (es-ES, castellano peninsular natural, evitando americanismos; con variaciones: directa, amable, detallada).
Devuelve EXCLUSIVAMENTE este formato JSON:
{{
  "stages": [
    {{ "id": "apertura", "title": "1. Saludo y Encuadre", "options": ["opcion1", "opcion2", "opcion3"] }},
    {{ "id": "nucleo", "title": "2. Mensaje Principal", "options": ["opcion1", "opcion2", "opcion3"] }},
    {{ "id": "seguimiento", "title": "3. Si me preguntan detalles", "options": ["opcion1", "opcion2", "opcion3"] }},
    {{ "id": "cierre", "title": "4. Cierre y Agradecimiento", "options": ["opcion1", "opcion2", "opcion3"] }}
  ]
}}"""

        try:
            res = requests.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json={
                    "model": DEFAULT_GROQ_MODEL,
                    "messages": [{"role": "system", "content": prompt}],
                    "response_format": {"type": "json_object"},
                    "temperature": 0.6,
                    "max_tokens": 800,
                },
                timeout=4.0,
            )
            if res.status_code == 200:
                data = res.json()
                raw = json.loads(data["choices"][0]["message"]["content"])
                stages = raw.get("stages", [])
                if isinstance(stages, list) and len(stages) >= 4:
                    for st in stages:
                        if isinstance(st, dict) and isinstance(st.get("options"), list):
                            st["options"] = [
                                personal_form(str(opt).strip(), grammatical_form, language)
                                for opt in st["options"]
                                if str(opt).strip()
                            ]
                    return {"stages": stages, "engine": "groq", "recipient": recipient_key, "goal": goal_str}
        except Exception as e:
            logger.warning(f"Groq guided storyboard error: {e}")

    # Comprehensive heuristic storyboard
    if is_en:
        if recipient_key == "medico":
            stages = [
                {
                    "id": "apertura",
                    "title": "1. Greeting & Framing",
                    "options": [
                        "Hello doctor. I use this communicator to speak and I prepared what I want to discuss.",
                        "Good morning. Thank you for seeing me; I'll explain what's going on using my communicator.",
                        "Hello. Please give me a moment while I select my phrases."
                    ]
                },
                {
                    "id": "nucleo",
                    "title": "2. Main Message",
                    "options": [
                        f"I'm here because of this: {goal_str}. It started a few days ago and worries me.",
                        f"I wanted to ask for your medical opinion about {goal_str} because it's been bothering me.",
                        f"I'd like us to look into {goal_str} and see if we should run a test or adjust anything."
                    ]
                },
                {
                    "id": "seguimiento",
                    "title": "3. If They Ask Details",
                    "options": [
                        "The discomfort is steady, especially at the end of the day or after exertion.",
                        "I don't have a fever, but my usual medication doesn't seem to be helping.",
                        "It started gradually last week and hasn't improved."
                    ]
                },
                {
                    "id": "cierre",
                    "title": "4. Closing & Thanks",
                    "options": [
                        "What plan or treatment do you recommend I follow now? Thank you very much.",
                        "Thank you so much for your care and for listening patiently.",
                        "Understood. I'll follow your instructions and book another visit if it doesn't improve."
                    ]
                }
            ]
        elif recipient_key == "familia":
            stages = [
                {
                    "id": "apertura",
                    "title": "1. Greeting & Framing",
                    "options": [
                        "Hi. I wanted to talk calmly about something important.",
                        "Hey, do you have a moment to listen to what I prepared?",
                        "Hi everyone. I'd like to talk with you for a minute."
                    ]
                },
                {
                    "id": "nucleo",
                    "title": "2. Main Message",
                    "options": [
                        f"The topic is: {goal_str}. I'd really like your help with this.",
                        f"I've been thinking about {goal_str} and wanted to share my point of view.",
                        f"I need your support regarding {goal_str}."
                    ]
                },
                {
                    "id": "seguimiento",
                    "title": "3. If They Ask Details",
                    "options": [
                        "I've thought it through carefully and believe it's best for all of us.",
                        "We can take it step by step, no rush.",
                        "If it's not possible right now, we can find another option."
                    ]
                },
                {
                    "id": "cierre",
                    "title": "4. Closing & Thanks",
                    "options": [
                        "Thank you for listening and understanding where I'm coming from.",
                        "I'm really glad we could talk this through calmly.",
                        "Love you all, thank you for your patience."
                    ]
                }
            ]
        elif recipient_key == "amigo":
            stages = [
                {
                    "id": "apertura",
                    "title": "1. Greeting & Framing",
                    "options": [
                        "Hi! So great to see you. I wanted to share something fun.",
                        "Hey! I've really been looking forward to chatting with you today.",
                        "Hey friend, give me a second to pull up my phrases."
                    ]
                },
                {
                    "id": "nucleo",
                    "title": "2. Main Message",
                    "options": [
                        f"I wanted to suggest this: {goal_str}.",
                        f"I wanted to tell you what happened with {goal_str}.",
                        f"What do you think about {goal_str}? I'd love your take."
                    ]
                },
                {
                    "id": "seguimiento",
                    "title": "3. If They Ask Details",
                    "options": [
                        "We could do it whenever works best for you.",
                        "It caught my attention and I really wanted to share it with you.",
                        "Up to you — I'm happy to go with whatever you prefer."
                    ]
                },
                {
                    "id": "cierre",
                    "title": "4. Closing & Thanks",
                    "options": [
                        "Awesome! Let's talk again soon and stay in touch.",
                        "Thanks so much for hanging out, I had a great time.",
                        "Big hug and see you next time!"
                    ]
                }
            ]
        else:
            stages = [
                {
                    "id": "apertura",
                    "title": "1. Greeting & Framing",
                    "options": [
                        "Hello. I use an assistive communicator to speak.",
                        "Hi there. I prepared a few notes so I can share things clearly.",
                        "Hello. Thank you for your time and patience."
                    ]
                },
                {
                    "id": "nucleo",
                    "title": "2. Main Message",
                    "options": [
                        f"The reason I'm reaching out is: {goal_str}.",
                        f"I'd like to ask for information or help regarding {goal_str}.",
                        f"I'd like to ask a question about {goal_str}."
                    ]
                },
                {
                    "id": "seguimiento",
                    "title": "3. If They Ask Details",
                    "options": [
                        "I have all the details right here if you need to check anything.",
                        "Whatever option makes this easiest works well for me.",
                        "I prefer to keep it as simple and direct as possible."
                    ]
                },
                {
                    "id": "cierre",
                    "title": "4. Closing & Thanks",
                    "options": [
                        "Thank you very much for your help and kindness.",
                        "Have a great day and thank you for your patience.",
                        "I'll wait for your next instructions. Thank you so much."
                    ]
                }
            ]
        return {"stages": stages, "engine": "heuristic", "recipient": recipient_key, "goal": goal_str}

    if recipient_key == "medico":
        stages = [
            {
                "id": "apertura",
                "title": "1. Saludo y Encuadre",
                "options": [
                    personal_form("Hola doctor/a. Uso este comunicador para hablar y he preparado lo que quiero consultarle.", grammatical_form),
                    personal_form("Buenos días. Gracias por atenderme; le explicaré con mi comunicador lo que me ocurre.", grammatical_form),
                    personal_form("Hola. Por favor, deme un momento mientras selecciono mis frases.", grammatical_form)
                ]
            },
            {
                "id": "nucleo",
                "title": "2. Mensaje Principal",
                "options": [
                    personal_form(f"Vengo por este motivo: {goal_str}. Empezó hace unos días y me preocupa.", grammatical_form),
                    personal_form(f"Quería pedirle su opinión médica sobre {goal_str} porque me genera molestias.", grammatical_form),
                    personal_form(f"Necesito que valoremos {goal_str} y ver si podemos hacer alguna prueba o ajuste.", grammatical_form)
                ]
            },
            {
                "id": "seguimiento",
                "title": "3. Si me preguntan detalles",
                "options": [
                    personal_form("El malestar es continuo, sobre todo al final del día o al hacer esfuerzo.", grammatical_form),
                    personal_form("No tengo fiebre, pero noto que la medicación habitual no está haciendo efecto.", grammatical_form),
                    personal_form("Comenzó la semana pasada de forma gradual y no ha mejorado.", grammatical_form)
                ]
            },
            {
                "id": "cierre",
                "title": "4. Cierre y Agradecimiento",
                "options": [
                    personal_form("¿Qué pauta o tratamiento me recomienda seguir ahora? Muchas gracias.", grammatical_form),
                    personal_form("Muchas gracias por su atención y por escucharme con paciencia.", grammatical_form),
                    personal_form("Entendido. Seguiré sus indicaciones y pediré cita si no mejoro.", grammatical_form)
                ]
            }
        ]
    elif recipient_key == "familia":
        stages = [
            {
                "id": "apertura",
                "title": "1. Saludo y Encuadre",
                "options": [
                    personal_form("Hola. Quería comentaros algo importante con calma.", grammatical_form),
                    personal_form("Buenas. ¿Tenéis un momento para escuchar lo que he preparado?", grammatical_form),
                    personal_form("Hola familia. Me gustaría hablar un momento con vosotros.", grammatical_form)
                ]
            },
            {
                "id": "nucleo",
                "title": "2. Mensaje Principal",
                "options": [
                    personal_form(f"El tema es: {goal_str}. Me gustaría que me ayudarais con esto.", grammatical_form),
                    personal_form(f"He estado pensando en {goal_str} y quería compartir mi punto de vista.", grammatical_form),
                    personal_form(f"Necesito vuestro apoyo con respecto a {goal_str}.", grammatical_form)
                ]
            },
            {
                "id": "seguimiento",
                "title": "3. Si me preguntan detalles",
                "options": [
                    personal_form("Lo he pensado bien y creo que es lo mejor para todos.", grammatical_form),
                    personal_form("Podemos hacerlo paso a paso, sin prisa.", grammatical_form),
                    personal_form("Si no es posible ahora, podemos buscar otra alternativa.", grammatical_form)
                ]
            },
            {
                "id": "cierre",
                "title": "4. Cierre y Agradecimiento",
                "options": [
                    personal_form("Gracias por escucharme y por comprender mi situación.", grammatical_form),
                    personal_form("Me alegra mucho que lo hayamos hablado tranquilamente.", grammatical_form),
                    personal_form("Os quiero mucho, gracias por vuestra paciencia.", grammatical_form)
                ]
            }
        ]
    elif recipient_key == "amigo":
        stages = [
            {
                "id": "apertura",
                "title": "1. Saludo y Encuadre",
                "options": [
                    personal_form("¡Hola! Me alegro mucho de verte. Quería comentarte algo chulo.", grammatical_form),
                    personal_form("¡Qué tal! Tenía muchas ganas de hablar contigo hoy.", grammatical_form),
                    personal_form("Hola amigo/a, dame un segundo para poner mis frases.", grammatical_form)
                ]
            },
            {
                "id": "nucleo",
                "title": "2. Mensaje Principal",
                "options": [
                    personal_form(f"Quería proponerte esto: {goal_str}.", grammatical_form),
                    personal_form(f"Te quería contar lo que me ha pasado con {goal_str}.", grammatical_form),
                    personal_form(f"¿Qué opinas sobre {goal_str}? Me interesa tu opinión.", grammatical_form)
                ]
            },
            {
                "id": "seguimiento",
                "title": "3. Si me preguntan detalles",
                "options": [
                    personal_form("Sería para hacerlo tranquilamente cuando te venga bien.", grammatical_form),
                    personal_form("Me pareció muy curioso y quería compartirlo contigo.", grammatical_form),
                    personal_form("Tú decides, yo me adapto a lo que prefieras.", grammatical_form)
                ]
            },
            {
                "id": "cierre",
                "title": "4. Cierre y Agradecimiento",
                "options": [
                    personal_form("¡Genial! Hablamos pronto y seguimos en contacto.", grammatical_form),
                    personal_form("Muchas gracias por el rato, me lo he pasado muy bien.", grammatical_form),
                    personal_form("¡Un abrazo fuerte y hasta la próxima!", grammatical_form)
                ]
            }
        ]
    else:
        stages = [
            {
                "id": "apertura",
                "title": "1. Saludo y Encuadre",
                "options": [
                    personal_form("Hola, buenos días. Uso un comunicador asistido para expresarme.", grammatical_form),
                    personal_form("Buenas. He preparado unas notas para hablar de forma ordenada.", grammatical_form),
                    personal_form("Hola. Gracias por su tiempo y paciencia.", grammatical_form)
                ]
            },
            {
                "id": "nucleo",
                "title": "2. Mensaje Principal",
                "options": [
                    personal_form(f"El motivo de mi consulta es: {goal_str}.", grammatical_form),
                    personal_form(f"Quisiera solicitar información o ayuda con respecto a {goal_str}.", grammatical_form),
                    personal_form(f"Me gustaría plantearle una duda sobre {goal_str}.", grammatical_form)
                ]
            },
            {
                "id": "seguimiento",
                "title": "3. Si me preguntan detalles",
                "options": [
                    personal_form("Tengo aquí todos los datos necesarios si necesita consultarlos.", grammatical_form),
                    personal_form("Cualquier opción que me facilite la gestión me parecerá bien.", grammatical_form),
                    personal_form("Prefiero hacerlo de la manera más sencilla y directa.", grammatical_form)
                ]
            },
            {
                "id": "cierre",
                "title": "4. Cierre y Agradecimiento",
                "options": [
                    personal_form("Muchas gracias por su atención y excelente trato.", grammatical_form),
                    personal_form("Que tenga un buen día y gracias por su paciencia.", grammatical_form),
                    personal_form("Quedo a la espera de sus indicaciones. Muchas gracias.", grammatical_form)
                ]
            }
        ]

    return {"stages": stages, "engine": "heuristic", "recipient": recipient_key, "goal": goal_str}

