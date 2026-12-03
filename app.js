import * as db from './db.js';

const $ = s => document.querySelector(s);
const COOLDOWN = 8000;   // ms before the same person is roasted again
const MAX_PHOTOS = 5;
const MIN_PHOTOS = 3;

// ---- settings (non-face data, localStorage) ----
const DEF = { threshold: 0.5, strangers: true, facing: 'environment' };
let cfg;
try { cfg = { ...DEF, ...JSON.parse(localStorage.getItem('fr-settings')) }; } catch { cfg = { ...DEF }; }
const saveCfg = () => localStorage.setItem('fr-settings', JSON.stringify(cfg));

// ---- state ----
const S = { people: [], custom: {}, defaults: {}, pending: [], tab: 'scan', stream: null,
            ready: false, streak: {}, spoke: {}, lastLine: {} };
const cam = $('#cam'), cam2 = $('#cam2'), cv = $('#overlay'), ctx = cv.getContext('2d');
const tiny = size => new faceapi.TinyFaceDetectorOptions({ inputSize: size, scoreThreshold: 0.5 });

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.id);
  toast.id = setTimeout(() => t.classList.remove('show'), 2500);
}
const status = msg => ($('#status').textContent = msg);

// ---- startup ----
async function init() {
  S.defaults = await (await fetch('roasts.json')).json();
  S.custom = (await db.kvGet('roasts')) || {};
  await refreshPeople();
  $('#th').value = cfg.threshold; $('#thOut').textContent = cfg.threshold.toFixed(2);
  $('#strangers').checked = cfg.strangers;
  if (localStorage.getItem('fr-ack')) $('#firstRun').hidden = true;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

async function refreshPeople() {
  S.people = await db.getPeople();
  S.people.sort((a, b) => a.name.localeCompare(b.name));
  renderPeople(); renderWho();
}

// iOS only allows speech after a tap, so Start fires a silent utterance.
function unlockSpeech() {
  player.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  player.play().catch(() => {});
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  speechSynthesis.speak(u);
}

async function loadModels() {
  await Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromUri('models'),
    faceapi.nets.faceLandmark68Net.loadFromUri('models'),
    faceapi.nets.faceRecognitionNet.loadFromUri('models'),
  ]);
  S.ready = true;
}

async function startCamera() {
  S.stream?.getTracks().forEach(t => t.stop());
  try {
    S.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: cfg.facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    for (const v of [cam, cam2]) {
      v.srcObject = S.stream;
      v.classList.toggle('mirror', cfg.facing === 'user');
      v.play().catch(() => {});
    }
    status('Camera on. Point it at someone.');
  } catch (e) {
    status('Camera unavailable (' + e.name + '). You can still enroll by upload.');
  }
}

$('#start').onclick = async () => {
  unlockSpeech();
  localStorage.setItem('fr-ack', '1');
  $('#start').disabled = true;
  $('#gateMsg').textContent = 'Loading face models...';
  try {
    await loadModels();
  } catch (e) {
    $('#gateMsg').textContent = 'Model load failed: ' + e.message;
    $('#start').disabled = false;
    return;
  }
  await startCamera();
  $('#gate').classList.add('hide');
  requestAnimationFrame(loop);
};

$('#flip').onclick = async () => {
  cfg.facing = cfg.facing === 'user' ? 'environment' : 'user';
  saveCfg();
  await startCamera();
};

// ---- tabs ----
document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  S.tab = b.dataset.tab;
  document.body.dataset.tab = S.tab;
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('on', x === b));
  if (S.tab === 'roasts') renderLines();
});

// ---- scan loop ----
let busy = false;
function loop() {
  requestAnimationFrame(loop);
  if (busy || S.tab !== 'scan' || document.hidden || cam.readyState < 2) return;
  busy = true;
  scanFrame().catch(console.error).finally(() => (busy = false));
}

function match(desc) {
  let best = null, bd = Infinity;
  for (const p of S.people) for (const d of p.descriptors) {
    const x = faceapi.euclideanDistance(desc, d);
    if (x < bd) { bd = x; best = p; }
  }
  return bd <= cfg.threshold ? { person: best, dist: bd } : { person: null, dist: bd };
}

// Detecting boxes is cheap; landmarks + descriptor are the slow part.
// So: boxes every frame, full recognition only every REC_EVERY ms, identity carried over by box overlap.
const REC_EVERY = 600;
let tracks = [], lastRec = 0;
const overlap = (a, b) => {
  const w = Math.min(a.right, b.right) - Math.max(a.x, b.x), h = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
  const i = Math.max(0, w) * Math.max(0, h);
  return i / (a.width * a.height + b.width * b.height - i);
};

