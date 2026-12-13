/* 离线缓存：有网时优先取最新文件，没网（或 3 秒内没响应）时用上次缓存的。 */
var SHELL = 'fx-shell-v1';
var FONTS = 'fx-fonts-v1';
var FILES = ['./', 'index.html', 'local-db.js', 'manifest.webmanifest', 'favicon.svg',
  'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(SHELL).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== SHELL && k !== FONTS; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function networkFirst(req) {
  return caches.open(SHELL).then(function (cache) {
    var timeout = new Promise(function (_, reject) { setTimeout(function () { reject(new Error('timeout')); }, 3000); });
    return Promise.race([fetch(req), timeout]).then(function (res) {
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    }).catch(function (err) {
      return cache.match(req, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') return cache.match('index.html');
        throw err;
      }).then(function (hit) { if (hit) return hit; throw err; });
    });
  });
}

function fontsStaleWhileRevalidate(req) {
  return caches.open(FONTS).then(function (cache) {
    return cache.match(req).then(function (hit) {
      var net = fetch(req).then(function (res) {
        if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
        return res;
      }).catch(function () { return hit || Response.error(); });
      return hit || net;
    });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin === self.location.origin) e.respondWith(networkFirst(req));
  else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') e.respondWith(fontsStaleWhileRevalidate(req));
});
