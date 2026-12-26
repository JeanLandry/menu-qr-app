/* Service Worker Petit Dakar - Vridi (v2)
   - Stratégie stale-while-revalidate pour les images, CSS, JS et icônes
     (ouverture quasi instantanée même en 3G/4G faible à Vridi).
   - Ne met JAMAIS en cache Supabase API/Realtime, /admin ni les APK/EXE. */
const CACHE_NAME = 'petit-dakar-static-v10';
const CORE_ASSETS = [
  '/',
  '/css/styles.css',
  '/js/config.js',
  '/js/store.js',
  '/js/menu.js',
  '/manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isCacheableStatic(pathname) {
  return (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/css/') ||
    pathname.startsWith('/js/') ||
    pathname === '/manifest.json'
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Ne jamais intercepter Supabase, /admin ni les téléchargements APK/EXE
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/downloads/') ||
    url.pathname.startsWith('/admin') ||
    url.pathname.startsWith('/api/')
  ) {
    return;
  }

  // Assets statiques : stale-while-revalidate (rapide + auto-mis à jour)
  if (isCacheableStatic(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((res) => {
            if (res && res.ok && res.type === 'basic') {
              cache.put(req, res.clone());
            }
            return res;
          })
          .catch(() => null);
        return cached || (await networkPromise) || new Response('Hors ligne', { status: 503, statusText: 'Offline' });
      })
    );
    return;
  }

  // Navigation HTML : network-first avec secours cache
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic' && req.mode === 'navigate') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/', copy)).catch(() => {});
        }
        return res;
      })
      .catch(async () => (await caches.match(req)) || (await caches.match('/')) || new Response('Hors ligne', { status: 503, statusText: 'Offline' }))
  );
});
