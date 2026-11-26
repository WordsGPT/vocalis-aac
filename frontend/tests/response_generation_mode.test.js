import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

test('Response generation mode defaults to manual and includes auto toggle and prominent button', () => {
  const appSrc = fs.readFileSync(path.resolve('src/App.jsx'), 'utf-8');
  const boardSrc = fs.readFileSync(path.resolve('src/components/CommunicationBoard.jsx'), 'utf-8');
  const settingsSrc = fs.readFileSync(path.resolve('src/components/SettingsModal.jsx'), 'utf-8');
  const cssSrc = fs.readFileSync(path.resolve('src/components/communication.css'), 'utf-8');

  // 1. DEFAULT_SETTINGS in App.jsx should default responseGenerationMode to 'manual'
  assert.match(appSrc, /responseGenerationMode:\s*'manual'/);

  // 2. Settings parsing in App.jsx should default to 'manual'
  assert.match(appSrc, /responseGenerationMode:\s*stored\.responseGenerationMode_v2\s*\?\s*\(stored\.responseGenerationMode_v2\s*===\s*'auto'\s*\?\s*'auto'\s*:\s*'manual'\)\s*:\s*'manual'/);

  // 3. CommunicationBoard receives onUpdateSettings
  assert.match(appSrc, /onUpdateSettings=\{handleUpdateSettings\}/);

  // 4. CommunicationBoard contains prominent generate button and auto toggle switch
  assert.match(boardSrc, /aac-auto-toggle-btn/);
  assert.match(boardSrc, /aac-generate-prominent/);
  assert.match(boardSrc, /handleToggleAutoMode/);

  // 5. SettingsModal has manual as default option
  assert.match(settingsSrc, /value=\{settings\.responseGenerationMode \|\| 'manual'\}/);
  assert.match(settingsSrc, /<option value="manual">/);

  // 6. CSS includes prominent button and auto toggle classes
  assert.match(cssSrc, /\.aac-generate-control-group/);
  assert.match(cssSrc, /\.aac-auto-toggle-btn/);
  assert.match(cssSrc, /\.aac-generate-prominent/);
  assert.match(cssSrc, /\.aac-auto-toggle-switch/);

  // 7. In manual mode, incoming partner speech must NOT clear previous suggestions
  assert.doesNotMatch(appSrc, /if\s*\(\s*settings\.responseGenerationMode\s*===\s*'manual'\s*&&\s*isAutoSpeech\s*\)\s*\{\s*clearSuggestions\(\);/);

  // 8. Auto toggle button must never be hidden with display: none on mobile/compact layouts
  assert.doesNotMatch(cssSrc, /\.aac-auto-toggle-btn\s*\{[^}]*display:\s*none/);
});

test('Default TTS uses fastest high-quality neural voice when no cloned voice is ready', () => {
  const appSrc = fs.readFileSync(path.resolve('src/App.jsx'), 'utf-8');
  const ttsSrc = fs.readFileSync(path.resolve('src/hooks/useTTS.js'), 'utf-8');

  assert.match(appSrc, /export function getDefaultFastVoiceId/);
  assert.match(appSrc, /edgeVoiceId:\s*'es-ES-AlvaroNeural'/);
  assert.match(ttsSrc, /const ttsMode = settings\.ttsMode \|\| 'edge-tts'/);
  assert.match(ttsSrc, /grammaticalForm === 'feminine' \? 'es-ES-ElviraNeural' : 'es-ES-AlvaroNeural'/);
});
