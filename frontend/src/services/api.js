import { personalForm } from '../utils/spanish.js';
// API client for Vocalis AAC backend

const API_BASE = './api';
const CLIENT_ID_KEY = 'vocalis_client_id';
const isEnglishLocale = (language) => String(language || '').trim().toLowerCase().startsWith('en');

// In-memory fallback so a blocked/full localStorage (private mode, quota, policy)
// never throws inside TTS/STT calls and leaves the microphone suspended.
let memoryClientId = null;

export function getClientId() {
  let clientId = null;
  try {
    clientId = localStorage.getItem(CLIENT_ID_KEY);
  } catch { /* Storage unavailable */ }
  if (!clientId) clientId = memoryClientId;
  if (!clientId) {
    clientId = globalThis.crypto?.randomUUID?.()
      || `device-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      localStorage.setItem(CLIENT_ID_KEY, clientId);
    } catch { /* Keep the in-memory id for this session. */ }
  }
  memoryClientId = clientId;
  return clientId;
}

const TTS_BASE_TIMEOUT_MS = 20000;
const TTS_MAX_TIMEOUT_MS = 60000;

// Network TTS must never hang forever: the mic stays suspended while TTS is loading.
export function ttsTimeoutMs(text = '') {
  const length = String(text || '').length;
  return Math.min(TTS_MAX_TIMEOUT_MS, TTS_BASE_TIMEOUT_MS + length * 40);
}

function withTimeout(signal, ms) {
  if (typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') return signal;
  const timeoutSignal = AbortSignal.timeout(ms);
  if (!signal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeoutSignal]);
  const controller = new AbortController();
  const abort = (source) => controller.abort(source.reason);
  if (signal.aborted) abort(signal);
  else signal.addEventListener('abort', () => abort(signal), { once: true });
  timeoutSignal.addEventListener('abort', () => abort(timeoutSignal), { once: true });
  return controller.signal;
}

// Normalises a timeout into a regular Error (not AbortError) so callers fall back
// to another voice instead of treating it as a user-initiated cancel.
function rethrowTtsError(err, signal) {
  if (err?.name === 'TimeoutError' || (err?.name === 'AbortError' && !signal?.aborted)) {
    const timeout = new Error('TTS request timed out');
    timeout.code = 'tts_timeout';
    throw timeout;
  }
  throw err;
}

const clip = (value, max) => (typeof value === 'string' ? value.slice(0, max) : value);

function deviceHeaders(headers = {}) {
  return { ...headers, 'X-Vocalis-Client': getClientId() };
}

export async function checkHealth() {
  try {
    const res = await fetch(`${API_BASE}/health`, { headers: deviceHeaders() });
    if (!res.ok) throw new Error('Health check failed');
    return await res.json();
  } catch (err) {
    console.warn('Backend offline or health check failed:', err);
    return { status: 'offline', cuda: false, ollama: false };
  }
}

export async function fetchCuratedVoices() {
  try {
    const res = await fetch(`${API_BASE}/voices`, { headers: deviceHeaders() });
    if (!res.ok) throw new Error('Voices fetch failed');
    return await res.json();
  } catch (err) {
    console.warn('Failed to load server voices:', err);
    return [];
  }
}

export async function cloneVoiceFromAudio(reference, consent) {
  const formData = new FormData();
  formData.append('reference', reference, 'reference.wav');
  formData.append('file', reference, 'reference.wav');
  if (consent) formData.append('consent', consent, 'consent.wav');
  const res = await fetch(`${API_BASE}/voice/clone`, {
    method: 'POST',
    headers: deviceHeaders(),
    body: formData,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) window.dispatchEvent(new Event('vocalis:unauthorized'));
  if (!res.ok) throw new Error(data.detail || `Voice cloning failed: ${res.status}`);
  return data;
}

export function getOfflineSuggestions(count = 6, grammaticalForm = 'masculine', mode = 'reply', language = 'es-ES') {
  const english = isEnglishLocale(language);
  if (english) {
    if (mode === 'speak') {
      const speakSuggestions = [
        'I have an idea about this that we could try.',
        'I wanted to share what I think about this topic.',
        'What if we approach this in a completely different way?',
        'I would really like us to make a plan around that.',
        'Changing direction a little, I wanted to bring something up.',
        'How about we take the lead on this ourselves?',
      ];
      return {
        suggestions: speakSuggestions.slice(0, count),
        direct_yes: 'Yes, I completely agree with that.',
        direct_no: "No, I don't see it that way.",
        engine: 'client-offline',
        offline: true,
      };
    }
    const suggestions = [
      'Yes, that sounds great!',
      'Sure, that works for me.',
      'Could you tell me a bit more about that?',
      'What if we try a different option?',
      "I won't be able to this time, thank you.",
      'Give me a moment to think it over.',
    ];
    return {
      suggestions: suggestions.slice(0, count),
      direct_yes: 'Yes, that sounds good.',
      direct_no: 'No, not right now.',
      engine: 'client-offline',
      offline: true,
    };
  }
  if (mode === 'speak') {
    const speakSuggestions = [
      'Tengo una idea sobre eso que podríamos probar.',
      'Quería decirte lo que opino sobre este tema.',
      '¿Y si lo enfocamos de otra manera totalmente distinta?',
      'A mí me gustaría mucho que hiciéramos un plan con eso.',
      'Cambiando un poco de rumbo, quería comentarte algo.',
      '¿Qué te parecería si tomamos la iniciativa nosotros?',
    ];
    return {
      suggestions: speakSuggestions.slice(0, count).map(text => personalForm(text, grammaticalForm)),
      direct_yes: personalForm('Sí, totalmente de acuerdo con eso.', grammaticalForm),
      direct_no: personalForm('No, no lo veo de esa forma.', grammaticalForm),
      engine: 'client-offline',
      offline: true,
    };
  }
  const suggestions = [
    '¡Sí, suena genial!',
    'De acuerdo, me parece bien.',
    '¿Podrías contarme un poco más sobre eso?',
    '¿Y si probamos otra alternativa diferente?',
    'No podré en esta ocasión, muchas gracias.',
    'Dame un momento para pensarlo con calma.',
  ];
  return {
    suggestions: suggestions.slice(0, count).map(text => personalForm(text, grammaticalForm)),
    direct_yes: 'Sí, me parece bien.',
    direct_no: 'No, ahora mismo no.',
    engine: 'client-offline',
    offline: true,
  };
}

export async function getSmartSuggestions({ 
  text, 
  history = [], 
  tone = 'natural',
  grammaticalForm = 'masculine',
  count = 6,
  userContext = '',
  preferredEngine = 'gemini',
  automatic = false,
  focusTopic = null,
  mode = 'reply',
  topicContext = null,
  language = 'es-ES',
  signal,
}) {
  // Hosted backend limits: keep the payload within validation bounds so we never get a 422.
  const safeHistory = (Array.isArray(history) ? history : [])
    .map((item) => ({
      role: String(item?.role ?? ''),
      content: String(item?.content ?? '').slice(0, 2000),
      speaker_label: String(item?.speaker_label ?? ''),
    }))
    .filter((item) => item.content.trim());
  try {
    const res = await fetch(`${API_BASE}/suggest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        text: String(text ?? '').slice(0, 2000),
        history: safeHistory,
        tone,
        grammatical_form: grammaticalForm,
        count,
        user_context: String(userContext || '').slice(0, 2000) || null,
        preferred_engine: preferredEngine,
        automatic,
        focus_topic: clip(focusTopic, 100) || null,
        mode: mode || 'reply',
        topic_context: clip(topicContext, 2000) || null,
        language,
      })
    });
    if (res.status === 401) window.dispatchEvent(new Event('vocalis:unauthorized'));
    if (!res.ok) throw new Error(`Suggest failed with status ${res.status}`);
    return await res.json();
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    // Keep the offline fallback, but always record why (401/422/5xx/network).
    console.warn('Backend suggestion call failed; using offline fallback. Reason:', err?.message || err);
    if (automatic) {
      return { should_suggest: false, reason: 'service_unavailable', suggestions: [], engine: 'conversation-offline', offline: true };
    }
    return getOfflineSuggestions(count || 6, grammaticalForm, mode, language);
  }
}

