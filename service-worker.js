/*
 * MODIFICA: 06/12/2026
 * DESCRIZIONE: crea una cache PWA isolata per il flusso sperimentale di selezione cartella prima del video.
 * MOTIVO: consentire il collaudo del nuovo flusso senza riutilizzare risorse PWA memorizzate dalle versioni precedenti.
 */
const CACHE_NAME = "magem-videolab-preview-magem-id-v1";
const CACHE_PREFIX = "magem-videolab-root-";
/*
 * MODIFICA: 30/11/2026 - 19:40
 * DESCRIZIONE: rinnova la cache PWA per il modulo marcatori con supporto all'identità SHA-256 e aggiorna la relativa query.
 * MOTIVO: evitare che le installazioni esistenti continuino a utilizzare il modulo marcatori precedente.
 */
const APP_SHELL = [
  "./index.html",
  "./markers.js?v=29",
  "./mp4-metadata.js",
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
