/* Test end-to-end di V6 Chat: il client Matrix reale (matrix.ts) contro un
 * stub di homeserver Synapse che parla la stessa API (login, sync, state,
 * messages, send, redact, receipts, typing, pushrules, profile).
 * Copre il giorno-uno della chat: login, tavolo con poteri, chat di lavoro,
 * messaggi con risposta/modifica/cancellazione, reazioni, sondaggi, debrief,
 * long-poll con eventi effimeri e logout con revoca della sessione.
 * Avvio: node v6chat/tests/e2e-chat.js (nessuna dipendenza, Node >= 22). */

/* Shim minimo di window: matrix.ts usa localStorage per la sessione. */
const storage = new Map();
globalThis.window = {
  location: { reload() {} },
  localStorage: {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  },
};

import http from 'node:http';

/* ── Stub homeserver ─────────────────────────────────────────────────────── */

const PORT = 4200;
const BASE = 'http://127.0.0.1:' + PORT;
const TOKENS = { 'tok-tony': '@tony:v6test', 'tok-maria': '@maria:v6test' };
const revocati = new Set();
const rooms = new Map();
let roomCounter = 0;
let eventCounter = 0;
const syncQueue = [];
const ephemeralQueue = [];
const richieste = { createRoom: [], pushrules: [] };

function nuovaRoom(dati) {
  roomCounter += 1;
  const id = '!room' + roomCounter + ':v6test';
  const state = [];
  const timeline = [];
  const room = { id, state, timeline, name: '', topic: '' };
  rooms.set(id, room);
  const creator = dati.creatore;
  state.push({ type: 'm.room.create', state_key: '', sender: creator, content: Object.assign({}, dati.body.creation_content || {}) });
  if (dati.body.name) {
    room.name = dati.body.name;
    state.push({ type: 'm.room.name', state_key: '', sender: creator, content: { name: dati.body.name } });
  }
  if (dati.body.topic) {
    room.topic = dati.body.topic;
    state.push({ type: 'm.room.topic', state_key: '', sender: creator, content: { topic: dati.body.topic } });
  }
  state.push({ type: 'm.room.member', state_key: creator, sender: creator, content: { membership: 'join' } });
  for (const invitato of dati.body.invite || []) {
    state.push({ type: 'm.room.member', state_key: invitato, sender: creator, content: { membership: 'invite' } });
  }
  for (const ev of dati.body.initial_state || []) {
    state.push({ type: ev.type, state_key: ev.state_key || '', sender: creator, content: ev.content || {} });
  }
  const pl = dati.body.power_level_content_override || { users_default: 0 };
  state.push({ type: 'm.room.power_levels', state_key: '', sender: creator, content: pl });
  return room;
}

function evento(room, sender, type, content, extra) {
  eventCounter += 1;
  const ev = Object.assign({
    event_id: '$ev' + eventCounter + ':v6test',
    sender,
    type,
    origin_server_ts: Date.now(),
    content,
  }, extra || {});
  room.timeline.push(ev);
  syncQueue.push({ roomId: room.id, ev });
  return ev;
}

function leggiBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (_) { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE);
  const path = url.pathname;
  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  const utente = TOKENS[token] && !revocati.has(token) ? TOKENS[token] : null;
  const body = await leggiBody(req);

  /* Login e whoami non richiedono token. */
  if (req.method === 'POST' && path === '/_matrix/client/v3/login') {
    const user = body.identifier && body.identifier.user;
    if (body.type === 'm.login.password' && user === 'tony' && body.password === 'pass-v6') {
      return send(200, { user_id: '@tony:v6test', access_token: 'tok-tony', device_id: 'DEV-TONY' });
    }
    return send(403, { errcode: 'M_FORBIDDEN', error: 'M_FORBIDDEN' });
  }
  if (path === '/_matrix/client/v3/account/whoami') {
    if (!utente) return send(401, { errcode: 'M_UNKNOWN_TOKEN', error: 'Invalid token' });
    return send(200, { user_id: utente });
  }
  if (!utente) return send(401, { errcode: 'M_UNKNOWN_TOKEN', error: 'Invalid token' });

  const mSync = path.match(/^\/_matrix\/client\/v3\/sync$/);
  const mJoined = path.match(/^\/_matrix\/client\/v3\/joined_rooms$/);
  const mCreate = path.match(/^\/_matrix\/client\/v3\/createRoom$/);
  const mState = path.match(/^\/_matrix\/client\/v3\/rooms\/([^/]+)\/state$/);
  const mPl = path.match(/^\/_matrix\/client\/v3\/rooms\/([^/]+)\/state\/m\.room\.power_levels\/$/);
  const mChild = path.match(/^\/_matrix\/client\/v3\/rooms\/([^/]+)\/state\/m\.space\.child\/([^/]+)$/);
  const mMessages = path.match(/^\/_matrix\/client\/v3\/rooms\/([^/]+)\/messages$/);
  const mSend = path.match(/^\/_matrix\/client\/v3\/rooms\/([^/]+)\/send\/([^/]+)\/[^/]+$/);
  const mRedact = path.match(/^\/_matrix\/client\/v3\/rooms\/([^/]+)\/redact\/([^/]+)\/[^/]+$/);
  const mReceipt = path.match(/^\/_matrix\/client\/v3\/rooms\/([^/]+)\/receipt\/m\.read\/([^/]+)$/);
  const mTyping = path.match(/^\/_matrix\/client\/v3\/rooms\/([^/]+)\/typing\/([^/]+)$/);
  const mPush = path.match(/^\/_matrix\/client\/v3\/pushrules\/global\/room\/([^/]+)$/);
  const mDevices = path.match(/^\/_matrix\/client\/v3\/devices$/);
  const mLogout = path.match(/^\/_matrix\/client\/v3\/logout$/);
  const mPresence = path.match(/^\/_matrix\/client\/v3\/presence\/([^/]+)\/status$/);
  const mProfile = path.match(/^\/_matrix\/client\/v3\/profile\/([^/]+)$/);
  const idRoom = [mState, mPl, mChild, mMessages, mSend, mRedact, mReceipt, mTyping].find(Boolean);
  const room = idRoom ? rooms.get(decodeURIComponent(idRoom[1])) : null;

  if (mSync) {
    const dal = url.searchParams.get('since');
    if (!dal || url.searchParams.get('timeout') === '0') {
      return send(200, { next_batch: 's1', rooms: { join: {} } });
    }
    const join = {};
    for (const q of syncQueue.splice(0)) {
      if (!join[q.roomId]) join[q.roomId] = { timeline: { events: [] }, ephemeral: { events: [] } };
      join[q.roomId].timeline.events.push(q.ev);
    }
    for (const ev of ephemeralQueue.splice(0)) {
      if (!join[ev.roomId]) join[ev.roomId] = { timeline: { events: [] }, ephemeral: { events: [] } };
      join[ev.roomId].ephemeral.events.push(ev.ev);
    }
    return send(200, { next_batch: 's2', rooms: { join } });
  }
  if (mJoined) return send(200, { joined_rooms: [...rooms.keys()] });
  if (mCreate) {
    richieste.createRoom.push({ utente, body });
    const room = nuovaRoom({ creatore: utente, body });
    return send(200, { room_id: room.id });
  }
  if (mState && room) return send(200, room.state);
  if (mPl && room) {
    const pl = room.state.find((e) => e.type === 'm.room.power_levels');
    return pl ? send(200, pl.content) : send(404, { errcode: 'M_NOT_FOUND', error: 'Not found' });
  }
  if (mChild && room) {
    room.state.push({ type: 'm.space.child', state_key: decodeURIComponent(mChild[2]), sender: utente, content: body });
    return send(200, {});
  }
  if (mMessages && room) {
    const chunk = [...room.timeline].reverse();
    return send(200, { chunk, end: 't fine' });
  }
  if (mSend && room) {
    const ev = evento(room, utente, decodeURIComponent(mSend[2]), body);
    return send(200, { event_id: ev.event_id });
  }
  if (mRedact && room) {
    const ev = evento(room, utente, 'm.room.redaction', {}, { redacts: decodeURIComponent(mRedact[2]) });
    return send(200, { event_id: ev.event_id });
  }
  if (mReceipt && room) {
    ephemeralQueue.push({ roomId: room.id, ev: { type: 'm.receipt', content: { [decodeURIComponent(mReceipt[2])]: { 'm.read': { [utente]: { ts: Date.now() } } } } } });
    return send(200, {});
  }
  if (mTyping && room) {
    ephemeralQueue.push({ roomId: room.id, ev: { type: 'm.typing', content: { user_ids: [decodeURIComponent(mTyping[2])] } } });
    return send(200, {});
  }
  if (mPush) {
    richieste.pushrules.push({ roomId: decodeURIComponent(mPush[1]), body });
    return send(200, {});
  }
  if (mDevices) return send(200, { devices: [{ device_id: 'DEV-TONY', display_name: 'V6 Chat Web' }] });
  if (mLogout) {
    revocati.add(token);
    return send(200, {});
  }
  if (mPresence) return send(200, { presence: 'online', currently_active: true, last_active_ago: 0 });
  if (mProfile) return send(200, { displayname: 'Maria Rossi' });
  return send(404, { errcode: 'M_UNRECOGNIZED', error: 'Unrecognized request' });
});