async function scanFrame() {
  const now0 = Date.now();
  if (now0 - lastRec > REC_EVERY) {
    lastRec = now0;
    const found = await faceapi.detectAllFaces(cam, tiny(320)).withFaceLandmarks().withFaceDescriptors();
    tracks = found.map(f => ({ box: f.detection.box, m: match(f.descriptor) }));
  } else {
    const dets = await faceapi.detectAllFaces(cam, tiny(320));
    tracks = dets.map(d => {
      const prev = tracks.filter(t => t.m).sort((p, q) => overlap(q.box, d.box) - overlap(p.box, d.box))[0];
      return { box: d.box, m: prev && overlap(prev.box, d.box) > 0.3 ? prev.m : null };
    });
  }
  const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1;
  if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // map video pixels to screen pixels (object-fit: cover, optional mirror)
  const s = Math.max(w / cam.videoWidth, h / cam.videoHeight);
  const ox = (w - cam.videoWidth * s) / 2, oy = (h - cam.videoHeight * s) / 2;
  const seen = new Map();

  for (const t of tracks) {
    const b = t.box, m = t.m;
    let x = b.x * s + ox; const y = b.y * s + oy, bw = b.width * s, bh = b.height * s;
    if (cfg.facing === 'user') x = w - x - bw;
    let label = '...', color = '#9a9aa8';
    if (m) {
      const key = m.person ? m.person.id : 'unknown';
      if (!seen.has(key) || m.dist < seen.get(key).dist) seen.set(key, m);
      label = m.person ? `${m.person.name} ${m.dist.toFixed(2)}` : `? ${m.dist.toFixed(2)}`;
      color = !m.person ? '#9a9aa8' : m.person.kind === 'me' ? '#ffd23f' : '#3ddc84';
    }
    ctx.lineWidth = 3; ctx.strokeStyle = color; ctx.strokeRect(x, y, bw, bh);
    ctx.font = '600 16px -apple-system,sans-serif';
    const tw = ctx.measureText(label).width + 12;
    ctx.fillStyle = color; ctx.fillRect(x - 1.5, y - 24, tw, 24);
    ctx.fillStyle = '#000'; ctx.fillText(label, x + 4, y - 7);
  }
  const found = tracks;

  // a face is on screen but not identified yet: say "Scanning."
  const nowS = Date.now();
  if (tracks.some(t => !t.m) && nowS - (S.scanAt || 0) > COOLDOWN && !speaking()) {
    S.scanAt = nowS;
    speak('Scanning.');
  }

  // streak = consecutive frames seen; need 2 so one bad frame never triggers a roast
  for (const k of Object.keys(S.streak)) if (!seen.has(k)) S.streak[k] = 0;
  const now = Date.now();
  for (const [key, m] of seen) {
    S.streak[key] = (S.streak[key] || 0) + 1;
    if (key === 'unknown' && !cfg.strangers) continue;
    if (S.streak[key] < 2 || now - (S.spoke[key] || 0) < COOLDOWN) continue;
    if (speaking()) continue;
    S.spoke[key] = now;
    say(m.person);
  }
  status(found.length ? `${found.length} face${found.length > 1 ? 's' : ''}` : 'No faces');
}

// ---- roasting ----
const linesFor = p => S.custom[p ? p.id : 'unknown'] ?? S.defaults[p ? p.kind : 'unknown'];

function pickLine(p) {
  const key = p ? p.id : 'unknown', pool = linesFor(p) || [];
  if (!pool.length) return null;
  let line;
  do line = pool[Math.floor(Math.random() * pool.length)]; while (pool.length > 1 && line === S.lastLine[key]);
  S.lastLine[key] = line;
  return line.replaceAll('{name}', p ? p.name : 'stranger');
}

// ---- voice ----
// Fixed phrases and enrolled names can be pre-recorded mp3s in /voice (see make-voice.sh).
// If every part of a sentence has a clip, play the clips; otherwise use the phone's built-in voice.
const player = new Audio();
const slug = t => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const FIXED = { 'Scanning.': 'scanning', 'Target identified.': 'target-identified',
                'Drone strike inbound.': 'drone-strike-inbound', 'Target unknown.': 'target-unknown' };
const clipUrl = t => `voice/${FIXED[t] ?? 'name-' + slug(t)}.mp3`;
const clipOk = {};
const hasClip = url => (clipOk[url] ??= fetch(url).then(r => r.ok, () => false));

function playClips(urls) {
  S.talking = true;
  let i = 0;
  const next = () => {
    if (i >= urls.length) { S.talking = false; return; }
    player.src = urls[i++];
    player.play().catch(next);
  };
  player.onended = next;
  next();
}

const speaking = () => S.talking || ('speechSynthesis' in window && (speechSynthesis.speaking || speechSynthesis.pending));

async function speak(...parts) {
  $('#caption').textContent = parts.join(' ');
  S.talking = true; // block overlapping speech while we check for clips
  const urls = parts.map(clipUrl);
  if ((await Promise.all(urls.map(hasClip))).every(Boolean)) return playClips(urls);
  S.talking = false;
  if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(parts.map(t => /[.!?]$/.test(t) ? t : t + '.').join(' ')));
}