export async function transcribeAudioBlob(blob, language = 'es-ES', sessionId = '', signal) {
  const formData = new FormData();
  const extension = blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm';
  formData.append('file', blob, `recording.${extension}`);
  formData.append('language', language);
  formData.append('session_id', sessionId);
  
  const res = await fetch(`${API_BASE}/transcribe`, {
    method: 'POST',
    signal,
    body: formData
  });
  
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.detail || `Transcription failed: ${res.status}`);
  }
  return await res.json();
}

export async function transcribeAudioLive(blob, language = 'es-ES', signal) {
  try {
    const formData = new FormData();
    const extension = blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm';
    formData.append('file', blob, `live.${extension}`);
    formData.append('language', language);
    const res = await fetch(`${API_BASE}/transcribe-live`, {
      method: 'POST',
      signal,
      body: formData,
    });
    if (!res.ok) return { text: '', words: [], interim: true };
    return await res.json();
  } catch {
    return { text: '', words: [], interim: true };
  }
}

export async function fetchEdgeTTSAudio(text, voice = 'es-ES-AlvaroNeural', rate = '+0%', pitch = '+0Hz', signal, grammaticalForm = 'masculine', language = 'es-ES') {
  try {
    const res = await fetch(`${API_BASE}/tts`, {
      method: 'POST',
      headers: deviceHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ text, voice, rate, pitch, grammatical_form: grammaticalForm, language }),
      signal: withTimeout(signal, ttsTimeoutMs(text)),
    });

    if (!res.ok) {
      if (res.status === 401) window.dispatchEvent(new Event('vocalis:unauthorized'));
      throw new Error(`TTS generation failed: ${res.status}`);
    }
    return await res.blob();
  } catch (err) {
    return rethrowTtsError(err, signal);
  }
}

