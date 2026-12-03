// Bump VERSION when you change app files so installed copies refresh.
const VERSION = 'fr-v22';
const HEAVY = /\/(models|vendor|voice|icons)\//;   // rarely change: cache first
const MODELS = ['tiny_face_detector_model', 'face_landmark_68_model', 'face_recognition_model']
  .flatMap(m => [`models/${m}-weights_manifest.json`, `models/${m}.bin`]);
const ASSETS = ['./', 'index.html', 'style.css', 'app.js', 'roasts.json', 'presets.json', 'manifest.webmanifest',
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
    // app files: network first so a reload always gets the newest version; cache only when offline
    try {
      const r = await fetch(e.request);
      if (r.ok) cache.put(e.request, r.clone());
      return r;
    } catch (err) {
      if (hit) return hit;
      throw err;
    }
  }));
});
