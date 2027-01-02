const CACHE_NAME = "magem-videolab-root-2.3-dev-integrity-v2";
const CACHE_PREFIX = "magem-videolab-root-";
/*
 * MODIFICA: 02/01/2027 - integrazione Marker ID Manager
 * DESCRIZIONE: rinnova la cache PWA per il branch DEV marker integrity e precache i moduli con identificativi aggiornati.
 * MOTIVO: forzare il rinnovo dell'app shell e dei moduli nelle installazioni esistenti prima del collaudo.
 */
const APP_SHELL = [
  "./index.html",
  "./markers.js?v=22",
  "./mp4-reader.js?v=20270101-1",
  "./mp4-writer.js?v=20270101-1",
  "./folder-registry.js?v=20270101-1",
  "./magem-marker-id-manager.js?v=20270102-1",
  "./magem-save-service.js?v=20270102-1",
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
