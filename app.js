const $ = s => document.querySelector(s);
const THRESHOLD = 0.5;      // max face distance that counts as a match
const SCAN_MS = 6000;       // give up looking after this long
const cam = $('#cam'), cv = $('#overlay'), ctx = cv.getContext('2d');
const tiny = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });

let facing = 'environment', stream = null, people = [], lines = {}, scanning = false, flipping = false;
const lastLine = {};

// People are built in: presets.json holds face descriptors (numbers, no photos).
// Make it with tools/make-presets.html from photos in faces/<name>/.
async function init() {
  [people, lines] = await Promise.all([
    fetch('presets.json').then(r => r.json()),
    fetch('roasts.json').then(r => r.json()),
  ]);
  if ('serviceWorker' in navigator) {
    // when a new version takes over, reload once so you never sit on a stale copy
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) location.reload(); });
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
const ready = init();

// ---- voice ----
// Fixed phrases and names are pre-recorded mp3s in /voice; anything without a clip uses the phone's voice.
const player = new Audio();
const slug = t => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const FIXED = { 'Scanning.': 'scanning', 'Target identified.': 'target-identified',
                'Drone strike inbound.': 'drone-strike-inbound', 'Target unknown.': 'target-unknown' };
const clipUrl = t => `voice/${FIXED[t] ?? 'name-' + slug(t)}.mp3`;
const blobs = {};   // clip url -> blob url, preloaded so playback starts instantly inside the tap

// A real (non-empty) silent wav. iOS only unlocks an audio element if a play() inside a tap succeeds.
function silentWav() {
  const n = 2400, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
  const w = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 24000, true); v.setUint32(28, 48000, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}

function unlockAudio() {
  player.src = silentWav();
  player.play().catch(() => {});
  if ('speechSynthesis' in window) {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    speechSynthesis.speak(u);
  }
}

async function preload() {
  const urls = new Set(Object.values(FIXED).map(n => `voice/${n}.mp3`));
  for (const p of people) {
    urls.add(clipUrl(p.name));
    for (const l of lines[p.kind] || []) urls.add(clipUrl(l.replaceAll('{name}', p.name)));
  }
  await Promise.all([...urls].map(async u => {
    try { const r = await fetch(u); if (r.ok) blobs[u] = URL.createObjectURL(await r.blob()); } catch {}
  }));
}

const playUrl = url => new Promise(res => {
  const done = () => { clearTimeout(t); res(); };
  const t = setTimeout(done, 15000);   // never hang the scan if iOS drops the audio
  player.onended = player.onerror = done;
  player.src = url;
  player.play().catch(done);
});

// Resolves when the whole sentence has been spoken. The first play() runs synchronously inside the tap.
async function speak(...parts) {
  $('#caption').textContent = parts.join(' ');
  const urls = parts.map(clipUrl);
  if (urls.every(u => blobs[u])) {
    for (const u of urls) await playUrl(blobs[u]);
    return;
  }
  if (!('speechSynthesis' in window)) return;
  await new Promise(res => {
    const u = new SpeechSynthesisUtterance(parts.map(t => /[.!?]$/.test(t) ? t : t + '.').join(' '));
    u.onend = u.onerror = () => res();
    speechSynthesis.speak(u);
  });
}

function pickLine(p) {
  const pool = lines[p.kind] || [];
  if (!pool.length) return null;
  let line;
  do line = pool[Math.floor(Math.random() * pool.length)]; while (pool.length > 1 && line === lastLine[p.id]);
  lastLine[p.id] = line;
  return line.replaceAll('{name}', p.name);
}

// ---- fake hacking screen behind the Start button ----
(function rain() {
  const c = $('#rain'), g = c.getContext('2d'), gate = $('#gate');
  const chars = '01ABCDEF{}[]<>/\\=+*#$%&;:';
  const size = 16;
  let cols = [];
  const fit = () => {
    c.width = c.clientWidth; c.height = c.clientHeight;
    cols = Array.from({ length: Math.ceil(c.width / size) }, (_, i) => cols[i] ?? Math.random() * -40);
  };
  fit();
  addEventListener('resize', fit);
  const tick = () => {
    if (gate.classList.contains('hide')) return;
    g.fillStyle = 'rgba(0,0,0,.12)';
    g.fillRect(0, 0, c.width, c.height);
    g.font = size + 'px ui-monospace,Menlo,monospace';
    cols.forEach((y, i) => {
      g.fillStyle = Math.random() < .05 ? '#c8ffd9' : '#1fa356';
      g.fillText(chars[Math.floor(Math.random() * chars.length)], i * size, y * size);
      cols[i] = y * size > c.height && Math.random() > .975 ? 0 : y + 1;
    });
    setTimeout(() => requestAnimationFrame(tick), 45);
  };
  tick();
})();

