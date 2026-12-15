const CACHE_NAME = 'dls60-umpire-dev-shell-v113';
const APP_SHELL = [
  './', './index.html', './styles.css', './app.js', './engine.js',
  './manifest.webmanifest', './report.js', './match-record.js', './release.js', './icon.svg'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key.startsWith('dls60-umpire-dev-') && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Online: check the deployed file first and refresh the offline copy.
  // Offline: fall back to the last successfully cached response.
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then(response => {
        if (!response || !response.ok) return response;
        return caches.open(CACHE_NAME)
          .then(cache => cache.put(event.request, response.clone()))
          .then(() => response);
      })
      .catch(() => caches.match(event.request).then(cached =>
        cached || (event.request.mode === 'navigate' ? caches.match('./index.html') : Promise.reject())
      ))
  );
});
