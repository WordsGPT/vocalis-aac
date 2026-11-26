import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isCastilianSpanishLocale,
  resolveBrowserUtteranceConfig,
  sortBrowserVoicesCastilianFirst,
} from '../src/hooks/useTTS.js';
import { normalizeSttLocale } from '../src/hooks/useSpeechRecognition.js';

test('Web Speech strictly prioritizes Castilian Spanish (es-ES) over es-US and es-MX regardless of list order', () => {
  const voices = [
    { voiceURI: 'en-us-1', name: 'Google US English', lang: 'en-US', default: true },
    { voiceURI: 'es-us-1', name: 'Google español de Estados Unidos', lang: 'es-US', default: false },
    { voiceURI: 'es-mx-1', name: 'Microsoft Sabina - Spanish (Mexico)', lang: 'es-MX', default: false },
    { voiceURI: 'es-es-1', name: 'Mónica (España)', lang: 'es-ES', default: false },
  ];

  const resolved = resolveBrowserUtteranceConfig(voices, '');
  assert.equal(resolved.voice?.voiceURI, 'es-es-1');
  assert.equal(resolved.lang, 'es-ES');

  // Also handles underscore locale tags (es_ES) and prefers default among es-ES voices
  const multiSpain = [
    { voiceURI: 'es-mx-1', name: 'Paulina', lang: 'es-MX', default: true },
    { voiceURI: 'es-es-a', name: 'Jorge', lang: 'es_ES', default: false },
    { voiceURI: 'es-es-b', name: 'Mónica', lang: 'es-ES', default: true },
  ];
  const resolvedMulti = resolveBrowserUtteranceConfig(multiSpain, '');
  assert.equal(resolvedMulti.voice?.voiceURI, 'es-es-b');
  assert.equal(resolvedMulti.lang, 'es-ES');
  assert.equal(isCastilianSpanishLocale('es-ES'), true);
  assert.equal(isCastilianSpanishLocale('es_ES'), true);
  assert.equal(isCastilianSpanishLocale('es-US'), false);
  assert.equal(isCastilianSpanishLocale('es-MX'), false);
});

test('Web Speech prefers bare es over es-MX/es-US, never forces en-US voice onto Spanish, and respects explicit user override', () => {
  // Bare 'es' preferred ahead of Latin American regional voices when es-ES is absent
  const bareAndLatam = [
    { voiceURI: 'es-us-1', name: 'Español EE. UU.', lang: 'es-US' },
    { voiceURI: 'es-bare', name: 'Spanish Generic', lang: 'es' },
  ];
  const bareResolved = resolveBrowserUtteranceConfig(bareAndLatam, '');
  assert.equal(bareResolved.voice?.voiceURI, 'es-bare');
  assert.equal(bareResolved.lang, 'es-ES');

  // Only English voices installed -> voice is null and utterance.lang stays es-ES
  const englishOnly = [{ voiceURI: 'en-1', name: 'English', lang: 'en-US', default: true }];
  const noEsResolved = resolveBrowserUtteranceConfig(englishOnly, '');
  assert.equal(noEsResolved.voice, null);
  assert.equal(noEsResolved.lang, 'es-ES');

  // Explicit user selection in Settings is respected
  const explicit = resolveBrowserUtteranceConfig(
    [
      { voiceURI: 'es-es-1', name: 'Mónica', lang: 'es-ES' },
      { voiceURI: 'es-mx-1', name: 'Dalia', lang: 'es-MX' },
    ],
    'es-mx-1',
  );
  assert.equal(explicit.voice?.voiceURI, 'es-mx-1');
  assert.equal(explicit.lang, 'es-MX');
});

test('sortBrowserVoicesCastilianFirst orders es-ES voices ahead of es-MX, es-US, and non-Spanish voices', () => {
  const unsorted = [
    { voiceURI: 'en-us', lang: 'en-US' },
    { voiceURI: 'es-us', lang: 'es-US' },
    { voiceURI: 'es-es-2', lang: 'es-ES', default: false },
    { voiceURI: 'es-bare', lang: 'es' },
    { voiceURI: 'es-es-1', lang: 'es-ES', default: true },
  ];
  const sorted = sortBrowserVoicesCastilianFirst(unsorted);
  assert.deepEqual(
    sorted.map(v => v.voiceURI),
    ['es-es-1', 'es-es-2', 'es-bare', 'es-us', 'en-us'],
  );
});

test('STT, App, SettingsModal, and API defaults unambiguously target Castilian Spanish (es-ES)', () => {
  assert.equal(normalizeSttLocale(''), 'es-ES');
  assert.equal(normalizeSttLocale('es'), 'es-ES');
  assert.equal(normalizeSttLocale('es_ES'), 'es-ES');
  assert.equal(normalizeSttLocale('es-ES'), 'es-ES');
  assert.equal(normalizeSttLocale('es-MX'), 'es-MX');
  assert.equal(normalizeSttLocale('en-US'), 'en-US');

  const appSrc = fs.readFileSync(path.resolve('src/App.jsx'), 'utf8');
  const settingsSrc = fs.readFileSync(path.resolve('src/components/SettingsModal.jsx'), 'utf8');
  const apiSrc = fs.readFileSync(path.resolve('src/services/api.js'), 'utf8');

  assert.match(appSrc, /edgeVoiceId:\s*'es-ES-AlvaroNeural'/);
  assert.match(appSrc, /sttLang:\s*'es-ES'/);
  assert.match(appSrc, /\^es\[-_\]es\$\/i/);
  assert.match(settingsSrc, /Automática · Español de España \(es-ES\)/);
  assert.match(settingsSrc, /sortBrowserVoicesCastilianFirst/);
  assert.match(apiSrc, /language\s*=\s*'es-ES'/);
  assert.match(apiSrc, /language:\s*'es-ES'/);
});
