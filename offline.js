/* Mars Jarvis offline mode: brain (Gemma 4), ears (Moonshine), wake word (hey jarvis).
   Loads after app.js. Online behaviour is left exactly as it was. */
(function () {
'use strict';
const TF = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
const OWW = 'https://cdn.jsdelivr.net/npm/openwakeword-wasm-browser@0.1.1/';
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.23.2/dist/ort.wasm.min.mjs';
const BRAIN = 'onnx-community/Qwen3-0.6B-ONNX';
const EARS = 'onnx-community/moonshine-base-ONNX';

let force = false, offOn = false, busy = false;
let lib = null, brainP = null, earsP = null, wakeP = null, wakeEng = null;
const mem = [];

const msg = m => { try { toast(m); } catch (e) {} };
const isOff = () => force || !navigator.onLine;
const talking = () => { try { return !!speaking; } catch (e) { return false; } };
function ui(t, c) {
  try {
    const o = document.querySelector('#orb');
    if (o) o.className = 'orb' + (c ? ' ' + c : '');
    const s = document.querySelector('#state');
    if (s) s.textContent = t;
  } catch (e) {}
}
function prog(name) {
  let last = 0;
  return p => {
    if (p && p.status === 'progress' && Date.now() - last > 1500) {
      last = Date.now();
      msg('Downloading ' + name + ' ' + Math.round(p.progress || 0) + '%');
    }
  };
}

/* ---------- loaders (each downloads once, then comes from the phone) ---------- */
const T = () => lib || (lib = import(TF).catch(e => { lib = null; throw e; }));
const loadBrain = () => brainP || (brainP = T().then(t =>
  t.pipeline('text-generation', BRAIN, { dtype: 'q4f16', device: 'webgpu', progress_callback: prog('brain') })
).catch(e => { brainP = null; throw e; }));
const loadEars = () => earsP || (earsP = T().then(t =>
  t.pipeline('automatic-speech-recognition', EARS, { progress_callback: prog('ears') })
).catch(e => { earsP = null; throw e; }));
const loadWake = () => wakeP || (wakeP = (async () => {
  const r = await fetch(OWW + 'src/WakeWordEngine.js');
  if (!r.ok) throw new Error('wake word code ' + r.status);
  const code = (await r.text()).replace(/from\s+['"]onnxruntime-web['"]/, "from '" + ORT + "'");
  const mod = await import(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  const eng = new mod.WakeWordEngine({ keywords: ['hey_jarvis'], baseAssetUrl: OWW + 'models', detectionThreshold: 0.5 });
  await eng.load();
  eng.on('detect', onWake);
  eng.on('error', e => console.warn('wake word', e));
  wakeEng = eng;
  return eng;
})().catch(e => { wakeP = null; throw e; }));

/* ---------- brain ---------- */
function clean(a) {
  return String(a || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/[*#`_]/g, '').trim();
}
async function think(q) {
  const g = await loadBrain();
  const notes = (db.notes || []).slice(-15).map(n => '- ' + n.text).join('\n');
  const tasks = (db.tasks || []).filter(x => !x.done).slice(0, 20).map(x => '- ' + x.text + ' (' + x.priority + ')').join('\n');
  const sys = 'You are Jarvis, a loyal and concise voice assistant running offline on a phone. ' +
    'Answer in one to three short spoken sentences, no markdown. Say so if you are not sure.' +
    (notes ? '\nThe user\'s notes:\n' + notes : '') + (tasks ? '\nThe user\'s open tasks:\n' + tasks : '');
    const msgs = [...mem.slice(-6), { role: 'user', content: sys + '\n\nUser says: ' + q + ' /no_think' }];
  const o = await g(msgs, { max_new_tokens: 160, do_sample: false });
  const a = clean(o[0].generated_text.at(-1).content) || 'I have no answer for that, sir.';
  mem.push({ role: 'user', content: q }, { role: 'assistant', content: a });
  return a;
}

/* ---------- ears ---------- */
function record() {
  return new Promise(async (resolve, reject) => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const ctx = new AudioContext({ sampleRate: 16000 });
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const chunks = [];
      let heard = false, quiet = 0, floor = 1, over = false;
      const t0 = Date.now();
      const finish = () => {
        if (over) return; over = true;
        try { proc.disconnect(); src.disconnect(); } catch (e) {}
        stream.getTracks().forEach(t => t.stop());
        ctx.close();
        const n = chunks.reduce((a, c) => a + c.length, 0), out = new Float32Array(n);
        let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
        resolve(heard ? out : null);
      };
      proc.onaudioprocess = e => {
        if (over) return;
        const d = new Float32Array(e.inputBuffer.getChannelData(0));
        chunks.push(d);
        let s = 0; for (let i = 0; i < d.length; i++) s += d[i] * d[i];
        const rms = Math.sqrt(s / d.length);
        floor = Math.min(floor, Math.max(rms, 0.002));
        const loud = rms > Math.max(0.02, floor * 4);
        const el = Date.now() - t0;
        if (loud) { heard = true; quiet = 0; }
        else if (heard) { quiet += d.length / 16000; if (quiet > 1.2) return finish(); }
        if (!heard && el > 5000) return finish();
        if (el > 15000) finish();
      };
      src.connect(proc); proc.connect(ctx.destination);
    } catch (e) { reject(e); }
  });
}
async function listenOnce() {
  const asr = await loadEars();
  ui('Listening…', 'awake');
  const audio = await record();
  if (!audio) { msg('I did not hear anything.'); return; }
  ui('Thinking…', 'speaking');
  const r = await asr(audio);
  const cmd = String((r && r.text) || '').trim()
    .replace(/^(hey[,.]?\s+)?jarvis[,.!?:\s]*/i, '').replace(/[.!?]+$/, '').trim();
  if (cmd) run(cmd); else msg('I did not catch that.');
}
function idle() { ui(offOn ? 'Offline: say "Hey Jarvis"' : 'Voice is off', offOn ? 'listening' : 'off'); }
async function onWake() {
  if (busy || talking()) return;
  busy = true;
  try { await listenOnce(); } catch (e) { msg('Offline voice: ' + e.message); }
  finally { busy = false; idle(); }
}
async function pushToTalk() {
  if (busy) return;
  busy = true;
  try { await listenOnce(); } catch (e) { msg('Offline voice: ' + e.message); }
  finally { busy = false; idle(); }
}
async function startOffline(btn) {
  if (offOn) return;
  try {
    ui('Loading offline voice…', '');
    await loadEars();
    const eng = await loadWake();
    await eng.start();
    offOn = true;
    if (btn) btn.textContent = 'Stop listening';
    idle();
  } catch (e) { msg('Offline voice failed: ' + e.message); idle(); }
}
async function stopOffline(btn) {
  offOn = false;
  try { if (wakeEng) await wakeEng.stop(); } catch (e) {}
  if (btn) btn.textContent = 'Start listening';
  idle();
}

/* ---------- download pack ---------- */
/* Saves model files straight to the phone's cache one by one,
   WITHOUT loading the model into memory (that was crashing at 99%). */
async function saveFiles(repo, keep, label) {
  const api = await fetch('https://huggingface.co/api/models/' + repo + '/tree/main?recursive=true');
  if (!api.ok) throw new Error(label + ' list ' + api.status);
  const files = (await api.json()).filter(f => f.type === 'file' && keep(f.path));
  const cache = await caches.open('transformers-cache');
  let i = 0;
  for (const f of files) {
    i++;
    const url = 'https://huggingface.co/' + repo + '/resolve/main/' + f.path;
    if (await cache.match(url)) continue;
    msg(label + ': file ' + i + ' of ' + files.length + ' (' + f.path.split('/').pop() + ')');
    const r = await fetch(url);
    if (!r.ok) throw new Error(f.path + ' ' + r.status);
    await cache.put(url, r);
  }
}
const brainFile = p => p.startsWith('onnx/')
  ? (p.includes('q4f16') && !/vision|audio/.test(p))
  : /\.(json|txt|jinja|model)$/.test(p);

async function download() {
  try { await navigator.storage.persist(); } catch (e) {}
  const done = [];
  try {
    msg('Step 1 of 3: ears'); await loadEars(); done.push('ears');
    msg('Step 2 of 3: wake word'); await loadWake(); done.push('wake word');
    msg('Step 3 of 3: brain (the big one)'); await saveFiles(BRAIN, brainFile, 'brain'); done.push('brain');
  } catch (e) {
    return 'Download stopped after ' + (done.join(', ') || 'nothing') + ': ' + e.message;
  }
  return 'Offline pack is saved, sir. Reload the page now, then go offline.';
}

/* ---------- hook into app.js ---------- */
function init() {
  const ai = askAI;
  askAI = async function (q) {
    const t = String(q).trim();
    if (/^download offline (pack|brain)$/i.test(t)) return download();
    if (/^(go offline|offline mode on)$/i.test(t)) { force = true; return 'Offline mode on, sir.'; }
    if (/^(go online|offline mode off)$/i.test(t)) { force = false; return 'Back online, sir.'; }
    if (!isOff()) return ai(q);
    try { return await think(t); }
    catch (e) { return 'Offline brain not ready (' + e.message + '). On Wi-Fi, type: download offline pack'; }
  };
  const L = document.querySelector('#listenBtn'), P = document.querySelector('#pttBtn');
  if (L) { const o = L.onclick; L.onclick = e => isOff() ? (offOn ? stopOffline(L) : startOffline(L)) : (o && o.call(L, e)); }
  if (P) { const o = P.onclick; P.onclick = e => isOff() ? pushToTalk() : (o && o.call(P, e)); }
}
if (document.readyState === 'complete') init(); else window.addEventListener('load', init);
})();