export async function fetchStreamingTTSAudio(text, signal, language = 'es-ES') {
  const targetLanguage = language || 'es-ES';
  const payload = targetLanguage === 'es-ES'
    ? { text, voice: 'qwen-clone', language: 'es-ES' }
    : { text, voice: 'qwen-clone', language: targetLanguage };
  // Only time-to-first-byte is bounded here; once the stream starts, the caller's
  // own signal (forwarded below) and the playback watchdog govern it.
  const streamController = new AbortController();
  const timer = setTimeout(
    () => streamController.abort(new DOMException('Timed out', 'TimeoutError')),
    ttsTimeoutMs(text),
  );
  const onAbort = () => streamController.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  let res;
  try {
    res = await fetch(`${API_BASE}/tts/stream`, {
      method: 'POST',
      headers: deviceHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
      signal: streamController.signal,
    });
  } catch (err) {
    signal?.removeEventListener('abort', onAbort);
    return rethrowTtsError(err, signal);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    signal?.removeEventListener('abort', onAbort);
    if (res.status === 401) window.dispatchEvent(new Event('vocalis:unauthorized'));
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || `Streaming TTS failed: ${res.status}`);
  }
  if (!res.body) {
    signal?.removeEventListener('abort', onAbort);
    const unsupported = new Error('Streamed audio is not supported by this browser.');
    unsupported.code = 'stream_unsupported';
    throw unsupported;
  }
  return res;
}

export async function logConversationTurn({ sender, text, speaker_label, time, mode, metadata }) {
  try {
    const res = await fetch(`${API_BASE}/audit/log`, {
      method: 'POST',
      headers: deviceHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        sender,
        text,
        speaker_label: speaker_label || null,
        time: time || null,
        mode: mode || null,
        metadata: metadata || null,
      }),
    });
    if (!res.ok) throw new Error(`Audit logging failed: ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('Failed to log conversation turn:', err);
    return { status: 'failed', error: err.message };
  }
}

export async function fetchAuditLogs(limit = 100) {
  try {
    const res = await fetch(`${API_BASE}/audit/logs?limit=${encodeURIComponent(limit)}`, {
      headers: deviceHeaders(),
    });
    if (!res.ok) throw new Error(`Fetch audit logs failed: ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('Failed to fetch audit logs:', err);
    return { client_id: getClientId(), count: 0, entries: [] };
  }
}

