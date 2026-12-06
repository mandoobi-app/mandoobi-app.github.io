const CACHE = 'mandoobi-v6';
const CORE = ['./index.html', './app.js', './style.css', './manifest.webmanifest'];
const SHELL = CORE.concat(['./', './cairo-arabic.woff2', './cairo-latin.woff2', './cairo-latin-ext.woff2',
  './icon-192.png', './icon-512.png', './maskable-512.png', './apple-touch-icon.png', './favicon-32.png',
  './st-interested.wav', './st-deal.wav', './st-followup.wav',
  './st-notinterested.wav', './st-objection.wav', './st-absent.wav']);

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => Promise.all(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const isCore = url => {
  const p = new URL(url).pathname.replace(/\/+$/, '');
  return CORE.some(c => p === c.replace('./', '/') || p === '/' || p.endsWith('/index.html'));
};

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;

  /* صفحات التطبيق والملفات الأساسية: النت الأول عشان أي تحديث يوصل فورا */
  if (req.mode === 'navigate' || isCore(req.url)) {
    e.respondWith(
      fetch(req, { cache: 'no-store' }).then(res => {
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true })
        .then(hit => hit || caches.match('./index.html')))
    );
    return;
  }

  /* الباقي (خطوط وصور): من الكاش بسرعة، وبيرفرش نفسه في الخلفية */
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(hit => {
      const net = fetch(req).then(res => {
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
