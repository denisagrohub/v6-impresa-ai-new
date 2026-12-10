const CACHE_NAME = 'v6chat-shell-v10';
const SHELL_ASSETS = ['/', '/manifest.webmanifest', '/chat/icons/icon.png', '/chat/icons/icon-maskable.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  /* Il payload arriva dalla Push Gateway dell'API: {titolo, testo, roomId}.
   * Accettiamo anche la variante title/body per compatibilita'. */
  const title = data.titolo || data.title || 'V6 Chat';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.testo || data.body || 'Nuovo messaggio in V6 Chat',
      tag: data.roomId || data.tag,
      renotify: true,
      silent: false,
      icon: '/chat/icons/icon.png',
      badge: '/chat/icons/icon-maskable.png',
      data: { roomId: data.roomId },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const roomId = event.notification.data && event.notification.data.roomId;
  const url = roomId ? `/#room=${roomId}` : '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin)) {
          client.navigate(url);
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.startsWith('/_matrix')) return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok && url.origin === self.location.origin) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((cached) => cached || caches.match('/'))),
  );
});
