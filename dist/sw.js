/* =====================================================================
   وزنة — Service Worker
   - ملفات الموقع: الشبكة أولاً (دايم أحدث نسخة)، ولو ما فيه نت نرجع للمحفوظ.
   - الخطوط من Google: من المحفوظ أولاً وتتحدث بالخلفية.
   - بيانات PocketBase (عبر الـ Worker) ما نلمسها هنا؛ pb-loader.js يحفظ
     آخر بيانات حية بنفسه ويعرضها بدون نت مع تنبيه واضح.
   غيّر CACHE_VERSION عند أي تغيير في قائمة PRECACHE.
===================================================================== */
var CACHE_VERSION = 'waznah-v1';
var FONT_CACHE = 'waznah-fonts-v1';

var PRECACHE = [
  './',
  'index.html',
  'style.css',
  'pb-loader.js',
  'pwa.js',
  'app.js',
  'site_data.js',
  'js/core.js',
  'js/calculators.js',
  'js/dynamic-systems.js',
  'js/ui.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then(function (cache) { return cache.addAll(PRECACHE); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) {
        return k !== CACHE_VERSION && k !== FONT_CACHE;
      }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function networkFirst(request) {
  return fetch(request).then(function (res) {
    if (res && res.ok && res.type === 'basic') {
      var copy = res.clone();
      caches.open(CACHE_VERSION).then(function (cache) { cache.put(request, copy); });
    }
    return res;
  }).catch(function () {
    return caches.match(request, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      if (request.mode === 'navigate') return caches.match('index.html');
      return Response.error();
    });
  });
}

function staleWhileRevalidate(request) {
  return caches.open(FONT_CACHE).then(function (cache) {
    return cache.match(request).then(function (hit) {
      var update = fetch(request).then(function (res) {
        if (res && (res.ok || res.type === 'opaque')) cache.put(request, res.clone());
        return res;
      }).catch(function () { return hit; });
      return hit || update;
    });
  });
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(staleWhileRevalidate(request));
    return;
  }
  // ملفات الموقع نفسه فقط؛ أي طلب لنطاق ثاني (الـ Worker، PocketBase) يمر بدون تدخل
  if (url.origin !== self.location.origin) return;
  // لوحة التحكم تتعامل مع جلسات دخول، نخليها على الشبكة دائماً
  if (/\/admin(\.html|\.js|\.css)?$/.test(url.pathname)) return;

  event.respondWith(networkFirst(request));
});
