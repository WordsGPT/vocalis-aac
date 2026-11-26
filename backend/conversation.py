"""Generate context-aware AAC suggestions for multi-party conversations."""
import json
import logging

import requests

from backend.engine import (DEFAULT_GROQ_MODEL, GROQ_API_URL, get_server_groq_api_key,
                            get_smart_suggestions, grammatical_instruction, is_english_language,
                            personal_form, sanitize_sentence)

logger = logging.getLogger(__name__)

_SPANISH_STOPWORDS = {"que", "como", "cuando", "donde", "quien", "porque", "para", "pero", "este", "esta", "estos", "estas", "hola", "adios", "bueno", "bien", "vamos", "tengo", "quiero", "puedo", "hacer", "todo", "nada"}
_ENGLISH_STOPWORDS = {"that", "this", "what", "when", "where", "which", "who", "whom", "whose", "why", "how", "with", "from", "have", "been", "were", "will", "would", "could", "should", "about", "there", "their", "they", "them", "just", "like", "know", "want", "need", "think", "hello", "okay", "yeah", "good", "very", "much", "some", "more"}


def fallback_decision(text, history=None, count=6, tone="natural", grammatical_form="masculine", user_context=None, focus_topic=None, mode="reply", topic_context=None, language="es-ES"):
    """On Groq conversation failure, use smart suggestion engine fallback."""
    is_en = is_english_language(language)
    stopwords = _ENGLISH_STOPWORDS if is_en else _SPANISH_STOPWORDS
    if focus_topic and focus_topic.strip():
        ft = focus_topic.strip()
        if is_en:
            if mode == "speak":
                pivot_suggestions = [
                    f"I wanted to suggest something about {ft}.",
                    f"Going back to {ft}, I think we should decide soon.",
                    f"I have an idea about {ft} that I didn't mention earlier.",
                    f"I'd like to revisit {ft} and look at it another way.",
                    f"About what we discussed regarding {ft}, I'd like to take the lead.",
                    f"What if we wrap up what's left about {ft} first?"
                ][:count]
            else:
                pivot_suggestions = [
                    f"Going back to what we said about {ft}...",
                    f"About {ft}, what do you think of what we talked about?",
                    f"I wanted to pick up on {ft} from earlier.",
                    f"So what are we doing about {ft} in the end?",
                    f"By the way, I've been thinking about {ft}.",
                    f"Before we move on, I wanted to clarify something about {ft}."
                ][:count]
            return {
                "should_suggest": True,
                "reason": "topic_pivot",
                "suggestions": pivot_suggestions,
                "direct_yes": "Yes, I'd like to come back to that.",
                "direct_no": "No, I'd rather talk about something else right now.",
                "topics": [ft],
                "engine": "heuristic"
            }
        if mode == "speak":
            pivot_suggestions = [
                f"Quería proponer algo sobre lo de {ft}.",
                f"Volviendo a {ft}, yo pienso que deberíamos decidirlo ya.",
                f"Tengo una idea sobre {ft} que no te dije antes.",
                f"Me gustaría retomar {ft} y enfocarlo de otra forma.",
                f"Sobre lo que hablamos de {ft}, yo prefiero tomar la iniciativa.",
                f"¿Y si cerramos primero lo pendiente de {ft}?"
            ][:count]
        else:
            pivot_suggestions = [
                f"Volviendo a lo que dijimos sobre {ft}...",
                f"Sobre {ft}, ¿qué opinas de lo que comentamos?",
                f"Quería retomar lo de {ft} que hablamos antes.",
                f"¿Y al final qué hacemos con {ft}?",
                f"Por cierto, me quedé pensando en lo de {ft}.",
                f"Antes de continuar, quería aclarar algo de {ft}."
            ][:count]
        return {
            "should_suggest": True,
            "reason": "topic_pivot",
            "suggestions": [personal_form(s, grammatical_form, language) for s in pivot_suggestions],
            "direct_yes": personal_form("Sí, me parece bien retomar eso.", grammatical_form, language),
            "direct_no": personal_form("No, prefiero hablar de otra cosa ahora.", grammatical_form, language),
            "topics": [ft],
            "engine": "heuristic"
        }
    if mode == "speak":
        if is_en:
            speak_suggestions = [
                "I have an idea about that we could try.",
                "I wanted to share what I think about this topic.",
                "What if we approach it in a completely different way?",
                "I'd really like us to make a plan for that.",
                "Changing direction a bit, I wanted to tell you something.",
                "How about we take the lead on this?"
            ][:count]
            words = [w.strip("¿?¡!.,;:\"'()").capitalize() for w in text.split()]
            extracted = [w for w in words if len(w) >= 4 and w.lower() not in stopwords]
            topics = list(dict.fromkeys(extracted))[:3]
            return {
                "should_suggest": True,
                "reason": "speak_initiative",
                "suggestions": speak_suggestions,
                "direct_yes": "Yes, I completely agree with that.",
                "direct_no": "No, I don't see it that way.",
                "topics": topics,
                "engine": "heuristic"
            }
        speak_suggestions = [
            "Tengo una idea sobre eso que podríamos probar.",
            "Quería decirte lo que opino sobre este tema.",
            "¿Y si lo enfocamos de otra manera totalmente distinta?",
            "A mí me gustaría mucho que hiciéramos un plan con eso.",
            "Cambiando un poco de rumbo, quería comentarte algo.",
            "¿Qué te parecería si tomamos la iniciativa nosotros?"
        ][:count]
        words = [w.strip("¿?¡!.,;:\"'()").capitalize() for w in text.split()]
        extracted = [w for w in words if len(w) >= 4 and w.lower() not in stopwords]
        topics = list(dict.fromkeys(extracted))[:3]
        return {
            "should_suggest": True,
            "reason": "speak_initiative",
            "suggestions": [personal_form(s, grammatical_form, language) for s in speak_suggestions],
            "direct_yes": personal_form("Sí, totalmente de acuerdo con eso.", grammatical_form, language),
            "direct_no": personal_form("No, no lo veo de esa forma.", grammatical_form, language),
            "topics": topics,
            "engine": "heuristic"
        }
    # This is already the fallback path after the paid engines failed, so stay
    # on the free offline heuristic instead of making another (unmetered,
    # blocking) Gemini/Groq request.
    res = get_smart_suggestions(
        partner_text=text,
        history=history,
        tone=tone,
        count=count,
        user_context=user_context,
        grammatical_form=grammatical_form,
        language=language,
        preferred_engine="heuristic",
    )
    words = [w.strip("¿?¡!.,;:\"'()").capitalize() for w in text.split()]
    extracted = [w for w in words if len(w) >= 4 and w.lower() not in stopwords]
    topics = list(dict.fromkeys(extracted))[:3]
    default_yes = "Yes, that sounds good." if is_en else "Sí, me parece bien."
    default_no = "No, not right now." if is_en else "No, ahora mismo no."
    return {
        "should_suggest": True,
        "reason": "natural_opening",
        "suggestions": res.get("suggestions", []),
        "direct_yes": res.get("direct_yes", default_yes),
        "direct_no": res.get("direct_no", default_no),
        "topics": topics,
        "engine": res.get("engine", "heuristic")
    }