export async function exportAuditTranscript() {
  const res = await fetch(`${API_BASE}/audit/export`, {
    headers: deviceHeaders(),
  });
  if (!res.ok) throw new Error(`Export audit transcript failed: ${res.status}`);
  return await res.text();
}

export async function clearAuditLogs() {
  const res = await fetch(`${API_BASE}/audit/logs`, {
    method: 'DELETE',
    headers: deviceHeaders(),
  });
  if (!res.ok) throw new Error(`Clear audit logs failed: ${res.status}`);
  return await res.json();
}

export async function fetchAgentState() {
  try {
    const res = await fetch(`${API_BASE}/agent/state`);
    if (!res.ok) throw new Error(`Failed to fetch agent state: ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('Agent state fetch failed:', err);
    return {
      light: { state: 'off', color: 'green', brightness: 100 },
      calendar_events: [],
      action_log: [],
    };
  }
}

export async function processAgentMessage(text, userContext = '', history = []) {
  try {
    const res = await fetch(`${API_BASE}/agent/process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        user_context: userContext || null,
        history,
      }),
    });
    if (!res.ok) throw new Error(`Agent process failed: ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('Agent process failed:', err);
    return { status: 'error', tool_calls: [], state: null };
  }
}

export async function setAgentLight({ state, color = 'green', brightness = 100 }) {
  try {
    const res = await fetch(`${API_BASE}/agent/light`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state, color, brightness }),
    });
    if (!res.ok) throw new Error(`Set agent light failed: ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('Set agent light error:', err);
    return { status: 'error', light: { state, color, brightness } };
  }
}

