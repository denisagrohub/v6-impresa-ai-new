const http = require('http');
const crypto = require('crypto');
const webpush = require('web-push');

const PORT = process.env.PORT || 8080;
const VAPID_PUBLIC_KEY = process.env.V6CHAT_VAPID_PUBLIC_KEY;
const VAPID_PRIVATE_KEY = process.env.V6CHAT_VAPID_PRIVATE_KEY;
const VAPID_SUBJECT = process.env.V6CHAT_VAPID_SUBJECT || 'mailto:admin@example.com';
const APP_ID = 'it.v6.chat.web';

/* Blindatura del gateway: senza token chiunque puo' POSTare notifiche verso
 * qualunque endpoint. Con V6CHAT_GATEWAY_TOKEN impostato, solo le richieste
 * con l'header X-V6-Gateway-Token o la query ?v6token= (il client lo appende
 * alla URL registrata nel pusher, che Synapse richiama cosi' com'è) passano.
 * Se non impostato il gateway resta aperto per compatibilità, ma lo segnala. */
const GATEWAY_TOKEN = process.env.V6CHAT_GATEWAY_TOKEN || '';

const RATE_LIMITE = Number(process.env.V6CHAT_GATEWAY_RATE || '60');
const RATE_FINESTRA = 60000;
const finestreIp = new Map();

function troppoFrequente(ip) {
  const ora = Date.now();
  if (finestreIp.size > 10000) {
    for (const [k, f] of finestreIp) {
      if (ora - f.inizio > RATE_FINESTRA) finestreIp.delete(k);
    }
  }
  let f = finestreIp.get(ip);
  if (!f || ora - f.inizio > RATE_FINESTRA) {
    f = { inizio: ora, n: 0 };
    finestreIp.set(ip, f);
  }
  f.n += 1;
  return f.n > RATE_LIMITE;
}

function tokenValido(req) {
  if (!GATEWAY_TOKEN) return true;
  const url = new URL(req.url, 'http://interno');
  const dato = String(req.headers['x-v6-gateway-token'] || url.searchParams.get('v6token') || '');
  const a = Buffer.from(dato);
  const b = Buffer.from(GATEWAY_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
  console.error('V6CHAT_VAPID_PUBLIC_KEY e V6CHAT_VAPID_PRIVATE_KEY sono obbligatorie');
  process.exit(1);
}
if (!GATEWAY_TOKEN) {
  console.warn('V6CHAT_GATEWAY_TOKEN non impostato: il gateway accetta notifiche da chiunque. Impostalo in produzione.');
}

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1024 * 1024) {
        reject(new Error('body too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function decodePushkey(pushkey) {
  try {
    const parsed = JSON.parse(Buffer.from(pushkey, 'base64').toString('utf8'));
    if (!parsed.endpoint || !parsed.keys || !parsed.keys.p256dh || !parsed.keys.auth) return null;
    return parsed;
  } catch {
    return null;
  }
}

function buildPayload(notification, sender) {
  const body = (notification.content && notification.content.body) || 'Nuovo messaggio in V6 Chat';
  return JSON.stringify({
    title: 'V6 Chat',
    body,
    tag: notification.room_id || undefined,
    roomId: notification.room_id || undefined,
    sender,
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && (req.url === '/health' || req.url === '/')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"healthy":true}');
    return;
  }

  const pathname = new URL(req.url, 'http://interno').pathname;
  if (req.method === 'POST' && pathname === '/_matrix/push/v1/notify') {
    if (troppoFrequente(req.socket.remoteAddress || 'sconosciuto')) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end('{"errcode":"M_LIMIT_EXCEEDED"}');
      return;
    }
    if (!tokenValido(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end('{"errcode":"M_UNKNOWN_TOKEN"}');
      return;
    }
    const rejected = [];
    try {
      const body = JSON.parse(await readBody(req));
      const notification = body.notification || {};
      const devices = notification.devices || [];
      const sender = notification.sender || '';

      if (notification.type && notification.type !== 'm.room.message') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ rejected }));
        return;
      }

      const payload = buildPayload(notification, sender);

      await Promise.all(
        devices.map(async (device) => {
          if (device.app_id !== APP_ID) return;
          const target = decodePushkey(device.pushkey || '');
          if (!target) {
            rejected.push(device.pushkey || '');
            return;
          }
          if (sender && target.userId === sender) return;
          try {
            await webpush.sendNotification(
              { endpoint: target.endpoint, keys: target.keys },
              payload,
              { TTL: 3600 },
            );
          } catch (err) {
            if (err && (err.statusCode === 404 || err.statusCode === 410)) {
              rejected.push(device.pushkey || '');
            }
          }
        }),
      );
    } catch {
      rejected.length = 0;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ rejected }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end('{"errcode":"M_NOT_FOUND"}');
});

server.listen(PORT, () => {
  console.log(`V6 Chat push gateway in ascolto su :${PORT}`);
});
