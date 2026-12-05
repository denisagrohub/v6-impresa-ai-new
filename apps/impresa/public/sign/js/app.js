/* V6 Sign — PWA di firma per gli invitati (aziende esterne e secondo firmatario).
 * Nessun account, nessun lucchetto: l'accesso È il token dell'invito
 * (#invito=<token> nel link ricevuto via email), firmato HMAC dal server V6 e
 * vincolato a: un documento (hash SHA-256 del PDF), certi campi, una scadenza
 * e un uso unico. Il PDF NON arriva come allegato email: sta in memoria sul
 * server V6, legato al token, e si scarica solo qui; l'app verifica l'hash
 * prima di aprire la pratica.
 *
 * Cache locale (IndexedDB): il documento e l'avanzamento della pratica sono
 * salvati sul dispositivo. Se il server si riaddormenta a metà firma, perde
 * il PDF per un riavvio o l'app viene chiusa, riaprendo il link si riprende
 * esattamente da dove si era fermati; il firmato resta in cache finché
 * invio e consumo del token non hanno entrambi successo (niente duplicati).
 * Tutto best-effort: senza cache la firma procede come prima.
 *
 * Flusso: verifica invito -> apri il PDF (dal server o ripreso dalla cache) ->
 * controllo hash -> compilazione dei soli campi autorizzati -> firma touch sui
 * soli target autorizzati -> invio del firmato all'amministrazione -> consumo
 * del token.
 */

const $ = (id) => document.getElementById(id);

const PDFLIB_URL = 'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js';
const SIGNPAD_URL = 'https://unpkg.com/signature_pad@5/dist/signature_pad.umd.min.js';
const DEFAULT_API_BASE = 'https://v6-document-api.onrender.com/api';
const SIG_STORE = 'v6-sign-signature';

function apiBase() {
  try {
    const custom = (localStorage.getItem('v6-sign-api') || '').trim().replace(/\/+$/, '');
    if (custom) return custom.endsWith('/api') ? custom : custom + '/api';
  } catch (_) {}
  return DEFAULT_API_BASE;
}

/* ---------- utilità ---------- */

function show(id) {
  for (const v of ['view-gate', 'view-loading', 'view-open', 'view-form', 'view-done']) {
    $(v).classList.toggle('hidden', v !== id);
  }
  window.scrollTo(0, 0);
}

function status(el, text, kind) {
  const box = $(el);
  box.textContent = text;
  box.className = 'status ' + (kind || 'info');
}

function hideStatus(el) { $(el).className = 'status hidden'; }

function loadScript(url, errText) {
  return new Promise((resolve, reject) => {
    if (document.querySelector('script[data-src="' + url + '"]')) return resolve();
    const s = document.createElement('script');
    s.src = url;
    s.dataset.src = url;
    s.onload = resolve;
    s.onerror = () => reject(new Error(errText || 'Impossibile scaricare una libreria'));
    document.head.appendChild(s);
  });
}

async function loadPdfLib() { await loadScript(PDFLIB_URL, 'Impossibile scaricare pdf-lib'); }
async function loadSignPad() { await loadScript(SIGNPAD_URL, 'Impossibile scaricare la libreria firma'); }

async function sha256Hex(data) {
  const buf = data instanceof Uint8Array ? data : new TextEncoder().encode(String(data));
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function bytesToB64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function stripAccents(text) {
  return String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function prettify(name) {
  const spaced = String(name).replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function fmtDate(iso) {
  try { return new Date(iso).toLocaleString('it-IT', { dateStyle: 'long', timeStyle: 'short' }); }
  catch (_) { return String(iso); }
}

function parseInvite() {
  const hash = location.hash.match(/invito=([A-Za-z0-9\-_=.]+)/);
  if (hash) return hash[1];
  const query = location.search.match(/[?&]invito=([A-Za-z0-9\-_=.]+)/);
  return query ? query[1] : null;
}

/* ---------- cache locale (IndexedDB) ---------- */

const CACHE_DB = 'v6-sign-cache';
const CACHE_STORE = 'pratiche';

function openCache() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(CACHE_DB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(CACHE_STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (_) { resolve(null); }
  });
}

async function cacheGet(token) {
  const db = await openCache();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(CACHE_STORE, 'readonly').objectStore(CACHE_STORE).get(token);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch (_) { resolve(null); }
  });
}

async function cachePut(token, rec) {
  const db = await openCache();
  if (!db) return;
  try {
    rec.savedAt = Date.now();
    await new Promise((resolve) => {
      const req = db.transaction(CACHE_STORE, 'readwrite').objectStore(CACHE_STORE).put(rec, token);
      req.onsuccess = resolve;
      req.onerror = resolve;
    });
  } catch (_) { /* la cache non deve mai bloccare la firma */ }
}

