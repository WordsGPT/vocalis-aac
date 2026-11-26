// Only adapt known self-descriptions; never rewrite arbitrary nouns or user drafts.
const isEnglishLang = (lang) => String(lang || '').trim().toLowerCase().startsWith('en');

const adjectives = [
  'contento', 'enfadado', 'nervioso', 'tranquilo', 'sorprendido', 'aburrido',
  'preocupado', 'emocionado', 'solo', 'cansado', 'mareado', 'seguro',
  'ocupado', 'listo', 'agotado', 'agradecido', 'encantado', 'interesado',
  'cómodo', 'incómodo', 'enfermo', 'resfriado', 'relajado', 'agobiado',
  'frustrado', 'motivado', 'animado', 'desanimado', 'aliviado', 'confundido',
  'convencido', 'dispuesto', 'preparado', 'satisfecho', 'orgulloso',
  'asustado', 'angustiado', 'estresado', 'dormido', 'despierto', 'sentado',
  'tumbado', 'acostado', 'callado', 'concentrado', 'distraído', 'dolorido',
  'harto', 'molesto', 'atento', 'incluido', 'invitado', 'perdido', 'alérgico',
];
const personalVerbs = '(?:estoy|me siento|no estoy|aún no estoy|todavía no estoy|ya estoy|me quedo|me encuentro|sigo|vine|llegué|soy|no soy|descansar(?:\\s+un\\s+poco)?|^un poco|^muy|^bastante)';
const personalIntensifiers = '(?:(?:muy|totalmente|un poco|bastante|demasiado|tan|más|algo|súper|bien|completamente|realmente)\\s+)*';

export function personalForm(text, form = 'masculine', lang = 'es') {
  if (!text || form !== 'feminine' || isEnglishLang(lang)) return text;
  const endings = adjectives.join('|');
  const adapted = text.replace(
    new RegExp(`(\\b${personalVerbs}\\s+${personalIntensifiers})(${endings})\\b`, 'gi'),
    (_, prefix, adjective) => {
      const femEnding = adjective.endsWith('O') ? 'A' : 'a';
      return prefix + adjective.slice(0, -1) + femEnding;
    }
  );
  // Also adapt standalone adjective tiles (e.g. "Cansado", "Contento")
  return adapted.replace(
    new RegExp(`^(\\s*)(${endings})([.!?]?\\s*)$`, 'i'),
    (_, lead, adjective, tail) => {
      const femEnding = adjective.endsWith('O') ? 'A' : 'a';
      return lead + adjective.slice(0, -1) + femEnding + tail;
    }
  );
}

const irregular = {
  quiero: ['quiero', 'quieres', 'queremos'],
  necesito: ['necesito', 'necesitas', 'necesitamos'],
  puedo: ['puedo', 'puedes', 'podemos'],
  tengo: ['tengo', 'tienes', 'tenemos'],
  ir: ['voy', 'vas', 'vamos'],
  venir: ['vengo', 'vienes', 'venimos'],
  hacer: ['hago', 'haces', 'hacemos'],
  dar: ['doy', 'das', 'damos'],
  poner: ['pongo', 'pones', 'ponemos'],
  salir: ['salgo', 'sales', 'salimos'],
  jugar: ['juego', 'juegas', 'jugamos'],
  cerrar: ['cierro', 'cierras', 'cerramos'],
  empezar: ['empiezo', 'empiezas', 'empezamos'],
  elegir: ['elijo', 'eliges', 'elegimos'],
  dormir: ['duermo', 'duermes', 'dormimos'],
  coger: ['cojo', 'coges', 'cogemos'],
};

const subjects = { yo: 0, 'tú': 1, nosotros: 2 };
const boardVerbs = new Set([
  ...Object.keys(irregular), 'jugar', 'mirar', 'escuchar', 'hablar', 'comprar',
  'trabajar', 'estudiar', 'abrir', 'cerrar', 'coger', 'esperar', 'elegir',
  'cambiar', 'empezar', 'terminar', 'descansar', 'comer', 'beber', 'caminar',
  'leer', 'escribir', 'dormir', 'quitar',
]);

export function verbForSubject(verb, subject) {
  const person = subjects[subject?.toLocaleLowerCase('es')];
  if (person === undefined) return verb;
  const lower = verb.toLocaleLowerCase('es');
  if (irregular[lower]) return irregular[lower][person];
  if (!/^(?:[a-záéíóúñ]+)(?:ar|er|ir)$/.test(lower)) return verb;
  const ending = lower.slice(-2);
  const stem = lower.slice(0, -2);
  const endings = {
    ar: ['o', 'as', 'amos'],
    er: ['o', 'es', 'emos'],
    ir: ['o', 'es', 'imos'],
  };
  return stem + endings[ending][person];
}

function wordForSubject(segments, index) {
  if (!boardVerbs.has(segments[index].text.toLocaleLowerCase('es'))) return segments[index].text;
  const previous = segments.slice(0, index).filter(item => item.text.toLocaleLowerCase('es') !== 'no');
  if (previous.length !== 1) return segments[index].text;
  return verbForSubject(segments[index].text, previous[0].text);
}

export function spokenTile(segments, tile, lang = 'es') {
  if (isEnglishLang(lang)) return tile?.text || '';
  return wordForSubject([...segments, tile], segments.length);
}

