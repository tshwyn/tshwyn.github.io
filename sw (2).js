/* service worker: تثبيت التطبيق + تشغيل أساسي بدون نت. بيانات التشغيل لا تُخزَّن أبدًا. */
const CACHE = 'depot-static-v28';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'config.js', 'pin.js', 'manifest.json', 'icon.svg', 'avatar.jpg'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    /* بنجيب الملفات من الشبكة مباشرة (من غير كاش المتصفح) عشان أي تحديث يبان فورًا */
    return Promise.all(FILES.map(function (f) {
      return fetch(new Request(f, { cache: 'no-store' })).then(function (r) {
        if (r && (r.ok || r.type === 'opaque')) return c.put(f, r);
      }).catch(function () {});
    }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  /* الصفحات: من الشبكة الأول، ولو مفيش نت من الكاش */
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then(function (res) {
      const copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put('index.html', copy); });
      return res;
    }).catch(function () {
      return caches.match('index.html').then(function (r) { return r || caches.match('./'); });
    }));
    return;
  }

  /* الملفات الثابتة: من الكاش وبنحدّثها في الخلفية */
  e.respondWith(caches.match(req).then(function (cached) {
    const net = fetch(new Request(req, { cache: 'no-store' })).then(function (res) {
      if (res && res.status === 200) {
        const copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return res;
    }).catch(function () { return cached; });
    return cached || net;
  }));
});