async function cacheDel(token) {
  const db = await openCache();
  if (!db) return;
  try {
    await new Promise((resolve) => {
      const req = db.transaction(CACHE_STORE, 'readwrite').objectStore(CACHE_STORE).delete(token);
      req.onsuccess = resolve;
      req.onerror = resolve;
    });
  } catch (_) { /* best-effort */ }
}

/* Pulizia dei residui: pratiche senza firmato scadute da più di una settimana
 * (il token è comunque morto). Best-effort, una tantum ad avvio. */
async function cachePrune() {
  const db = await openCache();
  if (!db) return;
  try {
    const store = db.transaction(CACHE_STORE, 'readwrite').objectStore(CACHE_STORE);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return;
      const rec = cur.value;
      if (rec && !rec.final && rec.expireAt && rec.expireAt < Date.now() - 86400000 * 7) cur.delete();
      cur.continue();
    };
  } catch (_) { /* best-effort */ }
}

/* Salva l'avanzamento della pratica (risposte + firme) dopo ogni passo. */
function saveProgress() {
  if (!state.token || !state.info) return;
  void cachePut(state.token, {
    token: state.token,
    name: state.info.doc.name,
    email: state.info.email,
    docSha: state.info.doc.sha256,
    expireAt: Number(state.info.exp) || 0,
    info: state.info,
    bytes: state.bytes,
    progress: {
      qIndex: state.qIndex,
      answers: [...state.answers],
      signatures: [...state.signatures]
    },
    final: null
  });
}

/* Consolida il firmato in cache (sent=true solo dopo l'invio riuscito:
 * così se l'app si chiude tra invio e consume non si reinvia un duplicato). */
async function saveFinalRecord(sent) {
  const prev = (await cacheGet(state.token)) || {};
  await cachePut(state.token, {
    ...prev,
    token: state.token,
    name: prev.name || (state.info ? state.info.doc.name : ''),
    email: prev.email || (state.info ? state.info.email : ''),
    docSha: prev.docSha || (state.info ? state.info.doc.sha256 : ''),
    expireAt: prev.expireAt || (state.info ? Number(state.info.exp) || 0 : 0),
    info: prev.info || state.info,
    bytes: prev.bytes || state.bytes,
    progress: null,
    final: { bytes: state.finalBytes, sent: !!sent }
  });
}

/* ---------- server ---------- */

async function post(path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(apiBase() + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: {}, networkError: err.name !== 'AbortError' };
  } finally {
    clearTimeout(timer);
  }
}

/* Cold start di Render (~90s): si richiede la salute del server finché non risponde. */
async function wakeServer() {
  const deadline = Date.now() + 90000;
  const msgs = ['Accendo il server V6…', 'Ancora un momento…', 'Quasi pronto…'];
  let i = 0;
  while (Date.now() < deadline) {
    const box = document.querySelector('#view-loading #loading-text') || $('loading-text');
    if (box) box.textContent = msgs[i % msgs.length];
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(apiBase() + '/health', { signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.ok) return true;
      }
    } catch (_) { /* server ancora freddo */ }
    i++;
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}

async function verifyInvite(token) {
  let r = await post('/app/invite/verify', { token });
  if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
    const awake = await wakeServer();
    if (awake) r = await post('/app/invite/verify', { token });
  }
  return r;
}

/* Il documento NON arriva come allegato email: viaggia solo qui, dal server,
 * legato al token. Chi riceve l'invito non ha nessun file da scaricare e
 * firmare con altre app: l'unico modo di vedere e firmare il documento è
 * V6 Sign. Dopo l'invio il firmatario ottiene comunque la sua copia firmata. */
async function fetchDocument(token) {
  const url = apiBase() + '/app/invite/document?token=' + encodeURIComponent(token);
  try {
    const res = await fetch(url);
    if (res.status === 410) return { err: 'Questo invito è già stato usato: la firma è stata completata o l\'accesso è stato chiuso.', status: 410 };
    if (res.status === 401) return { err: 'Invito scaduto o non valido. Chiedi a V6 Impresa un nuovo invito.', status: 401 };
    if (res.status === 404) return { err: 'Il documento non è più disponibile sul server (riavvio del servizio): chiedi a V6 Impresa un nuovo invito.', status: 404 };
    if (!res.ok) return { err: 'Il server ha risposto con un errore (' + res.status + '). Riprova più tardi.', status: res.status };
    const bytes = new Uint8Array(await res.arrayBuffer());
    return { bytes };
  } catch (_) {
    return { err: 'Rete non disponibile: controlla la connessione e riapri il link.' };
  }
}

/* ---------- lettura del PDF (campi autorizzati) ---------- */

