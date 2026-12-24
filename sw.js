/* Service Worker minimal pour activer l'installation PWA (Android)
   sans jamais bloquer les prix, disponibilités ou commandes en direct. */
const CACHE_NAME = 'petit-dakar-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Ne jamais mettre en cache les appels API Supabase, /admin ni les téléchargements APK/EXE
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/downloads/') ||
    url.pathname.startsWith('/admin')
  ) return;
  event.respondWith(
    fetch(req).catch(async () => (await caches.match(req)) || new Response('Hors ligne', { status: 503, statusText: 'Offline' }))
  );
});
