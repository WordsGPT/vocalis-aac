import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  AAC_VOCABULARY,
  AAC_VOCABULARY_EN,
  BOARD_CATEGORIES,
  BOARD_CATEGORIES_EN,
  QUICK_PHRASES,
  QUICK_PHRASES_EN,
  CORE_STRIP,
  CORE_STRIP_EN,
  findTopicPictogram,
  getBoardCategories,
  getCoreStrip,
  getQuickPhrases,
  getTopicKeywordMap,
  getVocabulary,
  isDefaultQuickPhrases,
} from '../src/components/vocabulary.js';
import {
  applySuggestedSentence,
  composeSentence,
  personalForm,
  spokenTile,
  suggestSentence,
} from '../src/utils/spanish.js';
import {
  getOfflineSuggestions,
} from '../src/services/api.js';
import {
  buildAudioCacheKey,
  resolveBrowserUtteranceConfig,
  sortBrowserVoicesForLanguage,
} from '../src/hooks/useTTS.js';
import {
  normalizeSttLocale,
  reconcileLiveAndFinalResult,
} from '../src/hooks/useSpeechRecognition.js';
import { coreMessages } from '../src/i18n/coreMessages.js';
import { appLangToLocale, normalizeAppLang, t } from '../src/i18n/index.js';

const tiles = (...words) => words.map(text => ({ text, pictogram: 1 }));

test('i18n coreMessages and index helpers resolve Spanish, English, and interpolated params', () => {
  const esKeys = Object.keys(coreMessages.es).sort();
  const enKeys = Object.keys(coreMessages.en).sort();
  assert.deepEqual(enKeys, esKeys);
  for (const key of enKeys) {
    assert.ok(coreMessages.en[key].trim().length > 0, `Missing English value for ${key}`);
  }
  assert.equal(normalizeAppLang('en-US'), 'en');
  assert.equal(normalizeAppLang('es-ES'), 'es');
  assert.equal(normalizeAppLang(''), 'es');
  assert.equal(appLangToLocale('en'), 'en-US');
  assert.equal(appLangToLocale('es'), 'es-ES');
  assert.equal(t('en', 'app.directYes'), 'Yes');
  assert.equal(t('es', 'app.directYes'), 'Sí');
  assert.equal(t('en', 'app.aboutTopic', { topic: 'Coffee' }), 'About Coffee');
  assert.equal(t('es', 'app.aboutTopic', { topic: 'Café' }), 'Sobre Café');
});

test('vocabulary getters return localized Spanish and English sets with matching ARASAAC pictograms', () => {
  assert.equal(getVocabulary('es'), AAC_VOCABULARY);
  assert.equal(getVocabulary('en'), AAC_VOCABULARY_EN);
  assert.equal(getBoardCategories('es'), BOARD_CATEGORIES);
  assert.equal(getBoardCategories('en'), BOARD_CATEGORIES_EN);
  assert.equal(getQuickPhrases('es'), QUICK_PHRASES);
  assert.equal(getQuickPhrases('en'), QUICK_PHRASES_EN);
  assert.equal(getCoreStrip('es'), CORE_STRIP);
  assert.equal(getCoreStrip('en'), CORE_STRIP_EN);

  // Every Spanish category exists in English with matching item counts and pictogram IDs
  assert.deepEqual(Object.keys(AAC_VOCABULARY_EN), Object.keys(AAC_VOCABULARY));
  for (const cat of Object.keys(AAC_VOCABULARY)) {
    assert.equal(AAC_VOCABULARY_EN[cat].length, AAC_VOCABULARY[cat].length, `Category length mismatch: ${cat}`);
    if (cat !== 'connectors') {
      assert.deepEqual(
        AAC_VOCABULARY_EN[cat].map(t => t.pictogram),
        AAC_VOCABULARY[cat].map(t => t.pictogram),
        `Pictogram ID mismatch in ${cat}`,
      );
    }
  }

  assert.equal(isDefaultQuickPhrases(QUICK_PHRASES), true);
  assert.equal(isDefaultQuickPhrases(QUICK_PHRASES_EN), true);
  assert.equal(isDefaultQuickPhrases([{ text: 'Custom phrase', pictogram: 1 }]), false);

  // Topic pictogram lookup works for English and Spanish keywords
  assert.equal(findTopicPictogram('Doctor', 'en'), 6561);
  assert.equal(findTopicPictogram('Coffee', 'en'), 2296);
  assert.equal(findTopicPictogram('Hospital', 'en'), 6523);
  assert.equal(findTopicPictogram('Médico', 'es'), 6561);
  assert.ok(getTopicKeywordMap('en').doctor === 6561);
});