function fieldInfo(field) {
  const name = field.getName();
  const ctor = field.constructor.name;
  if (ctor === 'PDFTextField') return { name, kind: 'text', value: field.getText() || '' };
  if (ctor === 'PDFCheckBox') return { name, kind: 'checkbox', value: field.isChecked() ? 'Sì' : '' };
  if (ctor === 'PDFDropdown') {
    const sel = field.getSelected();
    return { name, kind: 'choice', options: field.getOptions().filter(Boolean), value: (sel && sel[0]) || '' };
  }
  if (ctor === 'PDFRadioGroup') {
    return { name, kind: 'choice', options: field.getOptions().filter(Boolean), value: field.getSelected() || '' };
  }
  if (ctor === 'PDFOptionList') {
    const sel = field.getSelected();
    return { name, kind: 'choice', options: field.getOptions().filter(Boolean), value: (sel && sel[0]) || '' };
  }
  return null;
}

async function extractAllowed(bytes, allowed) {
  await loadPdfLib();
  const lib = window.PDFLib;
  const doc = await lib.PDFDocument.load(bytes, { ignoreEncryption: true });
  const allow = new Set(allowed.map((f) => String(f).trim().toLowerCase()));
  const out = { doc, fields: [], targets: [] };
  const form = doc.getForm();
  for (const f of form.getFields()) {
    const info = fieldInfo(f);
    if (!info || !allow.has(info.name.toLowerCase())) continue;
    out.fields.push(info);
  }
  /* Target di firma: widget /Sig con rettangolo, filtrati sui campi autorizzati. */
  try {
    const acroForm = form.acroForm;
    const formDict = acroForm && (acroForm.dict || acroForm);
    const fieldsRef = formDict && formDict.get(lib.PDFName.of('Fields'));
    const pages = doc.getPages();
    if (fieldsRef) {
      for (const ref of fieldsRef.asArray()) {
        const dict = doc.context.lookup(ref);
        const ft = dict && dict.get(lib.PDFName.of('FT'));
        if (!ft || ft.toString() !== '/Sig') continue;
        const fieldName = pdfTextValue(dict.get(lib.PDFName.of('T'))) || 'Firma';
        if (!allow.has(String(fieldName).toLowerCase())) continue;
        const kids = dict.get(lib.PDFName.of('Kids'));
        const widgets = kids ? kids.asArray().map((r) => doc.context.lookup(r)) : [dict];
        for (const w of widgets) {
          if (!w || !w.get(lib.PDFName.of('Rect'))) continue;
          const rect = w.get(lib.PDFName.of('Rect')).asRectangle();
          let pageIndex = pages.length - 1;
          const pageRef = w.get(lib.PDFName.of('P'));
          if (pageRef) {
            const idx = pages.findIndex((p) => p.ref === pageRef);
            if (idx >= 0) pageIndex = idx;
          }
          out.targets.push({ pageIndex, rect, name: fieldName });
        }
      }
    }
  } catch (_) { /* nessun target di firma rilevabile */ }
  return out;
}

function pdfTextValue(obj) {
  try {
    if (!obj) return '';
    if (typeof obj === 'string') return obj.replace(/^\(|\)$/g, '');
    const v = obj.decodeText ? obj.decodeText() : (obj.asString ? obj.asString() : String(obj));
    return String(v).replace(/^\(|\)$/g, '');
  } catch (_) { return ''; }
}

/* ---------- stato della sessione ---------- */

const state = {
  token: null,
  info: null,          // { email, doc:{name,sha256}, fields, exp, notifyTo }
  bytes: null,         // PDF caricato (Uint8Array)
  questions: [],       // campi da compilare + firme
  qIndex: 0,
  answers: new Map(),  // fieldName -> value
  signatures: new Map(), // targetName -> png bytes
  finalBytes: null
};

function buildQuestions(allowed) {
  const qs = [];
  for (const info of allowed.fields) {
    const label = prettify(info.name);
    if (info.kind === 'text' && !info.value.trim()) {
      qs.push({ type: 'text', info, label });
    } else if (info.kind === 'checkbox' && !info.value) {
      qs.push({ type: 'yesno', info, label });
    } else if (info.kind === 'choice' && (!info.value || !info.options.includes(info.value))) {
      qs.push({ type: 'choice', info, label, options: info.options });
    }
  }
  for (const t of allowed.targets) {
    qs.push({ type: 'sign', info: { name: t.name }, label: 'Firma: ' + prettify(t.name), target: t });
  }
  return qs;
}

/* ---------- schermate ---------- */

function showGate(message) {
  show('view-gate');
  if (message) {
    const card = document.querySelector('#view-gate .card');
    const p = document.createElement('p');
    p.className = 'status err';
    p.textContent = message;
    card.appendChild(p);
  }
}

