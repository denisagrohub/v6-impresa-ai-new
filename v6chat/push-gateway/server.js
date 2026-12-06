const http = require('http');
const webpush = require('web-push');

const PORT = process.env.PORT || 8080;
const VAPID_PUBLIC_KEY = process.env.V6CHAT_VAPID_PUBLIC_KEY;
const VAPID_PRIVATE_KEY = process.env.V6CHAT_VAPID_PRIVATE_KEY;
const VAPID_SUBJECT = process.env.V6CHAT_VAPID_SUBJECT || 'mailto:admin@example.com';
const APP_ID = 'it.v6.chat.web';

if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
  console.error('V6CHAT_VAPID_PUBLIC_KEY e V6CHAT_VAPID_PRIVATE_KEY sono obbligatorie');
  process.exit(1);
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

  if (req.method === 'POST' && req.url === '/_matrix/push/v1/notify') {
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
