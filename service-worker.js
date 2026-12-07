/*
 * MODIFICA: 08/12/2026 - 00:17
 * DESCRIZIONE: aggiorna la cache DEV e precache il modulo MAGem_ID insieme ai moduli marker aggiornati.
 * MOTIVO: evitare che la PWA utilizzi script precedenti dopo l'aggiornamento dell'architettura v0.2.
 */
const CACHE_NAME = "magem-videolab-root-2.4-architecture-v02-dev-13";
const CACHE_PREFIX = "magem-videolab-root-";
/*
 * MODIFICA: 30/11/2026 - 19:40
 * DESCRIZIONE: rinnova la cache PWA per la revisione portrait e precache il modulo marcatori con la stessa query usata dall'app.
 * MOTIVO: assicurare l'aggiornamento dell'app shell e del modulo marcatori nelle installazioni esistenti.
 */
const APP_SHELL = [
  "./index.html",
  "./mp4-magem-id.js?v=3",
  "./markers.js?v=28",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put("./index.html", copy));
          }
          return response;
        })
        .catch(() => caches.match("./index.html"))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(response => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