test('English sentence composition and personalForm bypass Spanish inflection', () => {
  assert.equal(personalForm('Estoy cansado.', 'feminine', 'es'), 'Estoy cansada.');
  assert.equal(personalForm("I'm tired.", 'feminine', 'en'), "I'm tired.");
  assert.equal(spokenTile(tiles('We'), { text: 'Want', pictogram: 5441 }, 'en'), 'Want');

  assert.equal(composeSentence(tiles('I', 'Want', 'Go', 'Bathroom'), 'en'), 'I want to go to the bathroom');
  assert.equal(suggestSentence(tiles('I', 'Want', 'Go', 'Bathroom'), 'en'), 'I want to go to the bathroom.');
  assert.equal(composeSentence(tiles('I', 'Want', 'Water'), 'en'), 'I want water');

  const original = [
    { text: 'I', pictogram: 6632 },
    { text: 'Want', pictogram: 5441 },
    { text: 'Go', pictogram: 8142 },
    { text: 'Bathroom', pictogram: 6929 },
  ];
  const applied = applySuggestedSentence(original, 'I want to go to the bathroom.', 'en');
  assert.deepEqual(
    applied.filter(s => s.pictogram).map(s => s.pictogram),
    [6632, 5441, 8142, 6929],
  );
});

test('Offline suggestions, TTS voice resolution, and STT helpers support English without breaking Spanish defaults', () => {
  const enReply = getOfflineSuggestions(6, 'masculine', 'reply', 'en-US');
  assert.equal(enReply.suggestions.length, 6);
  assert.match(enReply.direct_yes, /^Yes/i);
  assert.match(enReply.direct_no, /^No/i);

  const enSpeak = getOfflineSuggestions(6, 'masculine', 'speak', 'en-US');
  assert.equal(enSpeak.suggestions.length, 6);
  assert.match(enSpeak.suggestions[0], /idea/i);

  const voices = [
    { voiceURI: 'es-es-1', name: 'Mónica', lang: 'es-ES', default: false },
    { voiceURI: 'en-gb-1', name: 'Daniel', lang: 'en-GB', default: false },
    { voiceURI: 'en-us-1', name: 'Samantha', lang: 'en-US', default: true },
  ];
  const resolvedEn = resolveBrowserUtteranceConfig(voices, '', 'en-US');
  assert.equal(resolvedEn.voice?.voiceURI, 'en-us-1');
  assert.equal(resolvedEn.lang, 'en-US');

  const sortedEn = sortBrowserVoicesForLanguage(voices, 'en-US');
  assert.deepEqual(sortedEn.map(v => v.voiceURI), ['en-us-1', 'en-gb-1', 'es-es-1']);

  const esKey = buildAudioCacheKey({ clientId: 'c1', text: 'Hello', language: 'es-ES' });
  const enKey = buildAudioCacheKey({ clientId: 'c1', text: 'Hello', language: 'en-US' });
  assert.notEqual(esKey, enKey);

  assert.equal(normalizeSttLocale('en'), 'en-US');
  assert.equal(normalizeSttLocale('en-US'), 'en-US');

  const recoveredEn = reconcileLiveAndFinalResult({ text: '' }, 'How are you doing today?', 'en-US');
  assert.equal(recoveredEn.turns[0].speaker_label, 'Unidentified voice');
});

test('Startup language modal and LanguageProvider are wired in App.jsx', () => {
  const appSrc = fs.readFileSync(path.resolve('src/App.jsx'), 'utf8');
  assert.match(appSrc, /LanguageStartupModal/);
  assert.match(appSrc, /LanguageProvider/);
  assert.match(appSrc, /LANGUAGE_STORAGE_KEY/);
  assert.match(appSrc, /switchAppLanguage/);
});