// Known people: "Target identified." <name> <their line>. Unknown: "Target unknown."
function say(p) {
  if (!p) return speak('Target unknown.');
  const text = pickLine(p);
  if (text) speak('Target identified.', p.name, text);
}

$('#th').oninput = e => {
  cfg.threshold = +e.target.value; $('#thOut').textContent = cfg.threshold.toFixed(2); saveCfg();
};
$('#strangers').onchange = e => { cfg.strangers = e.target.checked; saveCfg(); };

// ---- enroll ----
const kind = () => document.querySelector('input[name=kind]:checked').value;

function renderPending() {
  $('#pendCount').textContent = `${S.pending.length}/${MAX_PHOTOS} photos`;
  $('#cap').disabled = S.pending.length >= MAX_PHOTOS;
  $('#undo').disabled = !S.pending.length;
  $('#saveP').disabled = S.pending.length < MIN_PHOTOS || !$('#name').value.trim();
}
$('#name').oninput = renderPending;

async function addPhoto(src) {
  if (S.pending.length >= MAX_PHOTOS) return toast(`Max ${MAX_PHOTOS} photos`);
  const r = await faceapi.detectSingleFace(src, tiny(416)).withFaceLandmarks().withFaceDescriptor();
  if (!r) return toast('No face found. Try again.');
  S.pending.push(r.descriptor);
  renderPending();
}

$('#cap').onclick = () => cam2.readyState >= 2 ? addPhoto(cam2) : toast('Camera not ready');
$('#undo').onclick = () => { S.pending.pop(); renderPending(); };
$('#file').onchange = async e => {
  for (const f of e.target.files) {
    if (S.pending.length >= MAX_PHOTOS) break;
    await addPhoto(await faceapi.bufferToImage(f));
  }
  e.target.value = '';
};

$('#saveP').onclick = async () => {
  const name = $('#name').value.trim();
  let p = S.people.find(x => x.name.toLowerCase() === name.toLowerCase());
  if (p) { p.kind = kind(); p.descriptors.push(...S.pending); }
  else p = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, kind: kind(), descriptors: [...S.pending] };
  await db.putPerson(p);
  S.pending = []; $('#name').value = '';
  await refreshPeople(); renderPending();
  toast(`Saved ${p.name} (${p.descriptors.length} photos)`);
};

function renderPeople() {
  const ul = $('#people');
  ul.replaceChildren();
  if (!S.people.length) ul.innerHTML = '<li class="note">Nobody enrolled yet.</li>';
  for (const p of S.people) {
    const li = document.createElement('li');
    li.innerHTML = '<span class="nm"></span><button type="button">Delete</button>';
    li.querySelector('.nm').innerHTML = '<b></b><small></small>';
    li.querySelector('b').textContent = p.name;
    li.querySelector('small').textContent = `${p.kind === 'me' ? 'Me' : 'Friend'} · ${p.descriptors.length} photos`;
    li.querySelector('button').onclick = async () => {
      if (!confirm(`Delete ${p.name} and their face data?`)) return;
      await db.delPerson(p.id);
      delete S.custom[p.id]; await db.kvSet('roasts', S.custom);
      await refreshPeople();
    };
    ul.append(li);
  }
  renderPending();
}

$('#erase').onclick = async () => {
  if (!confirm('Erase ALL enrolled people, face data, custom roasts and settings? This cannot be undone.')) return;
  await db.eraseAll();
  localStorage.clear();
  Object.assign(cfg, DEF);
  S.people = []; S.custom = {}; S.pending = []; S.streak = {}; S.spoke = {};
  $('#th').value = cfg.threshold; $('#thOut').textContent = '0.50'; $('#strangers').checked = cfg.strangers;
  renderPeople(); renderWho();
  toast('All data erased');
};

// ---- roasts editor ----
function renderWho() {
  const sel = $('#who'), cur = sel.value;
  sel.replaceChildren(...S.people.map(p => new Option(`${p.name} (${p.kind})`, p.id)), new Option('Unknown faces', 'unknown'));
  if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
  renderLines();
}
const whoPerson = () => S.people.find(p => p.id === $('#who').value) || null;

function renderLines() { $('#lines').value = (linesFor(whoPerson()) || []).join('\n'); }
$('#who').onchange = renderLines;

$('#saveR').onclick = async () => {
  const lines = $('#lines').value.split('\n').map(l => l.trim()).filter(Boolean);
  const key = $('#who').value;
  if (lines.length) S.custom[key] = lines; else delete S.custom[key];
  await db.kvSet('roasts', S.custom);
  renderLines(); toast('Saved');
};
$('#resetR').onclick = async () => {
  delete S.custom[$('#who').value];
  await db.kvSet('roasts', S.custom);
  renderLines(); toast('Reset to defaults');
};
$('#testR').onclick = () => { unlockSpeech(); say(whoPerson()); };

init();