// ---- camera ----
async function startCamera() {
  stream?.getTracks().forEach(t => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: facing }, width: { ideal: 960 }, height: { ideal: 720 } },
    audio: false,
  });
  cam.srcObject = stream;
  cam.classList.toggle('mirror', facing === 'user');
  await cam.play().catch(() => {});
}

$('#start').onclick = async () => {
  unlockAudio();
  $('#start').disabled = true;
  $('#gateMsg').textContent = 'Loading...';
  try {
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri('models'),
      faceapi.nets.faceLandmark68Net.loadFromUri('models'),
      faceapi.nets.faceRecognitionNet.loadFromUri('models'),
      ready,
    ]);
    await Promise.all([startCamera(), preload()]);
  } catch (e) {
    $('#gateMsg').textContent = (e.name === 'NotAllowedError' ? 'Camera blocked. Allow it in settings.' : 'Failed: ' + e.message);
    $('#start').disabled = false;
    return;
  }
  $('#gate').classList.add('hide');
};

$('#flip').onclick = async () => {
  if (flipping || scanning) return;
  flipping = true;
  clearBoxes();
  cam.style.opacity = .35;
  $('#caption').textContent = 'Switching camera...';
  facing = facing === 'user' ? 'environment' : 'user';
  try { await startCamera(); $('#caption').textContent = ''; }
  catch { $('#caption').textContent = 'Camera unavailable'; }
  cam.style.opacity = '';
  flipping = false;
};

// ---- scan ----
function match(desc) {
  let best = null, bd = Infinity;
  for (const p of people) for (const d of p.descriptors) {
    const x = faceapi.euclideanDistance(desc, d);
    if (x < bd) { bd = x; best = p; }
  }
  return { person: bd <= THRESHOLD ? best : null, dist: bd };
}

function clearBoxes() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
}

// Draw boxes; video pixels map to screen pixels with object-fit: cover, mirrored for the front camera.
function draw(results) {
  const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1;
  if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const s = Math.max(w / cam.videoWidth, h / cam.videoHeight);
  const ox = (w - cam.videoWidth * s) / 2, oy = (h - cam.videoHeight * s) / 2;
  for (const { box: b, m } of results) {
    let x = b.x * s + ox; const y = b.y * s + oy, bw = b.width * s, bh = b.height * s;
    if (facing === 'user') x = w - x - bw;
    const color = !m.person ? '#9a9aa8' : m.person.kind === 'me' ? '#ffd23f' : '#3ddc84';
    ctx.lineWidth = 3; ctx.strokeStyle = color; ctx.strokeRect(x, y, bw, bh);
    ctx.font = '600 16px -apple-system,sans-serif';
    const label = m.person ? m.person.name : '?';
    ctx.fillStyle = color; ctx.fillRect(x - 1.5, y - 24, ctx.measureText(label).width + 12, 24);
    ctx.fillStyle = '#000'; ctx.fillText(label, x + 4, y - 7);
  }
}

// Look at the camera until the same person shows up twice in a row, or time runs out.
async function findTarget() {
  const end = Date.now() + SCAN_MS;
  let sawFace = false, prev = null;
  while (Date.now() < end) {
    const found = await faceapi.detectAllFaces(cam, tiny).withFaceLandmarks().withFaceDescriptors();
    const results = found.map(f => ({ box: f.detection.box, m: match(f.descriptor) }));
    draw(results);
    if (results.length) sawFace = true;
    const known = results.filter(r => r.m.person).sort((a, b) => a.m.dist - b.m.dist)[0];
    if (known && known.m.person === prev) return { person: known.m.person };
    prev = known ? known.m.person : null;
  }
  return { person: null, sawFace };
}

