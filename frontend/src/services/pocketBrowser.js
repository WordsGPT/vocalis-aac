// Pocket TTS runs in a Web Worker. Model weights are fetched by the visitor's browser.
export const POCKET_MODEL_VERSION = 'spanish-v3.3.0-28c044b';
let worker;
let ready;
let encodedReference;
let queue = Promise.resolve();
// Rejecters for every promise currently waiting on the worker, so a crashed
// worker never leaves a TTS call (and therefore the suspended mic) hanging.
const pendingRejects = new Set();

// Errors carry a stable `code` so the UI can translate them; messages are for logs only.
export function pocketError(code, detail = '') {
  const error = new Error(detail ? `Pocket TTS ${code}: ${detail}` : `Pocket TTS ${code}`);
  error.code = code;
  return error;
}

function resetWorker(reason) {
  const failed = worker;
  worker = null;
  ready = null;
  encodedReference = null;
  queue = Promise.resolve();
  try { failed?.terminate(); } catch { /* already gone */ }
  const rejecters = [...pendingRejects];
  pendingRejects.clear();
  rejecters.forEach(reject => reject(reason));
}

function attachCrashHandlers(target) {
  const onCrash = event => {
    if (worker !== target) return;
    console.warn('Pocket TTS worker failed:', event?.message || event?.type || event);
    resetWorker(pocketError('pocket_unavailable', event?.message || event?.type || ''));
  };
  target.addEventListener('error', onCrash);
  target.addEventListener('messageerror', onCrash);
}

function listen(type) {
  return new Promise((resolve, reject) => {
    const target = worker;
    const fail = error => { cleanup(); reject(error); };
    const onMessage = event => {
      if (event.data?.type === type) { cleanup(); resolve(event.data); }
      else if (event.data?.type === 'error') fail(pocketError('pocket_failed', event.data.error));
    };
    const cleanup = () => {
      pendingRejects.delete(fail);
      target?.removeEventListener('message', onMessage);
    };
    if (!target) { reject(pocketError('pocket_unavailable')); return; }
    pendingRejects.add(fail);
    target.addEventListener('message', onMessage);
  });
}

async function ensureReady() {
  if (ready) return ready;
  if (!globalThis.Worker || !globalThis.WebAssembly) throw pocketError('pocket_unsupported');
  worker = new Worker('./pocket/inference-worker.js', { type: 'module' });
  attachCrashHandlers(worker);
  ready = listen('loaded');
  worker.postMessage({ type: 'load' });
  try { await ready; }
  catch (error) { resetWorker(error); throw error; }
}

async function encodeReference(reference) {
  const buffer = await reference.arrayBuffer();
  const fingerprint = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))]
    .map(value => value.toString(16).padStart(2, '0')).join('');
  if (fingerprint === encodedReference) return;
  const view = new DataView(buffer);
  const count = Math.min(Math.floor((buffer.byteLength - 44) / 2), 24000 * 30);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i += 1) samples[i] = view.getInt16(44 + i * 2, true) / 32768;
  const done = listen('voice_encoded');
  worker.postMessage({ type: 'encode_voice', data: { audio: samples } }, [samples.buffer]);
  await done;
  encodedReference = fingerprint;
}

function wav(chunks) {
  const count = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const data = new ArrayBuffer(44 + count * 2);
  const view = new DataView(data);
  const label = (offset, value) => { for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i)); };
  label(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); label(8, 'WAVE');
  label(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true); view.setUint16(32, 2, true);
  view.setUint16(34, 16, true); label(36, 'data'); view.setUint32(40, count * 2, true);
  let offset = 44;
  for (const chunk of chunks) for (const sample of chunk) {
    view.setInt16(offset, Math.max(-32768, Math.min(32767, Math.round(sample * 32767))), true);
    offset += 2;
  }
  return new Blob([data], { type: 'audio/wav' });
}

async function runGeneration(text, reference, signal) {
  await ensureReady();
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  await encodeReference(reference);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const chunks = [];
  const target = worker;
  if (!target) throw pocketError('pocket_unavailable');
  return new Promise((resolve, reject) => {
    let error;
    const fail = problem => { cleanup(); reject(problem); };
    const onMessage = event => {
      if (event.data?.type === 'audio_chunk') chunks.push(event.data.data);
      else if (event.data?.type === 'error') error = pocketError('pocket_failed', event.data.error);
      else if (event.data?.type === 'stream_ended') {
        cleanup();
        if (signal?.aborted) reject(new DOMException('Aborted', 'AbortError'));
        else if (error) reject(error);
        else if (!chunks.length) reject(pocketError('pocket_no_audio'));
        else resolve(wav(chunks));
      }
    };
    const onAbort = () => { try { target.postMessage({ type: 'stop' }); } catch { /* worker gone */ } };
    const cleanup = () => {
      pendingRejects.delete(fail);
      target.removeEventListener('message', onMessage);
      signal?.removeEventListener('abort', onAbort);
    };
    pendingRejects.add(fail);
    target.addEventListener('message', onMessage);
    signal?.addEventListener('abort', onAbort, { once: true });
    target.postMessage({ type: 'generate', data: { text, voice: 'custom' } });
  });
}

export function generatePocketAudio(text, reference, signal) {
  const result = queue.catch(() => {}).then(() => runGeneration(text, reference, signal));
  queue = result;
  return result;
}