async function boot() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sign/sw.js').catch(() => {});
  }
  const token = parseInvite();
  if (!token) { showGate(); return; }
  state.token = token;
  void cachePrune();
  const cached = await cacheGet(token);

  /* Pratica già firmata in cache: si mostra direttamente il done. Se l'invio
   * non era ancora riuscito si ritenta qui (senza duplicati: la marca 'sent'
   * viene scritta prima del consume). */
  if (cached && cached.final && cached.final.bytes) {
    state.info = cached.info || { email: cached.email, notifyTo: cached.email, doc: { name: cached.name, sha256: cached.docSha }, fields: [] };
    state.finalBytes = cached.final.bytes;
    $('done-to').textContent = state.info.notifyTo || state.info.email;
    show('view-done');
    if (cached.final.sent) {
      status('done-status', '✅ Il documento firmato era già stato inviato: chiudo definitivamente la pratica.', 'ok');
      await post('/app/invite/consume', { token });
      await cacheDel(token);
      return;
    }
    status('done-status', 'Documento già firmato su questo dispositivo: riprovo l’invio…', 'info');
    const done = await deliverAndConsume();
    if (done.ok) {
      await cacheDel(token);
      status('done-status', '✅ Documento firmato inviato a ' + done.payload.to + '.', 'ok');
    } else {
      status('done-status', 'Invio ancora in sospeso (' + (done.status || 'rete') + '): la copia firmata resta sul dispositivo. Riapri questo link più tardi per ritentare, oppure scaricala qui sotto.', 'err');
    }
    return;
  }

  show('view-loading');
  $('loading-text').textContent = 'Verifico l\'invito…';
  const r = await verifyInvite(token);
  /* Offline con pratica in corso in cache: si prosegue senza server (pdf-lib
   * è precache nel SW); per l'invio finale servirà la rete. */
  const offline = !r.ok && r.status === 0 && cached && cached.bytes && cached.info;
  if (offline) {
    state.info = cached.info;
  } else {
    if (r.status === 410) { showGate('Questo invito è già stato usato: la firma è stata completata o l\'accesso è stato chiuso.'); return; }
    if (r.status === 401) { showGate('Invito scaduto o non valido. Chiedi a V6 Impresa un nuovo invito.'); return; }
    if (!r.ok || !r.data || !r.data.ok) {
      showGate(r.status === 503
        ? 'Il server non ha ancora gli inviti configurati: avvisa V6 Impresa.'
        : 'Server irraggiungibile: controlla la connessione e riapri il link.');
      return;
    }
    state.info = r.data;
  }
  /* Documento scaricato dal server, legato al token — mai da un allegato email.
   * Se il server l'ha perso per un riavvio (404) ma la cache locale ce l'ha con
   * l'impronta giusta, si riprende da lì. */
  $('loading-text').textContent = offline ? 'Riprendo la pratica dal dispositivo…' : 'Ricevo il documento protetto…';
  let doc = { bytes: null, err: null };
  if (offline) {
    doc = { bytes: cached.bytes };
    state._fromCache = true;
  } else {
    doc = await fetchDocument(token);
    if (doc.err && doc.status === 404 && cached && cached.bytes && cached.docSha === state.info.doc.sha256) {
      doc = { bytes: cached.bytes };
      state._fromCache = true;
    }
  }
  if (doc.err) { showGate(doc.err); return; }
  const hash = await sha256Hex(doc.bytes);
  if (hash !== state.info.doc.sha256) {
    showGate('Il documento non corrisponde all\'impronta dell\'invito: avvisa V6 Impresa.');
    return;
  }
  state.bytes = doc.bytes;
  void cachePut(token, {
    token,
    name: state.info.doc.name,
    email: state.info.email,
    docSha: hash,
    expireAt: Number(state.info.exp) || 0,
    info: state.info,
    bytes: doc.bytes,
    progress: (cached && cached.progress) || null,
    final: null
  });
  $('inv-doc').textContent = state.info.doc.name;
  $('inv-email').textContent = state.info.email;
  $('inv-exp').textContent = fmtDate(new Date(state.info.exp).toISOString());
  $('inv-nfields').textContent = state.info.fields.length + (state.info.fields.length === 1 ? ' campo da completare' : ' campi da completare');
  show('view-open');
  if (offline || state._fromCache) {
    status('open-status', offline
      ? '↻ Server non raggiungibile: pratica ripresa dalla memoria del dispositivo (offline). Per l’invio finale servirà la rete.'
      : '↻ Documento ripreso dalla memoria del dispositivo (il server l’aveva perso per un riavvio).', 'info');
  }
}