async function scanOnce() {
  if (scanning || flipping || cam.readyState < 2) return;
  scanning = true;
  $('#scan').disabled = true;
  $('#scan').classList.add('busy');
  $('#caption').textContent = '';
  const talk = speak('Scanning.');
  try {
    const r = await findTarget();
    await talk;
    if (r.person) {
      const line = pickLine(r.person);
      await speak('Target identified.', r.person.name, ...(line ? [line] : []));
    } else if (r.sawFace) {
      await speak('Target unknown.');
    } else {
      $('#caption').textContent = 'No face found';
    }
  } catch (e) {
    console.error(e);
    $('#caption').textContent = 'Scan failed';
  }
  setTimeout(() => { clearBoxes(); $('#caption').textContent = ''; }, 2500);
  scanning = false;
  $('#scan').disabled = false;
  $('#scan').classList.remove('busy');
}

// ---- surveillance: always on, announces each person as they come into view ----
const REPEAT_MS = 10000;    // same person is not announced again for this long
const UNKNOWN_AFTER = 2500; // unidentified face must stay in view this long before "Target unknown."
let mode = 'scan', watching = false, wakeLock = null;

const announce = p => {
  const line = pickLine(p);
  return speak('Target identified.', p.name, ...(line ? [line] : []));
};

async function watch() {
  const streak = new Map(), spoke = new Map();
  let talking = false, unknownSince = 0, lastScanSay = 0, lastUnknownSay = 0;
  const say = (...parts) => { talking = true; speak(...parts).finally(() => (talking = false)); };
  while (watching) {
    if (flipping || cam.readyState < 2) { await new Promise(r => setTimeout(r, 150)); continue; }
    let results;
    try {
      const found = await faceapi.detectAllFaces(cam, tiny).withFaceLandmarks().withFaceDescriptors();
      results = found.map(f => ({ box: f.detection.box, m: match(f.descriptor) }));
    } catch (e) { console.error(e); await new Promise(r => setTimeout(r, 300)); continue; }
    if (!watching) break;
    draw(results);
    const now = Date.now();
    const seen = new Map();
    for (const { m } of results) if (m.person && (!seen.has(m.person.id) || m.dist < seen.get(m.person.id).dist)) seen.set(m.person.id, m);
    for (const id of [...streak.keys()]) if (!seen.has(id)) streak.set(id, 0);
    for (const id of seen.keys()) streak.set(id, (streak.get(id) || 0) + 1);

    const unknown = results.some(r => !r.m.person);
    if (!unknown) unknownSince = 0; else if (!unknownSince) unknownSince = now;

    if (talking) continue;
    const next = [...seen.values()].find(m => streak.get(m.person.id) >= 2 && now - (spoke.get(m.person.id) || 0) > REPEAT_MS);
    if (next) {
      spoke.set(next.person.id, now);
      talking = true;
      announce(next.person).finally(() => (talking = false));
    } else if (unknown && !seen.size && now - unknownSince > UNKNOWN_AFTER && now - lastUnknownSay > REPEAT_MS) {
      lastUnknownSay = now;
      say('Target unknown.');
    } else if (unknown && !seen.size && now - lastScanSay > REPEAT_MS && now - unknownSince < UNKNOWN_AFTER) {
      lastScanSay = now;
      say('Scanning.');
    }
  }
  clearBoxes();
}

async function setWatching(on) {
  if (on === watching) return;
  watching = on;
  $('#scan').textContent = on ? 'Stop' : 'Watch';
  $('#scan').classList.toggle('live', on);
  $('#caption').textContent = on ? '' : '';
  try {
    if (on) { wakeLock = await navigator.wakeLock?.request('screen'); }
    else { await wakeLock?.release(); wakeLock = null; }
  } catch {}
  if (on) watch();
}

document.addEventListener('visibilitychange', async () => {
  if (watching && document.visibilityState === 'visible') { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} }
});

$('#mode').onclick = async () => {
  if (scanning || flipping) return;
  mode = mode === 'scan' ? 'watch' : 'scan';
  await setWatching(false);
  $('#mode').textContent = mode === 'scan' ? 'Scan mode' : 'Surveillance';
  $('#scan').textContent = mode === 'scan' ? 'Scan' : 'Watch';
  clearBoxes();
};

$('#scan').onclick = () => {
  if (mode === 'watch') setWatching(!watching);
  else scanOnce();
};
