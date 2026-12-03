const $ = s => document.querySelector(s);
const THRESHOLD = 0.5;      // max face distance that counts as a match
const SCAN_MS = 6000;       // give up looking after this long
const cam = $('#cam'), cv = $('#overlay'), ctx = cv.getContext('2d');
const tiny = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });

let facing = 'environment', stream = null, people = [], lines = {}, scanning = false;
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
const clipOk = {};
const hasClip = url => (clipOk[url] ??= fetch(url).then(r => r.ok, () => false));

// iOS only allows audio after a tap, so Start plays silence.
function unlockAudio() {
  player.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  player.play().catch(() => {});
  if ('speechSynthesis' in window) {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    speechSynthesis.speak(u);
  }
}

const playUrl = url => new Promise(res => {
  player.onended = player.onerror = () => res();
  player.src = url;
  player.play().catch(() => res());
});

// Resolves when the whole sentence has been spoken.
async function speak(...parts) {
  $('#caption').textContent = parts.join(' ');
  const urls = parts.map(clipUrl);
  if ((await Promise.all(urls.map(hasClip))).every(Boolean)) {
    for (const u of urls) await playUrl(u);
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
    video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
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
    await startCamera();
  } catch (e) {
    $('#gateMsg').textContent = (e.name === 'NotAllowedError' ? 'Camera blocked. Allow it in settings.' : 'Failed: ' + e.message);
    $('#start').disabled = false;
    return;
  }
  $('#gate').classList.add('hide');
};

$('#flip').onclick = async () => {
  facing = facing === 'user' ? 'environment' : 'user';
  clearBoxes();
  try { await startCamera(); } catch { $('#caption').textContent = 'Camera unavailable'; }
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

$('#scan').onclick = async () => {
  if (scanning || cam.readyState < 2) return;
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
};