async function startSigning() {
  const box = 'open-status';
  hideStatus(box);
  try {
    status(box, 'Preparo i campi dell\'invito…', 'info');
    const allowed = await extractAllowed(state.bytes, state.info.fields);
    if (!allowed.fields.length && !allowed.targets.length) {
      status(box, '❌ Nel PDF non risultano i campi previsti dall\'invito: avvisa V6 Impresa.', 'err');
      return;
    }
    state.questions = buildQuestions(allowed);
    state.qIndex = 0;
    state.answers = new Map();
    state.signatures = new Map();
    /* Ripresa del progresso salvato in cache locale (risposte e firme già
     * date): si riparte dal passo successivo all'ultimo completato. */
    let resumed = 0;
    try {
      const cached = await cacheGet(state.token);
      if (cached && cached.progress && state.questions.length) {
        const p = cached.progress;
        const idx = Math.min(Math.max(p.qIndex | 0, 0), state.questions.length - 1);
        if (idx > 0) {
          state.qIndex = idx;
          state.answers = new Map(p.answers || []);
          state.signatures = new Map(p.signatures || []);
          resumed = idx;
        }
      }
    } catch (_) { /* best-effort */ }
    show('view-form');
    renderQuestion();
    if (resumed) {
      status('form-status', '↻ Pratica ripresa: ' + resumed + ' di ' + state.questions.length + ' passi già completati.', 'info');
    }
  } catch (err) {
    status(box, 'Errore leggendo il PDF: ' + err.message, 'err');
  }
}

function renderQuestion() {
  hideStatus('form-status');
  const q = state.questions[state.qIndex];
  const total = state.questions.length;
  $('progress-fill').style.width = (state.qIndex / total) * 100 + '%';
  $('q-label').textContent = q.label;
  $('q-pdf').textContent = 'Documento: ' + state.info.doc.name + ' · passo ' + (state.qIndex + 1) + ' di ' + total;
  const holder = $('q-holder');
  holder.innerHTML = '';
  $('btn-next').textContent = state.qIndex === total - 1 ? 'Completa e invia ✅' : 'Avanti';
  if (q.type === 'text') {
    const input = document.createElement('input');
    input.type = 'text';
    input.id = 'q-input';
    input.placeholder = q.label;
    holder.appendChild(input);
    setTimeout(() => input.focus(), 50);
  } else if (q.type === 'yesno') {
    const sel = document.createElement('select');
    sel.id = 'q-input';
    sel.append(new Option('— scegli —', ''), new Option('Sì', 'Sì'), new Option('No', 'No'));
    holder.appendChild(sel);
  } else if (q.type === 'choice') {
    const sel = document.createElement('select');
    sel.id = 'q-input';
    sel.append(new Option('— scegli —', ''));
    for (const opt of q.options) sel.append(new Option(opt, opt));
    holder.appendChild(sel);
  } else if (q.type === 'sign') {
    renderSignaturePad(holder, q);
  }
}

function renderSignaturePad(holder, q) {
  const wrap = document.createElement('div');
  wrap.className = 'sig-wrap';
  const canvas = document.createElement('canvas');
  canvas.id = 'sig-canvas';
  wrap.appendChild(canvas);
  holder.appendChild(wrap);
  const row = document.createElement('div');
  row.className = 'row';
  const clear = document.createElement('button');
  clear.className = 'btn ghost small';
  clear.textContent = '🧹 Pulisci';
  clear.addEventListener('click', () => { state._pad.clear(); });
  row.appendChild(clear);
  let saved = null;
  try { saved = localStorage.getItem(SIG_STORE); } catch (_) {}
  if (saved) {
    const useSaved = document.createElement('button');
    useSaved.className = 'btn ghost small';
    useSaved.textContent = '✍️ Usa la firma salvata';
    useSaved.addEventListener('click', () => {
      state._savedPng = base64ToBytes(saved);
      advance();
    });
    row.appendChild(useSaved);
  }
  holder.appendChild(row);
  const note = document.createElement('p');
  note.className = 'note';
  note.textContent = 'Firma con il dito o con il mouse nel riquadro. La firma viene applicata solo a questo documento.';
  holder.appendChild(note);

  const ratio = Math.max(window.devicePixelRatio || 1, 2);
  canvas.width = canvas.offsetWidth * ratio;
  canvas.height = canvas.offsetHeight * ratio;
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  state._pad = new window.SignaturePad(canvas, { penColor: '#1e1b4b', backgroundColor: 'rgba(255,255,255,0)' });
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* Ritaglio della firma con margine costante (la firma deve stare nel box). */
function trimSignature(canvas) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  const img = ctx.getImageData(0, 0, width, height);
  const d = img.data;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (d[(y * width + x) * 4 + 3] > 10) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  const pad = 12;
  minX = Math.max(minX - pad, 0); minY = Math.max(minY - pad, 0);
  maxX = Math.min(maxX + pad, width - 1); maxY = Math.min(maxY + pad, height - 1);
  const cw = maxX - minX + 1, ch = maxY - minY + 1;
  const out = document.createElement('canvas');
  out.width = cw; out.height = ch;
  out.getContext('2d').drawImage(canvas, minX, minY, cw, ch, 0, 0, cw, ch);
  const b64 = out.toDataURL('image/png').split(',')[1];
  return base64ToBytes(b64);
}

