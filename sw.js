const CACHE_NAME = 'yourpass-cache-v1';
const ASSETS_TO_CACHE = [
  '/',
  '/index.html',
  '/style.css',
  '/main.js',
  '/layout.js',
  '/supabase-client.js',
  '/connexion.html',
  '/events.html',
  '/scanner.html',
  '/organisateur-dashboard.html',
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.0/css/all.min.css'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE);
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Strategy for Images (Unsplash / Pexels): Network-First with Timeout
  if (url.hostname.includes('unsplash.com') || url.hostname.includes('pexels.com')) {
    event.respondWith(networkFirstWithTimeout(request, 3000));
    return;
  }

  // Strategy for HTML Pages: Network-First (to ensure fresh data when online)
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstWithTimeout(request, 2000));
    return;
  }

  // Strategy for Assets: Cache-First
  event.respondWith(
    caches.match(request).then((response) => {
      return response || fetch(request).then((fetchResponse) => {
        // Optional: Cache new assets on the fly
        if (request.method === 'GET' && fetchResponse.status === 200) {
          const cacheCopy = fetchResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(request, cacheCopy);
          });
        }
        return fetchResponse;
      });
    })
  );
});

async function networkFirstWithTimeout(request, timeout) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timeoutId);
    
    // Cache the successful response
    const cache = await caches.open(CACHE_NAME);
    cache.put(request, response.clone());
    
    return response;
  } catch (err) {
    // Fallback to cache if network fails or timeouts
    const cachedResponse = await caches.match(request);
    if (cachedResponse) return cachedResponse;
    
    // Optional: Return a placeholder image if nothing in cache
    throw err;
  }
}