export async function addAgentCalendarEvent({ title, date, time, description }) {
  try {
    const res = await fetch(`${API_BASE}/agent/calendar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, date, time, description }),
    });
    if (!res.ok) throw new Error(`Add agent calendar event failed: ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('Add agent calendar event error:', err);
    return { status: 'error' };
  }
}

export async function deleteAgentCalendarEvent(eventId) {
  try {
    const res = await fetch(`${API_BASE}/agent/calendar/${encodeURIComponent(eventId)}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error(`Delete agent calendar event failed: ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('Delete agent calendar event error:', err);
    return { status: 'error' };
  }
}

export async function updateAgentContext(context, action = 'replace', currentContext = '') {
  try {
    const res = await fetch(`${API_BASE}/agent/context`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context, action, current_context: currentContext }),
    });
    if (!res.ok) throw new Error(`Update agent context failed: ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('Update agent context error:', err);
    return { status: 'error' };
  }
}

// ==============================================================================
// Planning Mode API Services (Visual & Guided Techniques)
// ==============================================================================

export async function fetchPlanContinuations({
  recipient = 'general',
  pictograms = [],
  tone = 'natural',
  grammaticalForm = 'masculine',
  userContext = '',
  count = 5,
  language = 'es-ES',
  signal,
}) {
  try {
    const res = await fetch(`${API_BASE}/plan/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        type: 'continuations',
        recipient,
        pictograms,
        tone,
        grammatical_form: grammaticalForm,
        count,
        user_context: userContext || null,
        language,
      }),
    });
    if (!res.ok) throw new Error(`Plan continuations failed: ${res.status}`);
    return await res.json();
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    console.warn('Backend plan continuations failed, using client fallback:', err);
    const pictoStr = pictograms.map(p => String(p ?? '').trim()).filter(Boolean).join(', ');
    // Pictogram labels are capitalised nouns ("Dolor"); lowercase them inside sentences.
    const pictoLower = pictoStr.toLocaleLowerCase(isEnglishLocale(language) ? 'en' : 'es');
    if (isEnglishLocale(language)) {
      let fallback = [
        `I want to talk calmly about ${pictoLower || 'this topic'}.`,
        'Could you help me with this when you have a moment?',
        'It feels important to share what I need right now.',
        'I prepared these ideas with my communicator.',
        'I have a question about how we can handle this.',
      ];
      if (recipient === 'medico') {
        fallback = [
          pictoStr
            ? `I would like to talk to you about this: ${pictoLower}. I have noticed it for a few days.`
            : 'I have been feeling pain or discomfort for a few days.',
          'Could you check whether my current medication is the right fit?',
          'The discomfort gets worse at night and makes it hard to rest.',
          'I would like to know what treatment or test you recommend.',
          'I prepared these notes to explain my symptoms clearly.',
        ];
      } else if (recipient === 'familia') {
        fallback = [
          `I wanted to talk with you about ${pictoLower || 'things at home'}.`,
          'Could you help me with something when you have a free moment?',
          'I need to rest quietly at home for a bit, please.',
          'I would love for us to plan something together.',
          'Thank you so much for your help and for being here with me.',
        ];
      } else if (recipient === 'amigo') {
        fallback = [
          `Hi! I wanted to tell you about ${pictoLower || 'something I have been thinking about'}.`,
          'Would you like to hang out and chat for a while?',
          'I really wanted to hear how things have been going for you lately.',
          'That sounds great, I am so glad we are catching up!',
          'Give me a moment while I prepare the next thing I want to say.',
        ];
      } else if (recipient === 'tienda') {
        fallback = [
          `Hello. I would like to ask for information about ${pictoLower || 'this item'}.`,
          'Could you tell me how much this costs, please?',
          'Do you have another size or option available?',
          'I will pay by card, thank you very much for your help.',
        ];
      }
      return {
        suggestions: fallback.slice(0, count),
        engine: 'client-offline',
        offline: true,
        recipient,
      };
    }
    // Offline client fallback (Spanish)
    let fallback = [
      `Quiero hablar sobre ${pictoLower || 'este asunto'} con calma.`,
      `¿Podrías ayudarme con esto cuando tengas un momento?`,
      `Me parece importante comentarte lo que necesito ahora.`,
      `He preparado estas ideas con mi comunicador.`,
      `Tengo una pregunta sobre cómo podemos hacer esto.`,
    ];
    if (recipient === 'medico') {
      fallback = [
        pictoStr
          ? `Quiero hablarle de esto: ${pictoLower}. Lo noto desde hace unos días.`
          : 'Tengo dolor o molestias desde hace días.',
        `¿Podría revisar si mi medicación actual es la adecuada?`,
        `Noto que el malestar empeora por las noches y me impide descansar.`,
        `Quisiera saber qué tratamiento o prueba me recomienda.`,
        `He preparado estas notas para explicarle mis síntomas con claridad.`,
      ];
    } else if (recipient === 'familia') {
      fallback = [
        `Quería comentaros algo sobre ${pictoLower || 'las cosas de casa'}.`,
        `¿Podéis ayudarme con una cosa cuando tengáis un momento libre?`,
        `Necesito descansar un poco tranquilo en casa, por favor.`,
        `Me gustaría que organizáramos un plan juntos.`,
        `Muchas gracias por vuestra ayuda y por estar conmigo.`,
      ];
    } else if (recipient === 'amigo') {
      fallback = [
        `¡Hola! Quería contarte algo sobre ${pictoLower || 'lo que he estado pensando'}.`,
        `¿Te apetece que quedemos un rato y charlemos tranquilos?`,
        `Tenía muchas ganas de saber cómo te van las cosas últimamente.`,
        `¡Qué buena idea, me alegro mucho de hablar contigo!`,
        `Dame un momento mientras preparo lo siguiente que te quiero decir.`,
      ];
    } else if (recipient === 'tienda') {
      fallback = [
        `Buenos días. Quisiera pedir información sobre ${pictoLower || 'este producto'}.`,
        `¿Podría decirme cuánto cuesta esto, por favor?`,
        `¿Tiene otra opción o talla diferente disponible?`,
        `Voy a pagar con tarjeta, muchas gracias por su ayuda.`,
      ];
    }
    return {
      suggestions: fallback.map(text => personalForm(text, grammaticalForm)),
      engine: 'client-offline',
      offline: true,
      recipient,
    };
  }
}

