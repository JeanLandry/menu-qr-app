/* Service Worker Petit Dakar - Vridi (v12)
   - HTML, CSS et JS : network-first (évite tout décalage entre nouvelle page et ancien cache).
   - Images (/assets/) : stale-while-revalidate (ouverture rapide en 3G/4G à Vridi).
   - Ne met JAMAIS en cache Supabase API/Realtime, /admin, /api/ ni les APK/EXE. */
const CACHE_NAME = 'petit-dakar-static-v12';
const CORE_ASSETS = [
  '/',
  '/css/styles.css?v=12',
  '/js/config.js?v=12',
  '/js/store.js?v=12',
  '/js/menu.js?v=12',
  '/manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          CORE_ASSETS.map((url) =>
            fetch(new Request(url, { cache: 'reload' }))
              .then((res) => (res && res.ok ? cache.put(url, res) : null))
              .catch(() => null)
          )
        )
      )
      .then(() => self.skipWaiting())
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

function isImmutableAsset(pathname) {
  return pathname.startsWith('/assets/') || pathname === '/manifest.json';
}

function isNetworkFirstCode(pathname) {
  return pathname.startsWith('/css/') || pathname.startsWith('/js/');
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Ne jamais intercepter Supabase, /admin, /api/ ni les téléchargements APK/EXE
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/downloads/') ||
    url.pathname.startsWith('/admin') ||
    url.pathname.startsWith('/api/')
  ) {
    return;
  }

  // CSS & JS : network-first avec secours cache (jamais d'ancien script sur nouveau HTML)
  if (isNetworkFirstCode(url.pathname)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(async () => (await caches.match(req)) || new Response('Hors ligne', { status: 503, statusText: 'Offline' }))
    );
    return;
  }

  // Images et manifest : stale-while-revalidate (rapide + auto-mis à jour)
  if (isImmutableAsset(url.pathname)) {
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