def conversation_suggestions(text, history=None, count=6, tone="natural", grammatical_form="masculine", api_key=None, user_context=None, focus_topic=None, mode="reply", topic_context=None, language="es-ES"):
    key = (api_key or "").strip() or get_server_groq_api_key()
    count = max(3, min(count, 8))
    if not key:
        return fallback_decision(text, history, count, tone, grammatical_form, user_context=user_context, focus_topic=focus_topic, mode=mode, topic_context=topic_context, language=language)

    is_en = is_english_language(language)
    context_turns = 32 if focus_topic else 16
    self_label = "Me" if is_en else "Yo"
    unknown_label = "Unidentified voice" if is_en else "Voz sin identificar"
    partner_fallback_label = "Speaker" if is_en else "Interlocutor"
    context = [{"speaker": self_label if (item.get("role") == "user" or item.get("sender") == "user") else item.get("speaker_label") or unknown_label,
                "text": (item.get("content") or item.get("text") or "")[:2000]} for item in (history or [])[-context_turns:]]

    if is_en:
        user_info = ""
        if user_context and user_context.strip():
            user_info = f"""
USER BACKGROUND MEMORY (PASSIVE REFERENCE ONLY — DO NOT FORCE):
<user_context>
{user_context.strip()[:2000]}
</user_context>
STRICT RELEVANCE RULE FOR <user_context>:
- During general turns (greetings, weather, small talk, stories, or the partner's topics), completely IGNORE <user_context> and DO NOT mention personal user details.
- Use a fact from <user_context> ONLY when directly relevant: (a) they explicitly ask about that personal detail, or (b) a practical condition directly affects the current plan.
- Even when relevant, use it in at most 1 or 2 options, never forced into every phrase.
"""
        topic_instruction = ""
        if focus_topic and focus_topic.strip():
            ft = focus_topic.strip()
            topic_history_snippets = []
            for h in (history or []):
                content = (h.get("content") or h.get("text") or "").strip()
                speaker = self_label if (h.get("role") == "user" or h.get("sender") == "user") else (h.get("speaker_label") or partner_fallback_label)
                if ft.lower() in content.lower():
                    topic_history_snippets.append(f'- {speaker}: "{content}"')
            context_block = ""
            if topic_history_snippets:
                context_block = f"""
WHAT WAS SAID PREVIOUSLY ABOUT '{ft}':
{chr(10).join(topic_history_snippets[:6])}
"""
            elif topic_context and topic_context.strip():
                context_block = f"""
PRIOR CONTEXT ABOUT '{ft}':
{topic_context.strip()[:1000]}
"""
            topic_instruction = f"""
ATTENTION - TOPIC CALLBACK REQUESTED:
The user chose to return to the topic: '{ft}'.
{context_block}
CALLBACK INSTRUCTIONS:
Use the prior context above about '{ft}' so all {count} replies are specific and connected to what was said earlier about '{ft}'.
"""
        if mode == "speak":
            guidance = """ACTIVE MODE: SPEAK / LEAD CONVERSATION MODE.
The user activated SPEAK MODE. Suggestions MUST NOT be passive or purely reactive.
Instead, LEAD THE CONVERSATION and express what the user WANTS TO SAY, PROPOSE, OR SHARE:
1. LEAD & PROPOSE: Introduce new topics, plans, or next steps connected to the conversation.
2. EXPRESS PERSONAL THOUGHTS: Share opinions, desires, or decisions clearly and assertively.
3. LEADING QUESTIONS: Ask questions that move the conversation forward.
4. CONNECT WITHOUT BEING PASSIVE: Use what was heard as background while taking the lead."""
        else:
            guidance = """SMART ADAPTATION BY MESSAGE TYPE:
1. OPEN OR FACTUAL QUESTIONS: Offer direct, natural answers, returning the question politely, or adding a related detail. NEVER force "Yes" or "No".
2. CHOICE QUESTIONS: Offer option A, option B, an alternative, or letting the other person choose.
3. PROPOSALS, INVITATIONS, OR YES/NO QUESTIONS: Offer positive acceptance, conditional acceptance, polite decline, or counter-proposal.
4. STORIES, OPINIONS, OR NEWS: Offer empathy, support, curiosity, or validation.
5. GREETINGS OR PLEASANTRIES: Offer warm greetings, thanks, or casual remarks."""

        prompt = f"""You are the suggestion system of an augmentative and alternative communication (AAC) app for a non-speaking person in a live conversation.
Your mission is to generate COHERENT, USEFUL, and NATURAL spoken options for what was just heard.
The UI has two dedicated fixed buttons for direct Yes and No replies: 'direct_yes' and 'direct_no'.
Therefore, the {count} main options in 'suggestions' MUST NOT be a plain yes or no; they must be richer and more diverse.
Turns labeled 'Me' are phrases the user already spoke. Labels like 'Speaker N' indicate who is talking.{user_info}{topic_instruction}
Just heard: "{text}".

{guidance}

GENERAL RULES:
- Generate exactly {count} options in 'suggestions'.
- None of the options in 'suggestions' may be a plain yes or no.
- Generate 'direct_yes' with a contextual affirmative reply (e.g. "Yes, that sounds like a great idea", "Yes, I'd love to").
- Generate 'direct_no' with a contextual negative reply (e.g. "No, I'd rather not right now", "No thanks, maybe another time").
- Each option in 'suggestions' should represent a distinct conversational intent.
- First person, natural everyday ENGLISH, ready for TTS playback.
- Do not repeat the same idea or repeat what 'Me' recently said.
- Tone: {tone}.
- Use facts from <user_context> ONLY when explicitly asked or directly relevant; otherwise DO NOT mention them.

Return ONLY valid JSON with format: {{"should_suggest": true, "reason": "natural_opening", "direct_yes": "...", "direct_no": "...", "suggestions": ["...", ...], "topics": ["Topic1", "Topic2"]}}.
"topics" must be 1 to 3 concise capitalized English nouns for the key conversation topics (e.g. ["Market", "Cheese", "Movies"]).
{grammatical_instruction(grammatical_form, language)}"""
    else:
        user_info = ""
        if user_context and user_context.strip():
            user_info = f"""
MEMORIA DE FONDO DEL USUARIO (SOLO DE CONSULTA PASIVA — NO FORZAR):
<contexto_usuario>
{user_context.strip()[:2000]}
</contexto_usuario>
REGLA DE RELEVANCIA ESTRICTA SOBRE <contexto_usuario>:
- En turnos generales (saludos, el tiempo, charla cotidiana, historias o temas del interlocutor), IGNORA por completo <contexto_usuario> y NO menciones datos personales del usuario.
- Usa un dato de <contexto_usuario> ÚNICAMENTE cuando sea directamente relevante: (a) preguntan de forma explícita por ese dato personal (nombre, familia, salud, gustos, trabajo, rutinas), o (b) una condición práctica del contexto afecta directamente al plan propuesto ahora mismo.
- Incluso cuando sí sea relevante, úsalo en como máximo 1 o 2 opciones, sin repetirlo ni meterlo con calzador en todas las frases.
"""
        topic_instruction = ""
        if focus_topic and focus_topic.strip():
            ft = focus_topic.strip()
            topic_history_snippets = []
            for h in (history or []):
                content = (h.get("content") or h.get("text") or "").strip()
                speaker = self_label if (h.get("role") == "user" or h.get("sender") == "user") else (h.get("speaker_label") or partner_fallback_label)
                if ft.lower() in content.lower():
                    topic_history_snippets.append(f"- {speaker}: \"{content}\"")
            
            context_block = ""
            if topic_history_snippets:
                context_block = f"""
LO QUE SE DIJO PREVIAMENTE EN LA CONVERSACIÓN SOBRE '{ft}':
{chr(10).join(topic_history_snippets[:6])}
"""
            elif topic_context and topic_context.strip():
                context_block = f"""
CONTEXTO PREVIO SOBRE EL TEMA '{ft}':
{topic_context.strip()[:1000]}
"""

            topic_instruction = f"""
ATENCIÓN - ENFOQUE DE TEMA SOLICITADO / CALLBACK CONTEXTUAL:
El usuario ha seleccionado volver al tema: '{ft}'.
{context_block}
INSTRUCCIONES PARA EL CALLBACK (RETOMAR EL TEMA CON CONTEXTO):
Usa el contexto previo indicado arriba sobre '{ft}' para que las {count} respuestas no sean genéricas. Deben hacer referencia precisa a los detalles específicos, opiniones, acuerdos o dudas que se hablaron antes sobre '{ft}', permitiendo al usuario retomar la conversación con pleno conocimiento de lo dicho previamente (ej: aludir al dato mencionado, resolver lo que quedó pendiente o dar una respuesta conectada con lo anterior).
"""

        if mode == "speak":
            guidance = f"""MODO ACTIVO: MODO HABLAR / DIRIGIR LA CONVERSACIÓN.
El usuario ha activado el MODO HABLAR. En este modo, las sugerencias NO DEBEN SER REACTIVAS NI LIMITARSE A CONTESTAR O RESPONDER pasivamente a lo que acaban de decir.
En su lugar, deben DIRIGIR LA CONVERSACIÓN y expresar lo que el usuario QUIERE DECIR, PROPONER O CONTAR, basándose en lo que se ha dicho en la conversación pero tomando la iniciativa y llevando el rumbo del diálogo:

PAUTAS PARA MODO HABLAR:
1. DIRIGIR LA CONVERSACIÓN Y TOMAR LA INICIATIVA:
   - Proponer nuevos temas, planes o siguientes pasos relacionados con lo hablado ("¿Y si nos organizamos para...?", "Tengo una idea mejor sobre esto...", "Cambiando de tema, quería proponerte algo...").
   - Enfocar el diálogo en lo que el usuario considera prioritario ("Lo principal ahora es...", "Quiero que hablemos de...").
2. EXPRESAR LO QUE EL USUARIO QUIERE DECIR O APORTAR:
   - Expresar pensamientos, convicciones o puntos de vista sobre el tema actual ("A mí me apetece mucho...", "Yo pienso que deberíamos...", "Quería compartirte lo que pienso de esto...").
   - Expresar deseos, intenciones o decisiones propias de forma clara y asertiva ("Tengo ganas de...", "Lo que yo quiero hacer es...").
3. PREGUNTAS DE LIDERAZGO:
   - Preguntas que orientan al interlocutor hacia una acción o nuevo rumbo ("¿Cómo piensas que lo enfoquemos?", "¿Qué te parece si yo me encargo de...?", "¿Cuándo empezamos?").
4. CONECTAR CON LO HABLADO SIN SER REACTIVO:
   - Usa lo escuchado como contexto de fondo, pero NO te limites a contestar a la última pregunta ni a dar confirmaciones pasivas. La persona no verbal lidera y propone."""
        else:
            guidance = """ADAPTACIÓN INTELIGENTE SEGÚN EL TIPO DE MENSAJE:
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
   - Ofrece saludos cálidos, devoluciones de saludo, agradecimiento o comentarios casuales según el estado de ánimo."""

        prompt = f"""Eres el sistema de sugerencias de un comunicador aumentativo (AAC) para una persona no verbal en una conversación real en directo.
Tu misión es generar opciones de respuesta COHERENTES, ÚTILES y NATURALES para lo que se acaba de escuchar.
La interfaz del comunicador cuenta con dos botones fijos dedicados para respuestas directas de Sí y No: 'direct_yes' y 'direct_no'.
Por tanto, las {count} opciones principales en 'suggestions' NO deben ser un simple sí o no; deben ser más ricas, variadas y diversas (matices, contrapropuestas, preguntas de vuelta, comentarios o alternativas).
Los turnos de 'Yo' son frases que la persona ya dijo. Las etiquetas 'Persona N' son quién habla.{user_info}{topic_instruction}
Acaba de escucharse: "{text}".

{guidance}

REGLAS GENERALES:
- Genera exactamente {count} opciones en 'suggestions'.
- Ninguna de las opciones en 'suggestions' debe ser un simple sí o no.
- Genera 'direct_yes' con una respuesta afirmativa directa contextualizada a lo que acaban de decir (ej: "Sí, me parece una gran idea", "Sí, me encantaría").
- Genera 'direct_no' con una respuesta negativa directa contextualizada a lo que acaban de decir (ej: "No, prefiero no hacerlo ahora", "No, hoy no me apetece, gracias").
- Cada opción en 'suggestions' debe representar una intención conversacional diferente (afinidad, matiz, curiosidad, alternativa o empatía), pero SIEMPRE adaptada con sentido común a la situación real.
- Primera persona, frases en español de España (es-ES, castellano peninsular natural y fluido, evitando americanismos), listas para ser habladas por sintetizador de voz.
- Prohibido repetir la misma idea con palabras similares o hacer múltiples preguntas redundantes.
- Tono: {tone}.
- No repitas lo que 'Yo' ya dijo recientemente.
- Usa datos de <contexto_usuario> SOLO cuando pregunten directamente por ellos o afecten de lleno al plan actual; en cualquier otro turno está PROHIBIDO mencionarlos o meterlos con calzador.

Devuelve exclusivamente JSON con el formato: {{"should_suggest": true, "reason": "natural_opening", "direct_yes": "...", "direct_no": "...", "suggestions": ["...", ...], "topics": ["Tema1", "Tema2"]}}.
"topics" debe ser una lista de 1 a 3 sustantivos o conceptos clave principales de los que se está hablando en esta conversación (sustantivos concisos en español, con mayúscula inicial, ej: ["Mercado", "Queso", "Cine"]).
{grammatical_instruction(grammatical_form, language)}"""
    try:
        response = requests.post(GROQ_API_URL, headers={"Authorization": f"Bearer {key}"}, json={
            "model": DEFAULT_GROQ_MODEL,
            "messages": [{"role": "system", "content": prompt}, {"role": "user", "content": json.dumps(
                {"conversation": context, "latest_audio": text[:4000]}, ensure_ascii=False)}],
            "response_format": {"type": "json_object"}, "temperature": 0.6,
        }, timeout=8)
        response.raise_for_status()
        raw = response.json()["choices"][0]["message"]["content"]
        data = json.loads(raw)
        candidates = data.get("suggestions", [])
        if not isinstance(candidates, list):
            candidates = []
        suggestions = list(dict.fromkeys(personal_form(cleaned, grammatical_form, language)
                           for item in candidates if (cleaned := sanitize_sentence(item, ""))))[:count]
        if not suggestions:
            return fallback_decision(text, history, count, tone, grammatical_form, user_context=user_context, focus_topic=focus_topic, mode=mode, topic_context=topic_context, language=language)
        reason = data.get("reason", "natural_opening" if mode != "speak" else "speak_initiative")
        default_yes = "Yes, that sounds good." if is_en else "Sí, me parece bien."
        default_no = "No, not right now." if is_en else "No, ahora mismo no."
        direct_yes = personal_form(data.get("direct_yes") or default_yes, grammatical_form, language)
        direct_no = personal_form(data.get("direct_no") or default_no, grammatical_form, language)
        raw_topics = data.get("topics", [])
        topics = []
        if isinstance(raw_topics, list):
            for item in raw_topics:
                if isinstance(item, str):
                    c_topic = item.strip().capitalize()
                    if c_topic and len(c_topic) <= 25 and c_topic not in topics:
                        topics.append(c_topic)
        if focus_topic and focus_topic.strip():
            clean_ft = focus_topic.strip().capitalize()
            if clean_ft not in topics:
                topics.insert(0, clean_ft)
        return {"should_suggest": True, "reason": reason,
                "suggestions": suggestions, "direct_yes": direct_yes, "direct_no": direct_no,
                "topics": topics, "engine": "groq-conversation"}
    except Exception as exc:
        logger.warning(f"Conversation suggestions unavailable via Groq: {exc}")
        return fallback_decision(text, history, count, tone, grammatical_form, user_context=user_context, focus_topic=focus_topic, mode=mode, topic_context=topic_context, language=language)
