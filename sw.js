// Service Worker: приложение открывается без интернета.
// VERSION обновляется командой `npm run build` при каждом изменении index.html.
const VERSION = 'e22b350d2e8f';
const CACHE = `budget-${VERSION}`;
// Страница кэшируется только как './': некоторые хостинги (Neocities) перенаправляют index.html,
// а перенаправленный ответ браузер не принимает при открытии страницы.
const ASSETS = [
  './',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/splash-1179x2556.png',
];

// Новая версия ждёт, пока пользователь нажмёт «Обновить» (плашка в приложении)
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
});
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('budget-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // Чужие адреса (курс НБУ) — всегда из сети, без кэша Service Worker
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  // Страница: сначала сеть (чтобы получать обновления), без сети — из кэша
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => { if (!res.ok || res.redirected) return res; const copy = res.clone(); caches.open(CACHE).then((c) => c.put('./', copy)); return res; })
        .catch(() => caches.match('./'))
    );
    return;
  }
  // Остальное (иконки, манифест): из кэша, иначе из сети
  event.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
});