function currentAnswer(q) {
  if (q.type === 'sign') return state._savedPng || null;
  const input = $('q-input');
  if (!input) return null;
  return input.value;
}

async function advance() {
  const q = state.questions[state.qIndex];
  if (!q) {
    /* Ultimo passo già superato: il bottone ora serve solo ai retry di
     * preparazione ('finish') o di invio ('send'), gestiti da un unico listener. */
    const retry = state._retry;
    state._retry = null;
    if (retry === 'send') await sendSigned();
    else await finish();
    return;
  }
  let value;
  if (q.type === 'sign') {
    value = state._savedPng || trimSignature($('sig-canvas'));
    state._savedPng = null;
    if (!value) {
      status('form-status', 'La firma è vuota: firmare nel riquadro o usare la firma salvata.', 'err');
      return;
    }
    state.signatures.set(q.info.name, value);
    try { localStorage.setItem(SIG_STORE, bytesToB64(value)); } catch (_) {}
  } else {
    value = currentAnswer(q);
    if (!value || !String(value).trim()) {
      status('form-status', 'Rispondi per continuare.', 'err');
      return;
    }
    state.answers.set(q.info.name, String(value).trim());
  }
  state.qIndex++;
  saveProgress();
  if (state.qIndex < state.questions.length) {
    renderQuestion();
  } else {
    await finish();
  }
}

/* ---------- applicazione dei valori e invio ---------- */

/* ---------- certificato di firma ---------- */

/* Appende al PDF firmato una pagina di certificato enterprise: loghi V6,
 * dati della firma (firmatario, data UTC, impronta SHA-256 del documento
 * firmato PRIMA dell'append), validità e monouso dell'invito, nota di metodo.
 * Va a fianco della riga di audit gia' impressa sulle pagine firmate: e' la
 * "pagella" che accompagna il documento, come fanno i firmatori commerciali.
 * Fallimenti non bloccano mai la firma: il firmato parte comunque. */
