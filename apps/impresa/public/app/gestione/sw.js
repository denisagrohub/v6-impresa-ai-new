const CACHE = 'pdf-compilatore-v41';
const PDFLIB_URL = 'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js';
const SIGNPAD_URL = 'https://unpkg.com/signature_pad@5/dist/signature_pad.umd.min.js';
const JSBARCODE_URL = 'https://unpkg.com/jsbarcode@3.11.6/dist/JsBarcode.ean-upc.min.js';
const JSBARCODE_ALL_URL = 'https://unpkg.com/jsbarcode@3.11.6/dist/JsBarcode.all.min.js';
const ZXING_URL = 'https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js';

const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './js/libreria.js',
  './js/inviti.js',
  './js/lucchetto.js',
  './js/core.js',
  './js/db.js',
  './js/services.js',
  './js/compilatore.js',
  './js/analisi.js',
  './js/bp.js',
  './js/contab.js',
  './js/contab-extra.js',
  './js/backup.js',
  './js/profile.js',
  './js/pratiche.js',
  './js/negoziazione.js',
  './js/sign.js',
  './js/magazzino.js',
  './js/main.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  PDFLIB_URL,
  SIGNPAD_URL,
  JSBARCODE_URL,
  JSBARCODE_ALL_URL,
  ZXING_URL
];

/* Installazione tollerante: cache.addAll e' tutto-o-nulla, quindi una sola
 * risorsa non scaricabile (tipicamente una libreria unpkg bloccata dalla
 * rete del dispositivo) faceva fallire l'installazione e il device restava
 * per sempre sul service worker precedente, con il JavaScript vecchio in
 * cache. Con singole cache.add tollerate mancano al peggio le risorse esterne
 * (il fetch handler le riprova al bisogno): l'aggiornamento arriva comunque. */
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.allSettled(ASSETS.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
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
  // Navigazioni (apertura/ricarica della pagina): PRIMA la rete, cosi' gli
  // aggiornamenti arrivano subito a tutti; la cache fa solo da rete
  // d'emergenza quando il dispositivo e' offline. Prima la pagina era
  // cache-first e con ignoreSearch: anche aggiungendo ?v=... l'URL veniva
  // comunque servito dalla copia vecchia in cache, bloccando gli aggiornamenti.
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE).then((cache) => cache.put('./index.html', clone));
        }
        return response;
      }).catch(() => caches.match('./index.html'))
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
        if (event.request.mode === 'navigate') return caches.match('./index.html');
      });
    })
  );
});