function normalizeSentenceComparison(text, lang = 'es') {
  const locale = isEnglishLang(lang) ? 'en' : 'es';
  return (text || '')
    .trim()
    .replace(/^[¡¿]+|[.!?…]+$/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase(locale);
}

function buildEnglishGrammaticalText(segments) {
  const words = segments.map((item) => {
    const raw = item.text || '';
    if (item.pictogram === 9837) return raw;
    if (/^i(?:\s|$|')/i.test(raw)) {
      return raw.replace(/^i\b/i, 'I');
    }
    return raw.toLocaleLowerCase('en');
  });
  let text = words.join(' ');
  text = text
    .replace(/\b(want|need)\s+(go|eat|drink|rest|sleep|play|read|write|talk|listen|walk|study|work)\b/gi, '$1 to $2')
    .replace(/\bgo\s+(bathroom|park|store|restaurant|hospital|kitchen|living room|bedroom)\b/gi, 'go to the $1')
    .replace(/\bgo\s+(school|work)\b/gi, 'go to $1')
    .replace(/\bgo\s+to\s+home\b/gi, 'go home')
    .replace(/\bi\b/g, 'I');
  return text;
}

function buildGrammaticalText(segments, lang = 'es') {
  if (isEnglishLang(lang)) return buildEnglishGrammaticalText(segments);
  const words = segments.map((item, index) => {
    const conjugated = wordForSubject(segments, index);
    return item.pictogram === 9837 ? conjugated : conjugated.toLocaleLowerCase('es');
  });
  let text = words.join(' ');
  text = text.replace(/\b(ir|voy|vas|vamos) (baño|parque|colegio|trabajo|hospital|restaurante|salón)\b/gi, '$1 al $2')
    .replace(/\b(ir|voy|vas|vamos) (tienda|cocina|calle)\b/gi, '$1 a la $2')
    .replace(/\b(ir|voy|vas|vamos) casa\b/gi, '$1 a casa')
    .replace(/\ba el\b/gi, 'al').replace(/\bde el\b/gi, 'del');
  return text;
}

// Compose known board words; preserve free text and complete phrases exactly.
export function composeSentence(segments, lang = 'es') {
  if (!segments.length) return '';
  const original = segments.map(item => item.text).join(' ');
  if (segments.some(item => !item.pictogram && !item.connector) ||
      segments.some(item => /[.!?¿¡]/.test(item.text))) return original;

  const text = buildGrammaticalText(segments, lang);
  if (text === original) return original;
  const locale = isEnglishLang(lang) ? 'en' : 'es';
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

export function isRedundantSuggestion(draft, candidate, lang = 'es') {
  if (!candidate || !candidate.trim()) return true;
  return normalizeSentenceComparison(draft, lang) === normalizeSentenceComparison(candidate, lang);
}

export function suggestSentence(segments, lang = 'es') {
  if (!segments?.length) return '';
  if (!segments.some(item => item.pictogram) || segments.some(item => /[.!?¿¡]/.test(item.text))) {
    return '';
  }
  const original = segments.map(item => item.text).join(' ');
  const text = buildGrammaticalText(segments, lang);
  const locale = isEnglishLang(lang) ? 'en' : 'es';
  const composed = text === original ? original : text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
  if (!composed || normalizeSentenceComparison(composed, lang) === normalizeSentenceComparison(original, lang)) {
    return '';
  }
  return /[.!?]$/.test(composed) ? composed : composed + '.';
}

export function applySuggestedSentence(segments, improved, lang = 'es') {
  const trimmed = (improved || '').trim();
  if (!trimmed) return [];
  if (!Array.isArray(segments) || !segments.some(item => item?.pictogram)) {
    return [{ text: trimmed }];
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const sourceSegments = segments.flatMap(item => {
    if (item?.pictogram || item?.connector) return [item];
    return (item?.text || '').split(/\s+/).filter(Boolean).map(w => ({ text: w }));
  });
  if (!sourceSegments.length) return [{ text: trimmed }];

  const english = isEnglishLang(lang);
  const locale = english ? 'en' : 'es';
  const insertedConnectors = english
    ? new Set(['to', 'the', 'a', 'an', 'at', 'in', 'for'])
    : new Set(['a', 'al', 'la', 'el', 'del']);
  const result = [];
  let segIdx = 0;

  for (let tIdx = 0; tIdx < tokens.length; tIdx += 1) {
    const tok = tokens[tIdx];
    const cleanTok = tok.replace(/^[¡¿]+|[.!?…,;:]+$/g, '').toLocaleLowerCase(locale);
    const currentSeg = sourceSegments[segIdx];

    if (!currentSeg) {
      if (result.length > 0) {
        result[result.length - 1] = {
          ...result[result.length - 1],
          text: `${result[result.length - 1].text} ${tok}`,
        };
      } else {
        result.push({ text: tok });
      }
      continue;
    }

    const segNorm = currentSeg.text.replace(/^[¡¿]+|[.!?…,;:]+$/g, '').toLocaleLowerCase(locale);
    const remainingTokens = tokens.length - tIdx;
    const remainingSegs = sourceSegments.length - segIdx;

    if (
      remainingTokens > remainingSegs &&
      insertedConnectors.has(cleanTok) &&
      cleanTok !== segNorm
    ) {
      result.push({ text: tok, connector: true });
    } else {
      result.push({
        ...currentSeg,
        text: tok,
      });
      segIdx += 1;
    }
  }

  while (segIdx < sourceSegments.length) {
    result.push({ ...sourceSegments[segIdx] });
    segIdx += 1;
  }

  return result;
}