async function appendCertificatePdf(signedBytes) {
  const lib = window.PDFLib;
  const doc = await lib.PDFDocument.load(signedBytes, { ignoreEncryption: true });
  const signedSha = await sha256Hex(signedBytes);
  const page = doc.addPage([595.28, 841.89]);
  const W = 595.28, H = 841.89, M = 56;
  const helv = await doc.embedFont(lib.StandardFonts.Helvetica);
  const bold = await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const indigo = lib.rgb(0.192, 0.18, 0.506);
  const gold = lib.rgb(0.83, 0.69, 0.22);
  const ink = lib.rgb(0.11, 0.11, 0.31);
  const muted = lib.rgb(0.42, 0.44, 0.5);
  const white = lib.rgb(1, 1, 1);

  /* fascia intestazione con i due loghi affiancati */
  page.drawRectangle({ x: 0, y: H - 140, width: W, height: 140, color: indigo });
  try {
    const [gRes, sRes] = await Promise.all([
      fetch('/app/gestione/icons/icon-512.png'),
      fetch('/sign/icons/mark-192.png')
    ]);
    if (gRes.ok && sRes.ok) {
      const gImg = await doc.embedPng(new Uint8Array(await gRes.arrayBuffer()));
      const sImg = await doc.embedPng(new Uint8Array(await sRes.arrayBuffer()));
      page.drawImage(gImg, { x: M, y: H - 58, width: 44, height: 44 });
      page.drawImage(sImg, { x: M + 96, y: H - 58, width: 44, height: 44 });
      page.drawText('V6 IMPRESA', { x: M - 3, y: H - 72, size: 7.5, font: bold, color: white });
      page.drawText('V6 SIGN', { x: M + 95, y: H - 72, size: 7.5, font: bold, color: white });
    }
  } catch (_) { /* senza loghi la fascia resta pulita: non blocca */ }
  page.drawText('CERTIFICATO DI FIRMA', { x: M, y: H - 104, size: 19, font: bold, color: white });
  page.drawText('Documento firmato elettronicamente tramite V6 Sign', { x: M, y: H - 124, size: 9, font: helv, color: lib.rgb(0.85, 0.86, 0.95) });

  /* scheda dati della firma */
  let y = H - 178;
  const row = (label, value, vs) => {
    page.drawText(label, { x: M, y, size: 9, font: bold, color: indigo });
    page.drawText(String(value), { x: M + 130, y, size: vs || 9, font: helv, color: ink });
    y -= 22;
  };
  row('Documento', state.info.doc.name);
  row('Firmatario', state.info.email);
  row('Data e ora', new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC');
  row('Validità invito', state.info.exp
    ? 'fino al ' + new Date(state.info.exp).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
    : '—');
  row('Tipo di invito', 'monouso — token firmato con scadenza, consumato al termine dell\'invio');

  /* impronta SHA-256: va a capo perché 64 caratteri non entrano su una riga */
  page.drawText('Impronta SHA-256 del documento firmato', { x: M, y, size: 9, font: bold, color: indigo });
  y -= 16;
  for (let i = 0; i < signedSha.length; i += 48) {
    page.drawText(signedSha.slice(i, i + 48), { x: M + 130, y, size: 7.5, font: helv, color: ink });
    y -= 12;
  }
  y -= 14;

  /* nota di metodo (riquadro bordato oro, stile enterprise V6) */
  const noteLines = [
    '• Il documento originale è stato verificato tramite impronta SHA-256',
    '   all\'apertura dell\'invito: ogni modifica al file sarebbe rilevata.',
    '• Il link di firma è monouso: il documento non viaggia mai come allegato',
    '   email e è scaricabile solo tramite il token dell\'invitato.',
    '• Sulle pagine firmate è impressa la riga di audit con l\'email del',
    '   firmatario e la data UTC della firma.',
    '• La firma è elettronica con tracciamento e impronta crittografica;',
    '   non costituisce firma digitale qualificata (PAdES/CAdES).'
  ];
  const boxTop = y, boxH = 16 + noteLines.length * 13 + 10;
  page.drawRectangle({ x: M, y: boxTop - boxH, width: W - M * 2, height: boxH,
    borderColor: gold, borderWidth: 1.2, color: lib.rgb(0.99, 0.97, 0.92) });
  page.drawText('Nota di metodo', { x: M + 12, y: boxTop - 20, size: 10, font: bold, color: ink });
  let ny = boxTop - 38;
  for (const line of noteLines) {
    page.drawText(line, { x: M + 12, y: ny, size: 8, font: helv, color: ink });
    ny -= 13;
  }

  /* footer */
  page.drawText('www.v6impresa.it  ·  V6 Sign — firma elettronica V6 Impresa', { x: M, y: 42, size: 8, font: bold, color: indigo });
  page.drawText('Pagina generata automaticamente da V6 Sign — non firmabile', { x: M, y: 30, size: 7, font: helv, color: muted });

  return await doc.save();
}

async function finish() {
  const btn = $('btn-next');
  btn.disabled = true;
  btn.textContent = 'Preparo il documento…';
  try {
    await loadPdfLib();
    const lib = window.PDFLib;
    const doc = await lib.PDFDocument.load(state.bytes, { ignoreEncryption: true });
    const form = doc.getForm();
    for (const [name, value] of state.answers) {
      try {
        const field = form.getField(name);
        if (!field) continue;
        const ctor = field.constructor.name;
        if (ctor === 'PDFTextField') {
          try { field.setText(value); } catch (_) { field.setText(stripAccents(value)); }
        } else if (ctor === 'PDFCheckBox') {
          if (value === 'Sì' || value === 'Si') field.check(); else field.uncheck();
        } else if (ctor === 'PDFDropdown' || ctor === 'PDFRadioGroup' || ctor === 'PDFOptionList') {
          field.select(value);
        }
      } catch (err) { console.warn('Campo saltato: ' + name, err); }
    }
    const imgs = {};
    for (const q of state.questions) {
      if (q.type !== 'sign') continue;
      const png = state.signatures.get(q.info.name);
      if (!png) continue;
      const t = q.target;
      const page = doc.getPages()[t.pageIndex];
      if (!page) continue;
      if (!imgs[t.name]) imgs[t.name] = await doc.embedPng(png);
      const pad = Math.max(Math.min(t.rect.width, t.rect.height) * 0.06, 1);
      page.drawImage(imgs[t.name], {
        x: t.rect.x + pad,
        y: t.rect.y + pad,
        width: Math.max(t.rect.width - pad * 2, 1),
        height: Math.max(t.rect.height - pad * 2, 1)
      });
    }
    /* Riga di audit sulla pagina/e firmate: rende la firma riconoscibile come
     * avvenuta via V6 Sign (email del firmatario + data). Chi firmasse con
     * un'altra app produrrebbe un documento SENZA questa riga. */
    try {
      const font = await doc.embedFont(lib.StandardFonts.Helvetica);
      const stamp = 'Firmato elettronicamente con V6 Sign - ' + state.info.email + ' - ' +
        new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
      const signedPages = [...new Set(state.questions.filter((q) => q.type === 'sign').map((q) => q.target.pageIndex))];
      for (const pi of signedPages) {
        const page = doc.getPages()[pi];
        if (!page) continue;
        page.drawText(stamp, { x: 40, y: 24, size: 7.5, font, color: lib.rgb(0.45, 0.45, 0.55) });
      }
    } catch (_) { /* la riga di audit non deve mai bloccare la firma */ }
    state.finalBytes = await doc.save();
    /* Certificato di firma: pagina finale allegata al firmato. Se qualcosa va
     * storto (es. loghi non raggiungibili) la firma parte comunque senza. */
    try {
      state.finalBytes = await appendCertificatePdf(state.finalBytes);
    } catch (certErr) { console.warn('Certificato di firma non allegato:', certErr); }
    /* Firmato in cache: anche se l'app si chiude qui, riaprendo il link si
     * ritenta l'invio senza rifare la firma. */
    await saveFinalRecord(false);
  } catch (err) {
    state._retry = 'finish';
    status('form-status', 'Errore preparando il PDF: ' + err.message, 'err');
    btn.disabled = false;
    btn.textContent = '🔄 Riprova';
    return;
  }
  await sendSigned();
}

/* Solo trasporto: invio del firmato con wake server in caso di cold start.
 * Non tocca l'interfaccia, così è riutilizzabile anche dalla ripresa in cache. */
async function deliverSigned() {
  const dot = state.info.doc.name.lastIndexOf('.');
  const base = dot > 0 ? state.info.doc.name.slice(0, dot) : state.info.doc.name;
  const outName = base + '-firmato.pdf';
  const payload = {
    to: state.info.notifyTo || state.info.email,
    subject: 'Documento firmato — ' + state.info.doc.name,
    body: 'Documento firmato tramite V6 Sign.\nDocumento: ' + state.info.doc.name +
      '\nFirmatario: ' + state.info.email + '\nData: ' + new Date().toLocaleString('it-IT') +
      '\nAllegati: documento firmato + certificato di firma.',
    attachments: [{ filename: outName, content: bytesToB64(state.finalBytes) }]
  };
  let r = await post('/send', payload);
  if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
    const awake = await wakeServer();
    if (awake) r = await post('/send', payload);
  }
  return { ok: r.ok, status: r.status, payload };
}

