/* V6 Sign — service worker minimale.
 * Precache della shell e delle due librerie CDN (pdf-lib, signature_pad):
 * l'invitato deve poter firmare anche con rete debole, una volta installata l'app.
 * Le API del server (/api/*) non vengono MAI cacheate. */

const CACHE = 'v6-sign-v20';
const PDFLIB_URL = 'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js';
const SIGNPAD_URL = 'https://unpkg.com/signature_pad@5/dist/signature_pad.umd.min.js';
const QRCODE_URL = 'https://unpkg.com/qrcode-generator@1.4.4/qrcode.js';
const PDFJS_URL = 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js';
const PDFJS_WORKER_URL = 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

const ASSETS = [
  './',
  './index.html',
  './offline.html',
  '/v6/ui.css',
  './manifest.webmanifest',
  './js/app.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/mark-192.png',
  PDFLIB_URL,
  SIGNPAD_URL,
  QRCODE_URL,
  PDFJS_URL,
  PDFJS_WORKER_URL
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.includes('/api/')) return;
  // Navigazioni in RETE-PRIMA (come gia' su /app/gestione): gli aggiornamenti
  // dell'app di firma arrivano subito; la cache fa solo da rete d'emergenza
  // offline. Prima la pagina era cache-first con ignoreSearch: chi aveva gia'
  // aperto un link di firma restava bloccato sulla copia vecchia.
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE).then((cache) => cache.put('./index.html', clone));
          return response;
        }
        /* Il server risponde ma non va bene (es. 5xx): la cache e' meglio di una pagina di errore. */
        return caches.match('./index.html').then((cached) => cached || response);
      }).catch(() => caches.match('./offline.html').then((offline) => offline || caches.match('./index.html')))
    );
    return;
  }
  event.respondWith(
    caches.match(event.request, { ignoreSearch: url.origin === location.origin }).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response.ok && (url.origin === location.origin || url.origin === 'https://unpkg.com')) {
          const clone = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, clone));
        }
        return response;
      }).catch(() => {
        if (event.request.mode === 'navigate') return caches.match('./offline.html').then((offline) => offline || caches.match('./index.html'));
      });
    })
  );
});