export async function fetchGuidedStoryboard({
  recipient = 'general',
  goal = '',
  tone = 'natural',
  grammaticalForm = 'masculine',
  userContext = '',
  language = 'es-ES',
  signal,
}) {
  const english = isEnglishLocale(language);
  const resolvedGoal = goal || (english ? 'Guided conversation' : 'Conversación guiada');
  try {
    const res = await fetch(`${API_BASE}/plan/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        type: 'storyboard',
        recipient,
        goal: resolvedGoal,
        tone,
        grammatical_form: grammaticalForm,
        user_context: userContext || null,
        language,
      }),
    });
    if (!res.ok) throw new Error(`Guided storyboard failed: ${res.status}`);
    return await res.json();
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    console.warn('Backend guided storyboard failed, using client fallback:', err);
    if (english) {
      const stages = [
        {
          id: 'apertura',
          title: '1. Greeting & Framing',
          options: [
            'Hello. I use an assisted communicator to speak.',
            'Hi there. I prepared a few notes so we can talk clearly.',
            'Hello. Thank you for your time and patience.',
          ],
        },
        {
          id: 'nucleo',
          title: '2. Main Message',
          options: [
            `The reason I wanted to talk is: ${resolvedGoal}.`,
            `I wanted to ask for your help regarding: ${resolvedGoal}.`,
            `I have been thinking about ${resolvedGoal} and wanted to hear your thoughts.`,
          ],
        },
        {
          id: 'seguimiento',
          title: '3. If They Ask for Details',
          options: [
            'I have the details ready if you need to know more.',
            'We can handle this in the simplest, most direct way.',
            'If now is not a good time, we can calmly look for another option.',
          ],
        },
        {
          id: 'cierre',
          title: '4. Closing & Thanks',
          options: [
            'Thank you very much for your attention and understanding.',
            'I am really glad we could talk this through calmly.',
            'Sounds like a plan. Talk soon and thank you!',
          ],
        },
      ];
      return { stages, engine: 'client-offline', offline: true, recipient, goal: resolvedGoal };
    }
    // Offline client fallback (Spanish)
    const stages = [
      {
        id: 'apertura',
        title: '1. Saludo y Encuadre',
        options: [
          personalForm('Hola, buenos días. Uso un comunicador asistido para expresarme.', grammaticalForm),
          personalForm('Buenas. He preparado unas notas para hablar de forma ordenada.', grammaticalForm),
          personalForm('Hola. Gracias por tu tiempo y por tu paciencia.', grammaticalForm),
        ],
      },
      {
        id: 'nucleo',
        title: '2. Mensaje Principal',
        options: [
          personalForm(`El motivo de hablar es: ${resolvedGoal}.`, grammaticalForm),
          personalForm(`Quería consultarte y pedirte ayuda con respecto a: ${resolvedGoal}.`, grammaticalForm),
          personalForm(`He estado pensando en ${resolvedGoal} y quería saber qué opinas.`, grammaticalForm),
        ],
      },
      {
        id: 'seguimiento',
        title: '3. Si me preguntan detalles',
        options: [
          personalForm('Tengo los detalles preparados por si necesitas saber más.', grammaticalForm),
          personalForm('Podemos hacerlo de la manera más sencilla y directa.', grammaticalForm),
          personalForm('Si no es posible ahora, podemos buscar otra alternativa con calma.', grammaticalForm),
        ],
      },
      {
        id: 'cierre',
        title: '4. Cierre y Agradecimiento',
        options: [
          personalForm('Muchas gracias por tu atención y comprensión.', grammaticalForm),
          personalForm('Me alegro mucho de que lo hayamos hablado tranquilamente.', grammaticalForm),
          personalForm('Quedamos así entonces. ¡Hasta pronto y gracias!', grammaticalForm),
        ],
      },
    ];
    return { stages, engine: 'client-offline', offline: true, recipient, goal: resolvedGoal };
  }
}

export async function fetchMeteringSummary() {
  try {
    const res = await fetch(`${API_BASE}/metering`, { headers: deviceHeaders() });
    if (!res.ok) throw new Error(`Metering fetch failed: ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('Error fetching metering:', err);
    return null;
  }
}

export async function resetMeteringStats() {
  try {
    const res = await fetch(`${API_BASE}/metering/reset`, {
      method: 'POST',
      headers: deviceHeaders(),
    });
    if (!res.ok) throw new Error(`Metering reset failed: ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('Error resetting metering:', err);
    return null;
  }
}




