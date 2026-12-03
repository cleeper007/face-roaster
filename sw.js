// Bump VERSION when you change app files so installed copies refresh.
const VERSION = 'fr-v11';
const HEAVY = /\/(models|vendor)\//;   // never change: cache first, no revalidation
const MODELS = ['tiny_face_detector_model', 'face_landmark_68_model', 'face_recognition_model']
  .flatMap(m => [`models/${m}-weights_manifest.json`, `models/${m}.bin`]);
const ASSETS = ['./', 'index.html', 'style.css', 'app.js', 'db.js', 'roasts.json', 'presets.json', 'manifest.webmanifest',
  'vendor/face-api.js', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', ...MODELS];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then(async cache => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    if (hit && HEAVY.test(url.pathname)) return hit;
    const net = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; });
    if (hit) { net.catch(() => {}); return hit; }   // stale-while-revalidate
    return net;
  }));
});
