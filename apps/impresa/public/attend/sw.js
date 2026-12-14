/* V6 Attend — service worker minimale.
 * Precache della shell e delle icone: il corsista deve poter aprire l'app
 * anche con rete debole, una volta installata. Le API del server (/api/*)
 * non vengono MAI cacheate. */

const CACHE = 'v6-attend-v5';

const ASSETS = [
  './',
  './index.html',
  '/v6/ui.css',
  './offline.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/mark-192.png'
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
  /* Navigazioni in RETE-PRIMA (stesso schema di V6 Sign): gli aggiornamenti
   * dell'app arrivano subito; la cache fa solo da rete d'emergenza offline. */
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
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response.ok && url.origin === location.origin) {
          const clone = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, clone));
        }
        return response;
      });
    })
  );
});

/* Notifiche push dal server V6 Attend (apertura checkpoint e avvio corso).
 * Il payload è { titolo, corpo, url }: userVisibleOnly richiede che ogni
 * spinta mostri una notifica all'utente. */
self.addEventListener('push', (event) => {
  let dati = {};
  try {
    dati = event.data ? event.data.json() : {};
  } catch (_) {
    dati = { corpo: event.data && event.data.text() };
  }
  event.waitUntil(
    self.registration.showNotification(dati.titolo || 'V6 Attend', {
      body: dati.corpo || 'Si apre un checkpoint: apri l\u2019app per rispondere.',
      icon: './icons/icon-192.png',
      badge: './icons/mark-192.png',
      tag: dati.tag || 'v6-attend',
      data: { url: dati.url || '/attend' }
    })
  );
});

/* Tocco sulla notifica: se l'app è già aperta la porto in primo piano,
 * altrimenti la apro sull'URL della notifica. */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/attend';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((lista) => {
      for (const client of lista) {
        if (client.url.indexOf('/attend') !== -1 && 'focus' in client) return client.focus();
      }
      return self.clients.openWindow(url);
    })
  );
});