/* Invio riuscito -> marca 'sent' in cache, consume del token, poi (a monte
 * nel chiamante) cancellazione della cache. La marca viene scritta PRIMA del
 * consume: se l'app si chiude in mezzo, alla riapertura non si reinvia un
 * duplicato. Il consume chiude comunque l'invito anche se la rete lo perde:
 * il server lo marca alla prima verifica successiva. */
async function deliverAndConsume() {
  const res = await deliverSigned();
  if (!res.ok) return res;
  await saveFinalRecord(true);
  await post('/app/invite/consume', { token: state.token });
  return res;
}

async function sendSigned() {
  const btn = $('btn-next');
  btn.disabled = true;
  btn.textContent = 'Invio…';
  const res = await deliverAndConsume();
  if (!res.ok) {
    state._retry = 'send';
    status('form-status', 'Invio non riuscito (' + (res.status || 'rete') + '). Puoi comunque scaricare il PDF firmato e inviarlo manualmente; l\'invito NON è chiuso e alla prossima apertura del link l\'invio viene ritentato automaticamente.', 'err');
    btn.disabled = false;
    btn.textContent = '🔄 Riprova l\'invio';
    return;
  }
  $('done-to').textContent = res.payload.to;
  show('view-done');
  status('done-status', '✅ Il documento firmato è stato inviato.', 'ok');
  await cacheDel(state.token);
}

function downloadSigned() {
  if (!state.finalBytes) return;
  const dot = state.info.doc.name.lastIndexOf('.');
  const base = dot > 0 ? state.info.doc.name.slice(0, dot) : state.info.doc.name;
  const blob = new Blob([state.finalBytes], { type: 'application/pdf' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = base + '-firmato.pdf';
  a.click();
  URL.revokeObjectURL(a.href);
  status('done-status', '✅ Copia salvata sul dispositivo.', 'ok');
}

/* ---------- installazione PWA ---------- */

let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvt = e;
  $('btn-install').classList.remove('hidden');
});

/* ---------- avvio ---------- */

$('btn-next').addEventListener('click', advance);
$('btn-start').addEventListener('click', startSigning);
$('btn-download').addEventListener('click', downloadSigned);
$('btn-install').addEventListener('click', async () => {
  if (!installEvt) return;
  installEvt.prompt();
  await installEvt.userChoice;
  installEvt = null;
  $('btn-install').classList.add('hidden');
});

boot();