/* ── Test ────────────────────────────────────────────────────────────────── */

let passati = 0;
function ok(cond, msg) {
  if (!cond) {
    console.error('FAIL: ' + msg);
    server.close();
    process.exit(1);
  }
  passati++;
  console.log('ok ' + msg);
}

(async () => {
  await new Promise((r) => server.listen(PORT, r));
  const matrix = await import(new URL('../../apps/impresa/src/lib/chat/matrix.ts', import.meta.url).href);

  /* Sessione: persistenza localStorage (il bug del login al rientro passa da qui). */
  ok(matrix.loadSession() === null, 'sessione: nessuna al primo avvio');
  const provvisoria = { baseUrl: BASE, userId: '@tony:v6test', accessToken: 'tok-tony', deviceId: 'DEV-TONY' };
  matrix.saveSession(provvisoria);
  ok(JSON.stringify(matrix.loadSession()) === JSON.stringify(provvisoria), 'sessione: salvata e riletta identica');

  /* Login. */
  let erroreLogin = '';
  try { await matrix.login(BASE, 'tony', 'sbagliata'); } catch (e) { erroreLogin = e.message; }
  ok(erroreLogin === 'Credenziali non valide', 'login con password sbagliata -> messaggio chiaro');
  const session = await matrix.login(BASE, 'tony', 'pass-v6');
  ok(session.userId === '@tony:v6test' && session.accessToken === 'tok-tony' && session.deviceId === 'DEV-TONY', 'login -> sessione completa');

  const c = new matrix.V6ChatClient(session);
  await c.initialSync();

  /* Tavolo: spazio con poteri 100 e tipo. */
  const tavoloId = await c.createTavolo({ name: 'Tavolo Roe', topic: 'Trattativa 2026', tipo: 'trattativa', invitati: ['@maria:v6test'], moderatori: ['maria'] });
  const creaTavolo = richieste.createRoom[richieste.createRoom.length - 1].body;
  ok(creaTavolo.creation_content.type === 'm.space', 'createTavolo: creation_content m.space');
  ok(creaTavolo.power_level_content_override.users['@tony:v6test'] === 100 && creaTavolo.power_level_content_override.users['@maria:v6test'] === 100, 'createTavolo: creatore e moderatore a 100');
  ok(creaTavolo.power_level_content_override.invite === 50 && creaTavolo.power_level_content_override['m.space.child'] === 0, 'createTavolo: invitare 50, creare chat 0');
  ok(creaTavolo.initial_state.some((e) => e.type === 'it.v6.tipo' && e.content.tipo === 'trattativa'), 'createTavolo: tipo viaggia nella creazione');
  ok(creaTavolo.invite.includes('@maria:v6test'), 'createTavolo: invitato come mxid completo');
  const tavolo = await c.getRoomInfo(tavoloId);
  ok(tavolo.isSpace && tavolo.tipo === 'trattativa' && tavolo.name === 'Tavolo Roe' && tavolo.memberCount === 1, 'getRoomInfo: tavolo letto da GET /state (array di eventi)');

  /* Chat di lavoro dentro il tavolo, con invito completato in mxid. */
  const chatId = await c.createRoom({ name: 'Chat lavoro', topic: 'Offerta', parentId: tavoloId, invitati: ['denis.deste'] });
  const creaChat = richieste.createRoom[richieste.createRoom.length - 1].body;
  ok(creaChat.invite.includes('@denis.deste:v6test'), 'createRoom: localpart completato con il dominio del proprio account');
  const tavoloDopo = await c.getRoomInfo(tavoloId);
  ok(tavoloDopo.childIds.includes(chatId), 'createRoom con parentId: legato al tavolo via m.space.child');
  const infoChat = await c.getRoomInfo(chatId);
  ok(infoChat.name === 'Chat lavoro' && !infoChat.isSpace && infoChat.memberCount === 1, 'getRoomInfo: chat di lavoro letta correttamente');

  /* DM con completamento mxid e titolo dal localpart. */
  const dmId = await c.createDM('denis.deste');
  const creaDm = richieste.createRoom[richieste.createRoom.length - 1].body;
  ok(creaDm.is_direct === true && creaDm.preset === 'trusted_private_chat', 'createDM: convenzione Matrix is_direct + trusted_private_chat');
  ok(creaDm.name === 'Denis Deste', 'createDM: titolo dal localpart (displayName)');

  /* Messaggi: invio, risposta, reazione, modifica, cancellazione. */
  const primo = await c.sendMessage(chatId, 'Ciao team');
  ok(primo.id && primo.sender === '@tony:v6test' && primo.body === 'Ciao team', 'sendMessage: evento creato');
  const secondo = await c.sendMessage(chatId, 'Perfetto', primo.id);
  const invioRisposta = [...rooms.get(chatId).timeline].reverse().find((e) => e.event_id === secondo.id);
  ok(invioRisposta.content['m.relates_to']['m.in_reply_to'].event_id === primo.id && invioRisposta.content.formatted_body.includes('> Perfetto'), 'sendMessage con replyTo: m.in_reply_to + citazione');

  await c.inviaReazione(chatId, primo.id, '\ud83d\udc4d');
  let cronologia = await c.getMessages(chatId);
  ok(cronologia.length === 2 && cronologia[0].reazioni && cronologia[0].reazioni['\ud83d\udc4d'].count === 1 && cronologia[0].reazioni['\ud83d\udc4d'].mioEventId, 'getMessages: reazione aggregata per emoji con mioEventId');
  ok(cronologia[1].rispostaA && cronologia[1].rispostaA.testo === 'Ciao team' && cronologia[1].rispostaA.autore === '@tony:v6test', 'getMessages: risposta collegata all\'originale (autore e testo)');

  await c.modificaMessaggio(chatId, secondo.id, 'Perfetto, procediamo');
  cronologia = await c.getMessages(chatId);
  const modificato = cronologia.find((m) => m.id === secondo.id);
  ok(modificato.body === 'Perfetto, procediamo' && modificato.modificato === true, 'getMessages: m.replace sostituisce il testo originale');

  const debrief = await c.sendDebriefManuale(chatId, 'Debrief incontro: evasi 3 punti', 2);
  cronologia = await c.getMessages(chatId);
  const debriefLetto = cronologia.find((m) => m.id === debrief.id);
  ok(debriefLetto.tipo === 'debrief' && debriefLetto.versione === 2 && debriefLetto.aggiornamento === true, 'debrief manuale: tipo debrief con versione e aggiornamento');

  const sondaggioId = await c.inviaSondaggio(chatId, 'Pranzo insieme?', ['Si', 'No']);
  await c.votaSondaggio(chatId, sondaggioId, 'Si');
  cronologia = await c.getMessages(chatId);
  const sondaggio = cronologia.find((m) => m.id === sondaggioId);
  ok(sondaggio.tipo === 'sondaggio' && sondaggio.sondaggio.opzioni.join(',') === 'Si,No', 'sondaggio: evento dedicato con opzioni');
  ok(sondaggio.reazioni && sondaggio.reazioni['\ud83d\udcca Si'].count === 1, 'votaSondaggio: voto come reazione chiavata');

  await c.cancellaMessaggio(chatId, secondo.id);
  cronologia = await c.getMessages(chatId);
  ok(!cronologia.some((m) => m.id === secondo.id), 'cancellaMessaggio: redaction rimuove il messaggio dalla cronologia');

  /* Livelli di potere. */
  ok(await c.mioLivello(tavoloId) === 100, 'mioLivello: 100 nel tavolo');
  ok(await c.mioLivello(chatId) === 0, 'mioLivello: default 0 nella chat di lavoro');

  /* Effimeri: typing di un altro utente via long-poll (il typing va messo in
   * coda PRIMA della sync con since: la richiesta long-poll parte subito). */
  await new Promise((resolve, reject) => {
    const r = http.request(BASE + '/_matrix/client/v3/rooms/' + encodeURIComponent(chatId) + '/typing/' + encodeURIComponent(TOKENS['tok-maria']) + '?timeout=0', { method: 'PUT', headers: { Authorization: 'Bearer tok-maria', 'Content-Type': 'application/json' } }, () => resolve());
    r.on('error', reject);
    r.end(JSON.stringify({ typing: true, timeout: 6000 }));
  });
  const eff = await new Promise((resolve) => {
    c.longPoll(() => {}, () => resolve(null), (e) => resolve(e));
  });
  ok(eff && eff.some((e) => e.roomId === chatId && (e.typing || []).includes('@maria:v6test')), 'longPoll: typing di maria arriva come evento effimero');

  /* Best-effort: ricevuta, typing, mute, presenza, profilo, dispositivi. */
  await c.inviaRicevuta(chatId, primo.id);
  await c.inviaTyping(chatId, true);
  await c.impostaMuto(chatId, true);
  ok(richieste.pushrules.length === 1 && richieste.pushrules[0].roomId === chatId && richieste.pushrules[0].body.actions.length === 0, 'impostaMuto: regola push per-room senza azioni');
  const presenza = await c.getPresenza('@maria:v6test');
  ok(presenza && presenza.presenza === 'online' && presenza.attivoOra === true, 'getPresenza: online e attivo ora');
  const profilo = await c.profiloDi('@maria:v6test');
  ok(profilo.nome === 'Maria Rossi', 'profiloDi: displayname dal homeserver');
  const dispositivi = await c.listaDispositivi();
  ok(dispositivi.length === 1 && dispositivi[0].device_id === 'DEV-TONY', 'listaDispositivi: sessioni attive');

  /* Helper di presentazione. */
  ok(matrix.localpart('@tony:v6test') === 'tony', 'localpart: estratto e minuscolo');
  ok(matrix.displayName('@denis.deste:v6test') === 'Denis Deste', 'displayName: punti e iniziali maiuscole');
  ok(matrix.initials('@denis.deste:v6test') === 'DD', 'initials: due iniziali');
  ok(typeof matrix.avatarColor('@tony:v6test') === 'string' && matrix.avatarColor('@tony:v6test').startsWith('#'), 'avatarColor: colore deterministico');
  ok(matrix.formatDay(Date.now()) === 'Oggi', 'formatDay: oggi in italiano');

  /* Logout: token revocato -> 401 confermato da /whoami -> sessione svuotata. */
  await c.logout();
  let erroreDopo = '';
  try { await c.getJoinedRooms(); } catch (e) { erroreDopo = e.message; }
  ok(!!erroreDopo, 'dopo il logout le chiamate falliscono (' + erroreDopo + ')');
  ok(matrix.loadSession() === null, 'token morto confermato da /whoami: sessione svuotata dal localStorage');

  console.log('\nE2E CHAT OK: ' + passati + ' verifiche superate');
  server.close();
  process.exit(0);
})().catch((e) => {
  console.error('ERRORE: ' + (e && e.stack || e));
  server.close();
  process.exit(1);
});
