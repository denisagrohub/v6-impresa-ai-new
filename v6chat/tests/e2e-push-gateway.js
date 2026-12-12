/* Test end-to-end del push-gateway blindato: il gateway reale (server.js)
 * spawnato con un token e chiavi VAPID generate al volo. Verifica che senza
 * token la notifica sia rifiutata, che header e query token passino, e che
 * il rate limit per-IP intervenga dopo il burst. Avvio:
 * node v6chat/tests/e2e-push-gateway.js (richiede web-push del gateway). */

import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const gatewayDir = path.join(dir, '..', 'push-gateway');
const PORT = 4300;
const BASE = 'http://127.0.0.1:' + PORT;
const TOKEN = 'v6test-gateway-token';

const { generateVAPIDKeys } = (await import(path.join(gatewayDir, 'node_modules', 'web-push', 'src', 'index.js'))).default ?? {};
if (!generateVAPIDKeys) {
  console.error('web-push non installato: esegui npm ci in v6chat/push-gateway');
  process.exit(1);
}
const vapid = generateVAPIDKeys();

const srv = spawn(process.execPath, ['server.js'], {
  cwd: gatewayDir,
  env: {
    ...process.env,
    PORT: String(PORT),
    V6CHAT_VAPID_PUBLIC_KEY: vapid.publicKey,
    V6CHAT_VAPID_PRIVATE_KEY: vapid.privateKey,
    V6CHAT_GATEWAY_TOKEN: TOKEN,
    V6CHAT_GATEWAY_RATE: '25',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) {
    pass += 1;
    console.log('  \u2713 ' + msg);
  } else {
    fail += 1;
    console.error('  \u2717 ' + msg);
  }
}

function req(method, percorso, corpo, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = corpo ? JSON.stringify(corpo) : null;
    const r = http.request(BASE + percorso, { method, headers }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(buf); } catch { return {}; } })() }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

function notifica() {
  const subscription = {
    endpoint: 'http://127.0.0.1:9/irraggiungibile',
    keys: { p256dh: 'BHhxDkFGHZAwXbDyNrA6dw==', auth: 'auth123' },
  };
  return {
    notification: {
      event_id: 'e1',
      type: 'm.room.message',
      sender: '@tony:v6test',
      content: { body: 'Ciao' },
      devices: [{ app_id: 'it.v6.chat.web', pushkey: Buffer.from(JSON.stringify({ ...subscription, userId: '@maria:v6test' })).toString('base64') }],
    },
  };
}

async function main() {
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('gateway non partito\n' + log)), 10000);
    srv.on('exit', () => reject(new Error('gateway uscito subito\n' + log)));
    const ping = setInterval(async () => {
      try {
        await req('GET', '/health');
        clearInterval(ping);
        clearTimeout(t);
        resolve();
      } catch { /* non ancora su */ }
    }, 150);
  });

  console.log('\n[g1] Health sempre aperto');

  const health = await req('GET', '/health');
  ok(health.status === 200 && health.json.healthy === true, 'health risponde senza token');

  console.log('\n[g2] Notifiche senza token rifiutate');

  const noToken = await req('POST', '/_matrix/push/v1/notify', notifica());
  ok(noToken.status === 401, 'notify senza token -> 401');
  const badHeader = await req('POST', '/_matrix/push/v1/notify', notifica(), { 'X-V6-Gateway-Token': 'sbagliato' });
  ok(badHeader.status === 401, 'notify con token sbagliato -> 401');
  const badQuery = await req('POST', '/_matrix/push/v1/notify?v6token=sbagliato', notifica());
  ok(badQuery.status === 401, 'notify con query token sbagliato -> 401');

  console.log('\n[g3] Token valido per header e per query');

  const conHeader = await req('POST', '/_matrix/push/v1/notify', notifica(), { 'X-V6-Gateway-Token': TOKEN });
  ok(conHeader.status === 200 && Array.isArray(conHeader.json.rejected), 'notify con header token -> 200 (il delivery fallisce in silenzio verso endpoint morto)');
  const conQuery = await req('POST', '/_matrix/push/v1/notify?v6token=' + encodeURIComponent(TOKEN), notifica());
  ok(conQuery.status === 200, 'notify con query token (come lo registra il client) -> 200');

  console.log('\n[g4] Rate limit per-IP');

  let visto429 = false;
  for (let i = 0; i < 40; i += 1) {
    const r = await req('POST', '/_matrix/push/v1/notify?v6token=' + encodeURIComponent(TOKEN), notifica());
    if (r.status === 429) { visto429 = true; break; }
  }
  ok(visto429, 'dopo il burst il gateway risponde 429 (M_LIMIT_EXCEEDED)');

  srv.kill('SIGTERM');
  console.log('\n\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  console.log(`E2E GATEWAY: ${pass} verifiche superate, ${fail} fallite`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  srv.kill('SIGTERM');
  console.error(e);
  process.exit(1);
});
