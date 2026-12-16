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
const PDFJS_URL = 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js';
const PDFJS_WORKER_URL = 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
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
  for (const v of ['view-gate', 'view-identity', 'view-loading', 'view-open', 'view-form', 'view-done']) {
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
async function loadPdfJs() {
  await loadScript(PDFJS_URL, 'Impossibile scaricare il visualizzatore PDF');
  if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
  }
}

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
    ots: prev.ots || state.ots || null,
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

/* Il tipo di campo si verifica con instanceof sulle classi esportate dal
 * namespace PDFLib: con il bundle minificato (pdf-lib.min.js) i nomi delle
 * classi sono offuscati e field.constructor.name NON e' 'PDFTextField'. */
function fieldInfo(field, lib) {
  const name = field.getName();
  if (field instanceof lib.PDFTextField) return { name, kind: 'text', value: field.getText() || '' };
  if (field instanceof lib.PDFCheckBox) return { name, kind: 'checkbox', value: field.isChecked() ? 'Sì' : '' };
  if (field instanceof lib.PDFDropdown) {
    const sel = field.getSelected();
    return { name, kind: 'choice', options: field.getOptions().filter(Boolean), value: (sel && sel[0]) || '' };
  }
  if (field instanceof lib.PDFRadioGroup) {
    return { name, kind: 'choice', options: field.getOptions().filter(Boolean), value: field.getSelected() || '' };
  }
  if (field instanceof lib.PDFOptionList) {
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
  const out = { doc, fields: [], targets: [], totaleCampi: 0 };
  const form = doc.getForm();
  try {
    out.totaleCampi = form.getFields().length;
  } catch (_) {
    out.totaleCampi = 0;
  }
  for (const f of form.getFields()) {
    const info = fieldInfo(f, lib);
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

/* Nomi dei campi AcroForm presenti nel PDF (diagnostica d'errore). */
async function nomiCampiPdf(bytes) {
  try {
    await loadPdfLib();
    const doc = await window.PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    return doc.getForm().getFields().map((f) => f.getName()).slice(0, 8);
  } catch (_) {
    return [];
  }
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
  finalBytes: null,
  pratica: null,       // pratica V6 legata a questa versione (dal server, fail-open)
  mieRichieste: [],    // richieste di modifica gia' inviate dal firmatario
  campioniAzienda: null, // { azienda, campioni:{firma,iniziali,timbro} } in base64: allegati dal mittente a QUESTO invito
  datiAzienda: null,     // dati azienda (ragione sociale, P.IVA...) solo quando l'azienda firma il SUO documento
  daCampione: false    // il segno del passo corrente viene dai campioni: non si salva nel negozio locale
};

/* Campioni firma dell'azienda mittente (opt-in firmato nel token, invito per
 * invito): il server li serve solo se il mittente ha allegato i campioni a
 * questo invito. Fail-open: senza campioni si firma come sempre. */
async function caricaCampioniAzienda(token) {
  try {
    const r = await fetch(apiBase() + '/app/invite/campioni?token=' + encodeURIComponent(token));
    if (!r.ok) return;
    const data = await r.json();
    if (data && data.ok && data.campioni && Object.keys(data.campioni).length) {
      state.campioniAzienda = { azienda: data.azienda || '', campioni: data.campioni };
    }
    if (data && data.ok && data.datiAzienda && typeof data.datiAzienda === 'object') {
      state.datiAzienda = data.datiAzienda;
    }
  } catch (_) { /* offline o senza campioni: si firma come sempre */ }
}

/* Token d'identita' aziendale: prima quello ottenuto con il codice email in
 * questa app, poi la sessione della dashboard/PWA (stesso browser, stesso
 * dominio): se l'azienda ha gia' fatto l'accesso, nessun codice richiesto. */
function identitaSalvata() {
  try {
    return localStorage.getItem('v6-sign-identita') || localStorage.getItem('v6-sign-access-token') || '';
  } catch (_) { return ''; }
}

let identitaPendente = null; // { token, azienda } mostrato nel banner di verifica

async function caricaCampioniPropri(token) {
  const auth = identitaSalvata();
  if (auth) {
    try {
      const r = await fetch(apiBase() + '/app/invite/campioni-propri?token=' + encodeURIComponent(token), {
        headers: { Authorization: 'Bearer ' + auth }
      });
      if (r.ok) {
        const data = await r.json().catch(() => ({}));
        if (data && data.ok) {
          if (data.campioni && Object.keys(data.campioni).length) {
            state.campioniAzienda = { azienda: data.azienda || '', campioni: data.campioni };
          }
          state.datiAzienda = data.datiAzienda || null;
          identitaPendente = null;
          return;
        }
      }
    } catch (_) { /* rete giu': banner solo se servira' */ }
  }
  identitaPendente = { token, azienda: (state.info && state.info.email) || '' };
}

/* Banner di verifica dentro la schermata di firma: "Firma come <azienda>":
 * codice email (come l'accesso), una volta per dispositivo; poi i campioni e
 * i dati aziendali si caricano da soli. */
function aggiornaBannerAzienda() {
  const box = $('banner-azienda');
  if (!box) return;
  box.innerHTML = '';
  if (!identitaPendente) return;
  const nota = document.createElement('p');
  nota.className = 'muted';
  nota.textContent = '🏢 Firma come ' + identitaPendente.azienda + ': verifica l\u2019identit\u00e0 con il codice email per usare la firma e il timbro salvati della tua azienda.';
  box.appendChild(nota);
  const riga = document.createElement('div');
  riga.className = 'row';
  const btn = document.createElement('button');
  btn.className = 'btn ghost small';
  btn.textContent = '🔐 Verifica identità';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const richiesta = await post('/app/invite/identita', { token: identitaPendente.token });
    btn.disabled = false;
    if (!richiesta.ok) {
      status('form-status', richiesta.data && richiesta.data.error ? '❌ ' + richiesta.data.error : '❌ Verifica non disponibile: riprova.', 'err');
      return;
    }
    riga.innerHTML = '';
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.placeholder = 'Codice a 6 cifre (arrivato via email)';
    riga.appendChild(input);
    const conferma = document.createElement('button');
    conferma.className = 'btn small';
    conferma.textContent = 'Conferma';
    conferma.addEventListener('click', async () => {
      conferma.disabled = true;
      const verifica = await post('/app/invite/identita/verifica', { token: identitaPendente.token, code: (input.value || '').trim() });
      conferma.disabled = false;
      if (!verifica.ok || !verifica.data || !verifica.data.token) {
        status('form-status', verifica.data && verifica.data.error ? '❌ ' + verifica.data.error : '❌ Codice non valido.', 'err');
        return;
      }
      try { localStorage.setItem('v6-sign-identita', verifica.data.token); } catch (_) {}
      const token = identitaPendente.token;
      identitaPendente = null;
      await caricaCampioniPropri(token);
      status('form-status', '✅ Identità verificata: puoi usare la firma e il timbro della tua azienda.', 'ok');
      void renderQuestion();
    });
    riga.appendChild(conferma);
  });
  riga.appendChild(btn);
  box.appendChild(riga);
}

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

/* Precompilamento dai dati azienda (arrivano solo quando il firmatario è
 * l'azienda stessa): l'etichetta del campo viene normalizzata (senza accenti,
 * spazi e punteggiatura) e confrontata per somiglianza con la lista dei dati.
 * Fail-open: nessuna corrispondenza -> campo vuoto come sempre. */
const CAMPI_DATI_AZIENDA = [
  ['cf_titolare', /^(cf|codicefiscale).*(titolare|rappresentante|legale)|^(cftitolare|cfrappresentante)/],
  ['ragione_sociale', /^(ragionesociale|denominazione|nomeazienda|societa|azienda)/],
  ['forma_giuridica', /^(formagiuridica|forma)/],
  ['titolare', /^(titolare|rappresentantelegale|legalerappresentante|legale)/],
  ['indirizzo', /^(indirizzo|sede|sedelegale|via)/],
  ['cap', /^(cap|capbg)/],
  ['citta', /^(citta|comune|localita)/],
  ['provincia', /^(provincia|prov)/],
  ['piva', /^(piva|partitaiva|pi)/],
  ['cf', /^(cf|codicefiscale)/],
  ['rea', /^(rea|nrea)/],
  ['sdi', /^(sdi|codicedestinatario|destinatario)/],
  ['pec', /^(pec|postaelettronica)/],
  ['email', /^(email|mail)/],
  ['telefono', /^(telefono|tel|cellulare|numero)/]
];
function normalizzaEtichetta(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
}
function valoreDatiAzienda(etichetta) {
  const dati = state.datiAzienda;
  if (!dati) return '';
  const n = normalizzaEtichetta(etichetta);
  if (!n) return '';
  for (const [chiave, rx] of CAMPI_DATI_AZIENDA) {
    if (rx.test(n) && typeof dati[chiave] === 'string' && dati[chiave]) return dati[chiave];
  }
  return '';
}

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
    state.ots = cached.ots || null;
    $('done-to').textContent = state.info.email + (state.info.notifyTo && state.info.notifyTo !== state.info.email
      ? ' (in copia: ' + state.info.notifyTo + ')' : '');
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
  if (state.info.campioni) void caricaCampioniAzienda(token);
  /* Firma elettronica semplice: la scelta compare solo se l'azienda del
   * firmatario l'ha attivata nelle impostazioni (il server verifica di nuovo
   * al salvataggio del firmato: il client non decide). */
  if (state.info.firmaSemplice) {
    const fesBox = $('fes-box');
    if (fesBox) fesBox.classList.remove('hidden');
  }
  /* Destinatario azienda registrata: i SUOI campioni e i SUOI dati non
   * viaggiano col link (chi inoltra il link non deve poter firmare con
   * l'azienda): arrivano da /campioni-propri dopo la verifica d'identita'
   * (codice email, oppure la sessione gia' attiva della stessa azienda). */
  if (state.info.registrata) void caricaCampioniPropri(token);
  /* Invito con obbligo di verifica d'identità (SPID/CIE): il requisito viaggia
   * firmato nel token e lo applica il server (evento rifiutato senza
   * attestazione). Se il connettore è attivo si prosegue con l'autenticazione;
   * l'attestazione concessa dal server rende la verifica successiva superata. */
  if (state.info.requireIdentity && !state.info.identityVerified) {
    if (state.info.identityActive) {
      show('view-identity');
    } else {
      showGate('Questo documento richiede la verifica dell\'identità tramite SPID/CIE prima della firma, ma il connettore di verifica non è ancora attivo: chiedi a V6 Impresa un nuovo invito senza questo requisito.');
    }
    return;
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
  applicaGateStato();
  void caricaFirmatari();
  void caricaNegoziazione();
  if (offline || state._fromCache) {
    status('open-status', offline
      ? '↻ Server non raggiungibile: pratica ripresa dalla memoria del dispositivo (offline). Per l’invio finale servirà la rete.'
      : '↻ Documento ripreso dalla memoria del dispositivo (il server l’aveva perso per un riavvio).', 'info');
  }
}

/* Gate firma autorevole (Fase B): se il server riporta la pratica in
 * negoziazione (o già firmata da tutti), 'Inizia' si disabilita: si può
 * leggere il documento e chiedere modifiche, ma la firma si sblocca solo
 * quando V6 approva la versione (POST /app/pratica/stato). Mentre il gate
 * è chiuso un leggero polling (ogni 30s) ri-verifica lo stato: appena V6
 * approva, la firma si sblocca da sola senza dover ricaricare la pagina. */
const GATE_POLL_MS = 30000;
let gatePollTimer = null;

function fermaGatePoll() {
  if (gatePollTimer) {
    clearInterval(gatePollTimer);
    gatePollTimer = null;
  }
}

async function riapriGateSeApprovata() {
  if (!state.token) return;
  try {
    const r = await verifyInvite(state.token);
    if (r.ok && r.data && r.data.ok && r.data.stato !== state.info.stato) {
      state.info.stato = r.data.stato;
      applicaGateStato();
      if (state.info.stato !== 'in_negoziazione' && state.info.stato !== 'firmato') {
        status('open-status', '✅ Approvato: il documento è pronto, puoi firmare.', 'ok');
      }
    }
  } catch (_) { /* offline: si riprova al prossimo giro */ }
}

function applicaGateStato() {
  const btn = $('btn-start');
  if (!btn || !state.info) return;
  fermaGatePoll();
  if (state.info.stato === 'in_negoziazione') {
    btn.disabled = true;
    btn.textContent = '⏸️ Firma in attesa di approvazione';
    status('open-status', '⏸️ Il documento è in negoziazione: V6 Impresa deve approvare la versione prima della firma. Puoi leggerlo e chiedere una modifica qui sotto. Appena è approvato, la firma si sblocca da sola.', 'info');
    gatePollTimer = setInterval(() => { void riapriGateSeApprovata(); }, GATE_POLL_MS);
  } else if (state.info.stato === 'firmato') {
    btn.disabled = true;
    btn.textContent = '✅ Documento già firmato';
    status('open-status', '✅ Questo documento risulta già firmato da tutti: non serve la tua firma.', 'info');
  } else {
    btn.disabled = false;
    btn.textContent = '▶️ Inizia';
  }
}

async function startSigning() {
  const box = 'open-status';
  hideStatus(box);
  try {
    status(box, 'Preparo i campi dell\'invito…', 'info');
    const allowed = await extractAllowed(state.bytes, state.info.fields);
    if (!allowed.fields.length && !allowed.targets.length && allowed.totaleCampi) {
      const trovati = await nomiCampiPdf(state.bytes);
      status(box, '❌ I campi previsti dall\'invito non esistono nel PDF (attesi: ' + state.info.fields.join(', ') + '; nel PDF: ' + (trovati.length ? trovati.join(', ') : 'nessuno') + '). Chiedi a V6 Impresa di ricreare l\'invito dal PDF corretto.', 'err');
      return;
    }
    /* Aree firma posizionate dal mittente nel wizard (PDF senza widget firma):
     * l'invito porta l'array firme [{p,x,y,w,h}] in punti PDF e ogni area
     * diventa un passo di firma, anche due per la stessa persona. Il fallback
     * sintetico in calce resta solo per gli inviti vecchi senza firme. */
    if (!allowed.targets.length && Array.isArray(state.info.firme) && state.info.firme.length) {
      const pagineInvito = allowed.doc.getPages();
      state.info.firme.forEach((f, i) => {
        if (!f || !Number.isInteger(f.p) || f.p < 0) return;
        allowed.targets.push({
          pageIndex: Math.min(f.p, pagineInvito.length - 1),
          rect: {
            x: Number(f.x) || 0,
            y: Number(f.y) || 0,
            width: Number(f.w) > 0 ? Number(f.w) : 180,
            height: Number(f.h) > 0 ? Number(f.h) : 54
          },
          name: 'firma ' + (i + 1)
        });
      });
    }
    if (!allowed.fields.length && !allowed.targets.length) {
      status(box, 'ℹ️ Il PDF non ha campi compilabili: procediamo con la sola firma in calce all\'ultima pagina.', 'info');
    }
    /* L'invito dichiara la firma ma il PDF non ha widget /Sig (caso tipico:
     * moduli con soli campi testo): la firma viene comunque apposta in una
     * riga predefinita in calce all'ultima pagina, altrimenti il firmatario
     * compilerebbe i campi senza mai tracciare la firma. */
    if (!allowed.targets.length) {
      const pagine = allowed.doc.getPages();
      const ultima = pagine[pagine.length - 1];
      const size = ultima.getSize();
      const dichiaraFirma = (state.info.fields || []).some((f) => String(f).trim().toLowerCase() === 'firma');
      allowed.targets.push({
        pageIndex: pagine.length - 1,
        rect: { x: size.width * 0.55, y: size.height * 0.10, width: size.width * 0.4, height: Math.max(46, size.height * 0.07) },
        name: dichiaraFirma ? 'firma' : 'Firma'
      });
      if (allowed.fields.length) {
        status(box, 'ℹ️ Il PDF non ha aree firma tracciate: la firma verrà apposta in calce all\'ultima pagina.', 'info');
      }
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
    await renderQuestion();
    if (resumed) {
      status('form-status', '↻ Pratica ripresa: ' + resumed + ' di ' + state.questions.length + ' passi già completati.', 'info');
    }
  } catch (err) {
    status(box, 'Errore leggendo il PDF: ' + err.message, 'err');
  }
}

async function renderQuestion() {
  hideStatus('form-status');
  aggiornaBannerAzienda();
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
    const suggerito = valoreDatiAzienda(q.label);
    if (suggerito) {
      input.value = suggerito;
      const nota = document.createElement('p');
      nota.className = 'muted';
      nota.textContent = '🏢 Precompilato con i dati dell\u2019azienda: puoi modificarlo.';
      holder.appendChild(nota);
    }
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
    /* La libreria della firma si scarica qui, prima di costruire il pad:
     * senza questo caricamento 'new SignaturePad' esplode e l'utente resta
     * davanti a un riquadro muto che non accetta il dito. */
    try {
      await loadSignPad();
    } catch (err) {
      status('form-status', '❌ Impossibile caricare la libreria firma: controlla la connessione e riprova.', 'err');
      return;
    }
    renderSignaturePad(holder, q);
  }
}

function renderSignaturePad(holder, q) {
  /* Anteprima della pagina con il riquadro firma trascinabile: il firmatario
   * vede DOVE comparira' la firma e puo' spostarla prima di tracciare, invece
   * di subire una posizione calcolata alla cieca. Fail-open: senza pdfjs si
   * firma come sempre nella posizione predefinita. */
  void anteprimaFirma(holder, q);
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
      state.daCampione = true;
      advance();
    });
    row.appendChild(useSaved);
  }
  aggiungiCampioniAzienda(row);
  const salvaDispositivo = document.createElement('button');
  salvaDispositivo.className = 'btn ghost small';
  salvaDispositivo.textContent = '💾 Salva la firma sul dispositivo';
  salvaDispositivo.addEventListener('click', () => {
    const tela = $('sig-canvas');
    const ritaglio = tela ? trimSignature(tela) : null;
    if (!ritaglio) {
      status('form-status', 'Disegna prima la firma nel riquadro: poi la salvo sul dispositivo.', 'err');
      return;
    }
    try {
      localStorage.setItem(SIG_STORE, bytesToB64(ritaglio));
      status('form-status', '✅ Firma salvata sul dispositivo: alla prossima firma trovi il bottone «Usa la firma salvata».', 'ok');
    } catch (_) {
      status('form-status', 'Impossibile salvare sul dispositivo (modalità privata?).', 'err');
    }
  });
  row.appendChild(salvaDispositivo);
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

/* ---------- campioni firma dell'azienda (firma con un clic) ---------- */

function immagineDaB64(b64) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = 'data:image/png;base64,' + b64;
  });
}

/* Composizione dei segni: il timbro sta dietro, la firma o le iniziali sopra,
 * leggermente sovrapposte in basso a destra (come si timbra e si firma a mano). */
async function componiSegni(base, sopra) {
  const imgBase = await immagineDaB64(base);
  const imgSopra = await immagineDaB64(sopra);
  if (!imgBase && !imgSopra) return null;
  if (!imgBase) return base64ToBytes(sopra);
  if (!imgSopra) return base64ToBytes(base);
  const w = Math.max(imgBase.width, imgSopra.width);
  const h = Math.max(imgBase.height, imgSopra.height);
  const tela = document.createElement('canvas');
  tela.width = w;
  tela.height = h;
  const ctx = tela.getContext('2d');
  ctx.drawImage(imgBase, 0, 0, imgBase.width, imgBase.height);
  const wSopra = Math.round(w * 0.68);
  const hSopra = Math.round(imgSopra.height * (wSopra / imgSopra.width));
  ctx.drawImage(imgSopra, w - wSopra, Math.max(0, h - hSopra - Math.round(h * 0.05)), wSopra, hSopra);
  return base64ToBytes(tela.toDataURL('image/png').split(',')[1]);
}

/* Scelta con un clic tra i campioni allegati dal mittente all'invito: firma,
 * iniziali, timbro, o timbro con sopra firma/iniziali. */
function aggiungiCampioniAzienda(row) {
  const c = state.campioniAzienda && state.campioniAzienda.campioni;
  if (!c) return;
  const chi = state.campioniAzienda.azienda || 'azienda';
  const opzioni = [];
  if (c.timbro && c.firma) opzioni.push({ label: '🔖+✍️ Timbro e firma di ' + chi, parti: [c.timbro, c.firma] });
  if (c.timbro && c.iniziali) opzioni.push({ label: '🔖+🔤 Timbro e iniziali', parti: [c.timbro, c.iniziali] });
  if (c.firma) opzioni.push({ label: '✍️ Firma di ' + chi, parti: [c.firma] });
  if (c.iniziali) opzioni.push({ label: '🔤 Iniziali', parti: [c.iniziali] });
  if (c.timbro) opzioni.push({ label: '🔖 Timbro di ' + chi, parti: [c.timbro] });
  for (const op of opzioni) {
    const btn = document.createElement('button');
    btn.className = 'btn ghost small';
    btn.textContent = op.label;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const bytes = op.parti.length > 1 ? await componiSegni(op.parti[0], op.parti[1]) : base64ToBytes(op.parti[0]);
        if (bytes) {
          state._savedPng = bytes;
          state.daCampione = true;
          advance();
          return;
        }
      } catch (_) { /* si prosegue col pad */ }
      btn.disabled = false;
    });
    row.appendChild(btn);
  }
}

/* Anteprima della pagina di destinazione con riquadro firma trascinabile:
 * aggiorna q.target.rect in punti PDF (origine y in basso, come pdf-lib).
 * La larghezza del riquadro resta quella calcolata: si sposta solo la posizione. */
async function anteprimaFirma(holder, q) {
  if (!q || !q.target || !state.bytes) return;
  try {
    await loadPdfJs();
    const lib = window.pdfjsLib;
    const pdf = await lib.getDocument({ data: state.bytes.slice() }).promise;
    const numPagina = Math.min(q.target.pageIndex + 1, pdf.numPages);
    const page = await pdf.getPage(numPagina);
    const base = page.getViewport({ scale: 1 });
    const larghezza = Math.min(320, Math.max(240, (holder.clientWidth || 320) - 4));
    const scala = larghezza / base.width;
    const viewport = page.getViewport({ scale: scala });
    const tela = document.createElement('canvas');
    tela.className = 'firma-anteprima-canvas';
    tela.width = Math.floor(viewport.width);
    tela.height = Math.floor(viewport.height);
    await page.render({ canvasContext: tela.getContext('2d'), viewport }).promise;
    const cont = document.createElement('div');
    cont.className = 'firma-posizione';
    cont.appendChild(tela);
    const box = document.createElement('div');
    box.className = 'firma-box';
    const r = q.target.rect;
    box.style.width = Math.max(r.width * scala, 40) + 'px';
    box.style.height = Math.max(r.height * scala, 20) + 'px';
    box.style.left = Math.max(0, r.x * scala) + 'px';
    box.style.top = Math.max(0, (base.height - (r.y + r.height)) * scala) + 'px';
    cont.appendChild(box);
    const nota = document.createElement('p');
    nota.className = 'note';
    nota.textContent = '📍 Il riquadro indica dove comparirà la firma: trascinalo nella posizione giusta prima di firmare.';
    holder.insertBefore(nota, holder.firstChild);
    holder.insertBefore(cont, holder.firstChild);
    let trascina = null;
    box.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { box.setPointerCapture(e.pointerId); } catch (_) {}
      const b = box.getBoundingClientRect();
      trascina = { dx: e.clientX - b.left, dy: e.clientY - b.top };
    });
    box.addEventListener('pointermove', (e) => {
      if (!trascina) return;
      const c = cont.getBoundingClientRect();
      const left = Math.max(0, Math.min(e.clientX - c.left - trascina.dx, c.width - box.offsetWidth));
      const top = Math.max(0, Math.min(e.clientY - c.top - trascina.dy, c.height - box.offsetHeight));
      box.style.left = left + 'px';
      box.style.top = top + 'px';
    });
    const fine = () => {
      if (!trascina) return;
      trascina = null;
      q.target.rect = {
        x: box.offsetLeft / scala,
        y: base.height - (box.offsetTop + box.offsetHeight) / scala,
        width: q.target.rect.width,
        height: q.target.rect.height
      };
    };
    box.addEventListener('pointerup', fine);
    box.addEventListener('pointercancel', fine);
  } catch (_) { /* senza anteprima si firma nella posizione predefinita */ }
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
    /* Il negozio locale tiene la firma DEL FIRMATARIO: i campioni dell'azienda
     * non finiscono mai sul dispositivo di chi firma. */
    if (!state.daCampione) {
      try { localStorage.setItem(SIG_STORE, bytesToB64(value)); } catch (_) {}
    }
    state.daCampione = false;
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
    await renderQuestion();
  } else {
    await finish();
  }
}

/* ---------- applicazione dei valori e invio ---------- */

/* ---------- certificato di firma ---------- */

/* Certificato delle evidenze di firma (v2), fedele all'esempio enterprise:
 * 1. Documento (nome, codice, pagine, hash SHA-256 del firmato),
 * 2. Firmatari e hash degli eventi di firma (catena di hash),
 * 3. Ancoraggio temporale OpenTimestamps (eseguito dall'app via /api/sign/ots),
 * 4. Impronta radice del certificato,
 * 5. Verifica (QR con numero certificato + hash radice).
 * La catena parte da genesis = SHA-256(cid + hash documento); ogni evento e'
 * SHA-256 della registrazione canonica concatenata con l'hash precedente.
 * L'hash radice e' SHA-256 di: hash documento + ultimo hash + emissione + cid.
 * Fallimenti (loghi, QR, rete) non bloccano mai la firma: la pagina esce
 * comunque con cio' che e' calcolabile in locale. */

const QRCODE_URL = 'https://unpkg.com/qrcode-generator@1.4.4/qrcode.js';

function certCanonical(ev) {
  const keys = Object.keys(ev).sort();
  return keys.map((k) => '"' + k + '":' + JSON.stringify(ev[k] === undefined ? '' : ev[k])).join(',');
}

function certWrapHex(hex, cols) {
  const rows = [];
  for (let i = 0; i < hex.length; i += cols) rows.push(hex.slice(i, i + cols));
  return rows;
}

async function loadQrGenerator() {
  if (window.qrcode) return true;
  try {
    await loadScript(QRCODE_URL, 'generatore QR non raggiungibile');
    return !!window.qrcode;
  } catch (_) { return false; }
}

/* Ancoraggio temporale OpenTimestamps: dentro V6 Sign, fuori da Odoo.
 * L'app stessa ancora l'hash del firmato via /api/sign/ots (proxy same-origin
 * verso i calendar OTS); la prova .ots resta nel certificato, nella cache e
 * come allegato email. Best-effort: senza ancoraggio la firma procede uguale. */
async function anchorOts(shaHex) {
  try {
    const res = await fetch('/api/sign/ots/anchor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha256: shaHex })
    });
    if (!res.ok) return null;
    const data = await res.json();
    return (data && data.ok) ? data : null;
  } catch (_) { return null; }
}

/* ---------- visualizzatore del documento (leggere prima di firmare) ----------
 * Il firmatario deve poter leggere il documento PRIMA di decidere se firmarlo
 * o chiedere una modifica: la pagina si apre dentro V6 Sign (pdf.js), senza
 * download e senza uscire dall'app. Best-effort: se il visualizzatore non
 * parte, la firma resta disponibile come sempre. */

let _viewerAperto = false;

async function toggleVisualizzatore() {
  const panel = $('doc-view');
  const btn = $('btn-doc-view');
  if (!panel || !btn) return;
  if (_viewerAperto) {
    panel.classList.add('hidden');
    btn.textContent = '\ud83d\udc41\ufe0f Leggi il documento';
    _viewerAperto = false;
    return;
  }
  _viewerAperto = true;
  btn.textContent = '\ud83d\udc41\ufe0f Nascondi il documento';
  if (panel.dataset.ready === '1') { panel.classList.remove('hidden'); return; }
  panel.classList.remove('hidden');
  status('doc-view-status', 'Apro il documento\u2026', 'info');
  try {
    await loadPdfJs();
    const lib = window.pdfjsLib;
    const pdf = await lib.getDocument({ data: state.bytes.slice() }).promise;
    const holder = $('doc-view-pages');
    holder.innerHTML = '';
    const max = Math.min(pdf.numPages, 30);
    for (let i = 1; i <= max; i++) {
      const page = await pdf.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(Math.max((holder.clientWidth - 4) / base.width, 0.4), 2);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.className = 'doc-page';
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      holder.appendChild(canvas);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    }
    panel.dataset.ready = '1';
    if (max < pdf.numPages) {
      status('doc-view-status', 'Visualizzate le prime ' + max + ' di ' + pdf.numPages + ' pagine.', 'info');
    } else {
      hideStatus('doc-view-status');
    }
  } catch (err) {
    status('doc-view-status', '\u274c Visualizzatore non disponibile (' + err.message + '): puoi comunque firmare.', 'err');
  }
}

/* Firma condivisa (multi-firmatario): il server raggruppa gli eventi per
 * documento, quindi l'invitato vede chi ha gia' firmato prima di lui e con
 * quale ordine; la stessa lista entra nella catena del certificato. Fail-open:
 * senza server il pannello resta nascosto e si firma come sempre. */
async function caricaFirmatari() {
  const box = $('cosign-box');
  if (!box || !state.info) return;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(apiBase() + '/app/invite/events?token=' + encodeURIComponent(state.token), { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return;
    const data = await res.json();
    const events = (data && data.ok && Array.isArray(data.events)) ? data.events : [];
    /* Posizione nel routing ordinato (Fase B): 'Sei il firmatario 2 di 3'. */
    const pos = $('cosign-pos');
    if (pos && (Number(state.info.seq) > 1 || Number(state.info.signers) > 1)) {
      pos.textContent = 'Sei il firmatario ' + (Number(state.info.seq) || 1) + ' di ' + (Number(state.info.signers) || 1) +
        (events.length ? ' · ' + events.length + ' firma/e già apposta/e' : ' · nessuna firma ancora apposta');
    }
    if (!events.length) return;
    const list = $('cosign-list');
    list.innerHTML = '';
    for (const ev of events) {
      const div = document.createElement('div');
      div.className = 'cosign-riga';
      const b = document.createElement('b');
      b.textContent = '\u270d\ufe0f ' + (ev.email || 'firmatario') + ' \u00b7 ';
      div.appendChild(b);
      div.appendChild(document.createTextNode(fmtDate(ev.signed_at)));
      list.appendChild(div);
    }
    box.classList.remove('hidden');
  } catch (_) { /* fail-open */ }
}

/* ---------- richiesta di modifica (contrattazione, minimal) ----------
 * Il firmatario, col token del suo invito, chiede una modifica sulla versione
 * che deve firmare: la richiesta finisce nella pratica V6 (server) e da lì
 * nella schermata di negoziazione di V6 Impresa. Solo testo, senza pin: la
 * posizione sul documento resta privilegio di V6. Fail-open: senza server la
 * sezione non compare e si firma come sempre. */

async function caricaNegoziazione() {
  const box = $('neg-box');
  if (!box || !state.info || !state.info.doc || !state.info.doc.sha256) return;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(apiBase() + '/app/pratica/comments?sha256=' + state.info.doc.sha256 + '&token=' + encodeURIComponent(state.token), { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) { box.classList.add('hidden'); return; }
    const data = await res.json();
    if (!data || !data.ok || !data.bound) { box.classList.add('hidden'); return; }
    state.mieRichieste = (data.comments || []).filter((c) => c.autore === 'controparte');
    box.classList.remove('hidden');
    renderMieRichieste();
  } catch (_) {
    box.classList.add('hidden');
  }
}

function renderMieRichieste() {
  const wrap = $('neg-mie');
  if (!wrap) return;
  wrap.innerHTML = '';
  for (const c of state.mieRichieste.slice(-5)) {
    const div = document.createElement('div');
    div.className = 'neg-mia';
    const tipo = document.createElement('b');
    tipo.textContent = (c.richiesta || 'annotazione') + ' · v' + (c.versione || 1) + ' · ';
    div.appendChild(tipo);
    div.appendChild(document.createTextNode(c.testo || ''));
    wrap.appendChild(div);
  }
}

async function inviaRichiestaModifica() {
  const box = 'neg-status';
  const testo = $('neg-testo').value.trim();
  if (!testo) {
    status(box, 'Scrivi la modifica che stai chiedendo.', 'err');
    return;
  }
  const btn = $('btn-neg-send');
  btn.disabled = true;
  try {
    let r = await post('/app/pratica/comment', { token: state.token, testo, richiesta: $('neg-tipo').value });
    if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
      const awake = await wakeServer();
      if (awake) r = await post('/app/pratica/comment', { token: state.token, testo, richiesta: $('neg-tipo').value });
    }
    if (r.ok && r.data && r.data.comment) {
      state.mieRichieste.push(r.data.comment);
      $('neg-testo').value = '';
      renderMieRichieste();
      /* La richiesta riporta la pratica in negoziazione ANCHE sul server: il
       * gate firma si chiude subito, senza aspettare la prossima verify. */
      state.info.stato = 'in_negoziazione';
      applicaGateStato();
      status(box, '✅ Richiesta inviata a V6 Impresa: riceverai il documento aggiornato o una risposta nella pratica.', 'ok');
    } else {
      status(box, 'Richiesta non inviata (' + (r.status || 'rete') + '): riprova tra poco o avvisa V6 Impresa.', 'err');
    }
  } finally {
    btn.disabled = false;
  }
}

/* Pratica V6 legata alla versione firmata: entra nel certificato (sezione 1).
 * Fail-open: senza binding la riga non compare. */
async function fetchPratica(docSha) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(apiBase() + '/app/pratica/resolve?sha256=' + docSha + '&token=' + encodeURIComponent(state.token), { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return null;
    const data = await res.json();
    return (data && data.ok && data.pratica) ? data.pratica : null;
  } catch (_) {
    return null;
  }
}

/* Evento di firma sul server V6: registra firmatario (email dall'invito),
 * IP reale (dalla connessione), metodo e data, raggruppati per documento.
 * La risposta porta la lista completa degli eventi del documento (tutti i
 * firmatari in ordine), che entra nella catena del certificato. Fail-open:
 * senza server il certificato esce con il solo evento locale. */
async function reportSignatureEvent(signedSha) {
  const event = {
    signed_sha256: signedSha,
    signed_at: new Date().toISOString(),
    method: 'Firma elettronica avanzata - invito monouso con verifica hash (V6 Sign)'
  };
  try {
    let r = await post('/app/invite/event', { token: state.token, event });
    if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
      const awake = await wakeServer();
      if (awake) r = await post('/app/invite/event', { token: state.token, event });
    }
    if (r.ok && r.data && Array.isArray(r.data.events) && r.data.events.length) return r.data.events;
  } catch (_) {}
  return null;
}

function drawQrOnPage(page, qr, x, yTop, size, color) {
  const count = qr.getModuleCount();
  const cell = size / count;
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (!qr.isDark(r, c)) continue;
      page.drawRectangle({ x: x + c * cell, y: yTop - (r + 1) * cell, width: cell, height: cell, color });
    }
  }
}

async function appendCertificatePdf(signedBytes) {
  const lib = window.PDFLib;
  const doc = await lib.PDFDocument.load(signedBytes, { ignoreEncryption: true });
  const signedSha = await sha256Hex(signedBytes);

  /* dati del certificato: cid, emissione, documento, catena eventi, radice */
  const rnd = [...crypto.getRandomValues(new Uint8Array(4))]
    .map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const cid = 'V6S-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + rnd;
  const issued = new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z';
  const genesis = await sha256Hex(cid + signedSha);
  const info = state.info || {};
  const signerEmail = info.email || '';
  const signedAt = new Date().toISOString();
  const method = 'Firma elettronica avanzata - invito monouso con verifica hash (V6 Sign)';
  /* Eventi del documento: se il server V6 risponde, la catena porta TUTTI i
   * firmatari con IP e ordine; altrimenti solo l'evento locale (fall-open). */
  const serverEvs = Array.isArray(state.serverEvents) && state.serverEvents.length
    ? state.serverEvents : null;
  const events = (serverEvs || [{}]).map((se, i) => ({
    document_sha256: (se && se.signed_sha256) || signedSha,
    email: (se && se.email) || signerEmail,
    ip: (se && se.ip) || '',
    kind: 'Firma del documento',
    method: (se && se.method) || method,
    n: (se && Number.isFinite(se.n)) ? se.n : i + 1,
    name: (se && (se.name || se.email)) || signerEmail || 'Invitato V6 Sign',
    signed_at: (se && se.signed_at) || signedAt,
    auth: (se && se.auth) || undefined
  }));
  const prev = genesis;
  const eventHashes = [];
  let evHash = genesis;
  for (const ev of events) {
    evHash = await sha256Hex(certCanonical(ev) + evHash);
    eventHashes.push(evHash);
  }
  const root = await sha256Hex(signedSha + evHash + issued + cid);
  const pagesCount = doc.getPages().length;
  const demo = !!info.demo;
  const ots = state.ots || info.ots || null;

  /* pagina A4 e stili */
  const W = 595.28, H = 841.89, M = 48;
  const NAVY = lib.rgb(0.051, 0.137, 0.278);
  const GOLD = lib.rgb(0.788, 0.541, 0.235);
  const INK = lib.rgb(0.106, 0.122, 0.114);
  const MUTED = lib.rgb(0.42, 0.478, 0.451);
  const LINE = lib.rgb(0.788, 0.827, 0.804);
  const BOXBG = lib.rgb(0.957, 0.965, 0.961);
  const GOLD_BG = lib.rgb(0.996, 0.973, 0.929);
  const WHITE = lib.rgb(1, 1, 1);
  const helv = await doc.embedFont(lib.StandardFonts.Helvetica);
  const bold = await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const tw = (t, s, f) => (f || helv).widthOfTextAtSize(String(t), s);

  const mark = doc.addPage([W, H]);
  let page = mark, y = H - M;
  const pageList = [page];
  const newPage = () => { page = doc.addPage([W, H]); pageList.push(page); y = H - M; };

  /* intestazione: logo a sinistra, numero certificato a destra, filetto navy */
  try {
    const res = await fetch('/sign/icons/mark-192.png');
    if (res.ok) {
      const img = await doc.embedPng(new Uint8Array(await res.arrayBuffer()));
      page.drawImage(img, { x: M, y: y - 34, width: 34, height: 34 });
    }
  } catch (_) { /* senza logo l'intestazione resta pulita */ }
  page.drawText('CERTIFICATO N. ' + cid, { x: W - M - tw('CERTIFICATO N. ' + cid, 8, bold), y: y - 14, size: 8, font: bold, color: NAVY });
  page.drawText('Emesso il ' + issued + ' (UTC)', { x: W - M - tw('Emesso il ' + issued + ' (UTC)', 7.5), y: y - 26, size: 7.5, color: MUTED });
  y -= 42;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.2, color: NAVY });
  y -= 20;

  /* titolo */
  page.drawText('Certificato delle evidenze di firma', { x: M, y, size: 16, font: bold, color: NAVY });
  y -= 15;
  page.drawText('Registrazione di integrita\u00e0 del documento e delle firme apposte tramite V6 Sign', { x: M, y, size: 8.5, color: MUTED });
  y -= 17;

  /* intestazione di sezione */
  const section = (title) => {
    if (y < M + 90) newPage();
    y -= 4;
    page.drawText(title, { x: M, y, size: 8.5, font: bold, color: NAVY });
    y -= 6;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: LINE });
    y -= 12;
  };
  const kv = (label, value) => {
    if (y < M + 60) newPage();
    page.drawText(label, { x: M, y, size: 8, color: MUTED });
    page.drawText(String(value), { x: M + 110, y, size: 8, font: bold, color: INK });
    y -= 13;
  };

  /* 1. documento */
  section('1. DOCUMENTO');
  kv('Nome file', info.doc && info.doc.name ? info.doc.name : '-');
  kv('Codice documento', (info.doc && info.doc.code) || '-');
  if (state.pratica) {
    kv('Pratica V6', state.pratica.praticaId + ' \u00b7 documento ' + state.pratica.docId + ' \u00b7 versione ' + state.pratica.versioneN + (state.pratica.nome ? ' (' + state.pratica.nome + ')' : ''));
  }
  kv('Pagine', String(pagesCount));
  kv('Hash del documento (SHA-256)', '');
  y += 5;
  for (const rowTxt of certWrapHex(signedSha, 32)) {
    page.drawText(rowTxt, { x: M + 110, y, size: 7.5, color: INK });
    y -= 11;
  }
  y -= 6;

  /* 2. firmatari e hash degli eventi */
  section('2. FIRMATARI E HASH DEGLI EVENTI DI FIRMA');
  const colX = [M, M + 18, M + 168, M + 318];
  const colW = [18, 150, 150, W - M * 2 - 318];
  const tableRow = (cells, opts) => {
    if (y < M + 70) { newPage(); tableHead(); }
    let cx = M;
    for (let i = 0; i < cells.length; i++) {
      page.drawText(cells[i], { x: cx + 3, y, size: 7.6, font: (opts && opts.bold) ? bold : helv, color: (opts && opts.white) ? WHITE : INK });
      cx += colW[i];
    }
    y -= (opts && opts.tall) ? 12 : 15;
  };
  const tableHead = () => {
    if (y < M + 70) newPage();
    page.drawRectangle({ x: M, y: y - 4, width: W - M * 2, height: 16, color: NAVY });
    tableRow(['#', 'Firmatario', 'Evento e metodo', 'Data e ora (UTC)'], { bold: true, white: true });
    y += 4;
  };
  tableHead();
  const tall = (txt, x, size, color, font) => {
    const lines = [];
    let cur = '';
    for (const word of String(txt).split(' ')) {
      const cand = cur ? cur + ' ' + word : word;
      if (tw(cand, size, font) > colW[x] - 8) { lines.push(cur); cur = word; } else { cur = cand; }
    }
    lines.push(cur);
    for (const ln of lines) { page.drawText(ln, { x, y, size, font: font || helv, color }); y -= 9.5; }
  };
  let chainPrev = genesis;
  for (let ei = 0; ei < events.length; ei++) {
    const ev = events[ei];
    if (y < M + 70) newPage();
    const evHash = eventHashes[ei];
    y += 2;
    page.drawText(String(ev.n), { x: colX[0] + 3, y, size: 7.6, font: bold, color: GOLD });
    tall(ev.name || 'Invitato V6 Sign', colX[1], 7.6, INK, bold);
    tall(ev.kind, colX[2], 7.6, INK);
    page.drawText(String(ev.signed_at).replace('T', ' ').slice(0, 19) + ' UTC', { x: colX[3] + 3, y, size: 7.6, color: INK });
    y -= 10;
    page.drawText('metodo: ' + ev.method, { x: colX[2] + 3, y, size: 6.8, color: MUTED });
    if (ev.ip) page.drawText('IP: ' + ev.ip, { x: colX[1] + 3, y, size: 6.8, color: MUTED });
    if (ev.auth) {
      y -= 9.5;
      page.drawText('identità: ' + ev.auth.schema + ' livello ' + ev.auth.level + ' (' + ev.auth.idp + '), autenticato il ' + String(ev.auth.auth_at).slice(0, 19) + ' UTC', { x: colX[2] + 3, y, size: 6.8, color: MUTED });
    }
    y -= 14;
    page.drawText('Hash evento ' + ev.n + ' (SHA-256) \u00b7 precedente: ' + chainPrev.slice(0, 12) + '\u2026', { x: M + 21, y, size: 7, color: MUTED });
    y -= 11;
    for (const rowTxt of certWrapHex(evHash, 32)) {
      page.drawText(rowTxt, { x: M + 21, y, size: 7, color: INK });
      y -= 9.5;
    }
    y -= 8;
    chainPrev = evHash;
  }

  /* esito + nota di catena */
  const esitoLines = serverEvs ? [
    'Esito: ' + events.length + ' eventi di firma registrati per questo documento - catena completa',
    'con firmatari, IP e ordine di firma forniti dal server V6.'
  ] : [
    'Esito: 1 evento di firma registrato su questo invito monouso - COMPLETO per l\'invitato corrente.',
    'Il certificato completo della pratica, con tutti i firmatari e i relativi IP, e\' emesso dal',
    'server V6 al completamento di tutte le firme.'
  ];
  for (const ln of esitoLines) {
    page.drawText(ln, { x: M, y, size: 7.4, color: INK });
    y -= 9.5;
  }
  y -= 3;
  const chainLines = [
    'Ogni hash e\' lo SHA-256 della registrazione canonica dell\'evento (firmatario, metodo, data e hash',
    'del documento) concatenata con l\'hash dell\'evento precedente. La catena parte da: ' + genesis.slice(0, 32) + '\u2026',
    'Una modifica a qualunque evento cambia tutti gli hash successivi.'
  ];
  for (const ln of chainLines) {
    page.drawText(ln, { x: M, y, size: 7, color: MUTED });
    y -= 9;
  }
  y -= 6;

  /* 3. ancoraggio temporale */
  section('3. ANCORAGGIO TEMPORALE');
  if (ots) {
    kv('Tipo', ots.type || 'OpenTimestamps (Bitcoin)');
    kv('Riferimento', (ots.calendar || ots.reference || 'calendar OpenTimestamps') +
      (ots.submitted_at ? ' \u00b7 inviato il ' + String(ots.submitted_at).replace('T', ' ').slice(0, 19) + ' UTC' : ''));
    kv('Stato', ots.status || 'In attesa di conferma nel blocco');
  } else {
    const otsLines = [
      'Ancoraggio temporale non ancora emesso: il server V6 registra l\'ancoraggio (OpenTimestamps,',
      'Bitcoin) al completamento della pratica. Finche\' non e\' riportato un ancoraggio verificabile,',
      'la data ha valore indicativo e non di data certa.'
    ];
    for (const ln of otsLines) {
      page.drawText(ln, { x: M, y, size: 7.6, color: MUTED });
      y -= 11;
    }
  }
  y -= 6;

  /* 4. impronta del certificato */
  section('4. IMPRONTA DEL CERTIFICATO');
  const rootLabel = 'Hash radice del certificato (SHA-256 di: hash documento + ultimo hash firma + data di emissione + numero certificato)';
  const labelLines = [];
  {
    let cur = '';
    for (const word of rootLabel.split(' ')) {
      const cand = cur ? cur + ' ' + word : word;
      if (tw(cand, 7.4) > W - M * 2 - 20) { labelLines.push(cur); cur = word; } else { cur = cand; }
    }
    labelLines.push(cur);
  }
  const rootBoxH = 12 + labelLines.length * 9 + certWrapHex(root, 32).length * 9 + 8;
  page.drawRectangle({ x: M, y: y - rootBoxH, width: W - M * 2, height: rootBoxH, borderColor: NAVY, borderWidth: 1, color: BOXBG });
  let ry = y - 12;
  for (const ln of labelLines) {
    page.drawText(ln, { x: M + 10, y: ry, size: 7.4, color: MUTED });
    ry -= 9;
  }
  for (const rowTxt of certWrapHex(root, 32)) {
    page.drawText(rowTxt, { x: M + 10, y: ry, size: 7.6, font: bold, color: NAVY });
    ry -= 9;
  }
  y = y - rootBoxH - 10;

  /* 5. verifica */
  section('5. VERIFICA');
  const qrPayload = 'V6SIGN|' + cid + '|' + root;
  let qrDrawn = false;
  try {
    if (await loadQrGenerator()) {
      const qr = window.qrcode(0, 'L');
      qr.addData(qrPayload);
      qr.make();
      const qrSize = 74;
      drawQrOnPage(page, qr, M, y, qrSize, INK);
      qrDrawn = true;
    }
  } catch (_) { /* senza QR restano le istruzioni testuali */ }
  const verifySteps = [
    'Il codice QR contiene numero certificato e hash radice. Per verificare in autonomia:',
    '1. calcola lo SHA-256 del file PDF firmato e confrontalo con l\'hash del punto 1;',
    '2. verifica la prova .ots allegata con il client OpenTimestamps per la conferma nel blocco;',
    '3. confronta l\'hash radice con quello del QR.'
  ];
  const vx = qrDrawn ? M + 84 + 14 : M;
  let vy = y - 2;
  for (let i = 0; i < verifySteps.length; i++) {
    page.drawText(verifySteps[i], { x: vx, y: vy, size: 7.6, font: i === 0 ? bold : helv, color: i === 0 ? INK : MUTED });
    vy -= 10;
  }
  y = Math.min(y - 74 - 8, vy - 8);

  /* nota giuridica */
  const legalLines = [
    'Il presente certificato riporta le registrazioni del sistema V6 Sign. La qualificazione giuridica',
    'della firma dipende dal metodo indicato per ciascun firmatario; la data ha valore di data certa',
    'soltanto se e\' riportato un ancoraggio temporale qualificato o verificabile (es. marca temporale',
    'qualificata, OpenTimestamps).'
  ];
  if (y < M + legalLines.length * 10 + 26) newPage();
  page.drawRectangle({ x: M, y: y - legalLines.length * 10 - 8, width: W - M * 2, height: legalLines.length * 10 + 8, borderColor: GOLD, borderWidth: 1, color: GOLD_BG });
  let ly = y - 12;
  for (const ln of legalLines) {
    page.drawText(ln, { x: M + 8, y: ly, size: 7.2, color: INK });
    ly -= 10;
  }

  /* watermark dimostrativo sui dati demo */
  if (demo) {
    for (const p of pageList) {
      p.drawText('ESEMPIO - DATI DIMOSTRATIVI', {
        x: 40, y: 300, size: 34, font: bold, color: GOLD,
        opacity: 0.16, rotate: lib.degrees(-24)
      });
    }
  }

  /* footer su tutte le pagine */
  const n = pageList.length;
  for (let i = 0; i < n; i++) {
    const p = pageList[i];
    p.drawLine({ start: { x: M, y: M - 14 }, end: { x: W - M, y: M - 14 }, thickness: 0.5, color: LINE });
    p.drawText('V6 Sign \u00b7 V6 Impresa di Denis D\'Este \u00b7 Certificato ' + cid, { x: M, y: M - 26, size: 7, color: MUTED });
    const pg = 'Pag. ' + (i + 1) + ' di ' + n;
    p.drawText(pg, { x: W - M - tw(pg, 7), y: M - 26, size: 7, color: MUTED });
  }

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
        if (field instanceof lib.PDFTextField) {
          try { field.setText(value); } catch (_) { field.setText(stripAccents(value)); }
        } else if (field instanceof lib.PDFCheckBox) {
          if (value === 'Sì' || value === 'Si') field.check(); else field.uncheck();
        } else if (field instanceof lib.PDFDropdown || field instanceof lib.PDFRadioGroup || field instanceof lib.PDFOptionList) {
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
    /* Firma elettronica semplice (FES): scelta fatta nella schermata iniziale
     * (disponibile solo se l'azienda del firmatario l'ha attivata). Senza
     * certificato niente ancoraggio OTS (serve solo alla pagina certificato);
     * l'evento sul server resta: la traccia del registro non si disattiva. */
    state.fes = !!(state.info && state.info.firmaSemplice && $('fes-scelta') && $('fes-scelta').checked);
    /* Ancoraggio temporale OTS sull'hash del firmato (prima dell'append del
     * certificato, cosi' l'hash ancorato e' quello riportato nel certificato). */
    if (!state.fes) {
      try {
        state.ots = await anchorOts(await sha256Hex(state.finalBytes));
      } catch (_) { state.ots = null; }
    }
    /* Evento di firma sul server: porta IP e ordine di tutti i firmatari del
     * documento per il certificato multi-firmatario. Senza server resta il
     * certificato con il solo evento locale (fail-open). */
    try {
      state.serverEvents = await reportSignatureEvent(await sha256Hex(state.finalBytes));
    } catch (_) { state.serverEvents = null; }
    /* Pratica V6 per il certificato: la versione firmata e' quella registrata
     * dal binding alla creazione dell'invito. Fail-open come gli altri. */
    try {
      state.pratica = await fetchPratica(await sha256Hex(state.finalBytes));
    } catch (_) { state.pratica = null; }
    /* Fase B: il firmato pre-certificato con firme e risposte va in archivio
     * sul server: quando tutti hanno caricato, il server assembla il documento
     * finale unico con tutte le firme e lo manda a tutti via email. Fail-open:
     * se l'archivio fallisce la firma prosegue come sempre (copia via email). */
    const uploaded = await uploadSigned();
    if (uploaded === false) return;
    /* Certificato di firma: pagina finale allegata al firmato. Se qualcosa va
     * storto (es. loghi non raggiungibili) la firma parte comunque senza.
     * In FES il firmatario ha scelto di firmare senza certificato: il PDF
     * personale resta quello caricato (la nota FES la appone il server nel
     * documento finale assemblato). */
    if (!state.fes) {
      try {
        state.finalBytes = await appendCertificatePdf(state.finalBytes);
      } catch (certErr) { console.warn('Certificato di firma non allegato:', certErr); }
    }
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

/* Fase B: archivio del firmato sul server (pre-certificato + firme + risposte).
 * Quando tutti i firmatari attesi hanno caricato, il server assembla il
 * documento finale unico. Ritorna false SOLO se il server blocca la firma
 * (409: pratica in negoziazione); gli altri insuccessi sono fail-open. */
async function uploadSigned() {
  const signs = [];
  for (const q of state.questions) {
    if (q.type !== 'sign' || !q.target) continue;
    const png = state.signatures.get(q.info.name);
    if (!png) continue;
    signs.push({
      name: q.info.name,
      pageIndex: q.target.pageIndex,
      rect: [q.target.rect.x, q.target.rect.y, q.target.rect.width, q.target.rect.height],
      pngBase64: bytesToB64(png)
    });
  }
  const body = {
    token: state.token,
    pdfBase64: bytesToB64(state.finalBytes),
    signedSha256: await sha256Hex(state.finalBytes),
    answers: Object.fromEntries(state.answers),
    signs,
    modo: state.fes ? 'FES' : undefined
  };
  let r = await post('/app/invite/signed', body);
  if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
    const awake = await wakeServer();
    if (awake) r = await post('/app/invite/signed', body);
  }
  if (r.ok && r.data && r.data.finalReady) state._finalReady = true;
  if (r.status === 409) {
    status('form-status', '⏸️ ' + ((r.data && r.data.error) || 'Firma bloccata: il documento è in negoziazione.'), 'err');
    const btn = $('btn-next');
    btn.disabled = false;
    btn.textContent = '⏸️ In attesa di approvazione';
    return false;
  }
  return true;
}

/* Documento finale unico (Fase B): se il server l'ha assemblato (tutte le
 * firme apposte), il done offre il download del completo. Fail-open: se non
 * c'è (firma singola, server freddo o assemblaggio saltato) il bottone non
 * compare e resta la copia firmata personale. */
async function checkFinal() {
  /* L'assemblaggio del documento finale gira in background sul server (TSA
   * esterna inclusa): i primi tentativi possono arrivare prima che sia pronto,
   * quindi si riprova per circa mezzo minuto prima di arrendersi. */
  for (let tentativo = 0; tentativo < 10; tentativo++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(apiBase() + '/app/invite/final?token=' + encodeURIComponent(state.token), { signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) {
        state.finalDocBytes = new Uint8Array(await res.arrayBuffer());
        $('btn-final').classList.remove('hidden');
        return;
      }
    } catch (_) { /* senza documento finale resta la copia personale */ }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

function downloadFinal() {
  if (!state.finalDocBytes || !state.info) return;
  const dot = state.info.doc.name.lastIndexOf('.');
  const base = dot > 0 ? state.info.doc.name.slice(0, dot) : state.info.doc.name;
  const blob = new Blob([state.finalDocBytes], { type: 'application/pdf' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = base + '-completo-firmato.pdf';
  a.click();
  URL.revokeObjectURL(a.href);
  status('done-status', '✅ Documento completo con tutte le firme salvato sul dispositivo.', 'ok');
}

/* Solo trasporto: invio del firmato con wake server in caso di cold start.
 * Non tocca l'interfaccia, così è riutilizzabile anche dalla ripresa in cache. */
async function deliverSigned() {
  const dot = state.info.doc.name.lastIndexOf('.');
  const base = dot > 0 ? state.info.doc.name.slice(0, dot) : state.info.doc.name;
  const outName = base + '-firmato.pdf';
  /* La copia firmata con il certificato arriva al firmatario (la stessa email
   * dell'invito) e in copia all'amministrazione (notifyTo): come in DocuSign e
   * Adobe, chi firma riceve la copia completa senza doverla chiedere. */
  const destinatari = [state.info.email];
  const notify = String(state.info.notifyTo || '').trim();
  if (notify && notify.toLowerCase() !== state.info.email.toLowerCase()) destinatari.push(notify);
  const payload = {
    to: destinatari,
    token: state.token,
    subject: 'Copia firmata e certificato — ' + state.info.doc.name,
    body: 'La firma è completa: grazie.\nIn allegato trovi la copia firmata del documento "' + state.info.doc.name +
      '" con il certificato di firma V6 (firmatari, orari, impronte e ancoraggio temporale)' +
      (state.ots && state.ots.proof ? ' e la prova OpenTimestamps (.ots).' : '.') +
      '\nFirmatario: ' + state.info.email + '\nData: ' + new Date().toLocaleString('it-IT') +
      '\nIl certificato si può verificare scannerizzando il QR code presente al suo interno.',
    attachments: [{ filename: outName, content: bytesToB64(state.finalBytes) }]
      .concat(state.ots && state.ots.proof
        ? [{ filename: base + '-firmato.ots', content: state.ots.proof }]
        : [])
  };
  let r = await post('/send', payload);
  if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
    const awake = await wakeServer();
    if (awake) r = await post('/send', payload);
  }
  return { ok: r.ok, status: r.status, data: r.data || {}, payload };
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
    /* Il server risponde 502 con il motivo reale dell'invio fallito (es. il
     * rifiuto di Brevo): mostrarlo evita di cercare la causa nei log. */
    const motivo = res.data && res.data.error ? ': ' + res.data.error : '.';
    status('form-status', 'Invio non riuscito (' + (res.status || 'rete') + ')' + motivo + ' La copia firmata resta sul dispositivo: scaricala qui sotto o premi "Riprova l\'invio"; l\'invito NON è chiuso e alla prossima apertura del link l\'invio viene ritentato automaticamente.', 'err');
    $('btn-scarica-firmato').classList.remove('hidden');
    btn.disabled = false;
    btn.textContent = '🔄 Riprova l\'invio';
    return;
  }
  $('done-to').textContent = Array.isArray(res.payload.to) ? res.payload.to.join(', ') : res.payload.to;
  show('view-done');
  status('done-status', '✅ Il documento firmato è stato inviato.', 'ok');
  if (navigator.vibrate) navigator.vibrate([30, 40, 60]);
  await cacheDel(state.token);
  void checkFinal();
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
  /* Il messaggio di conferma va nella schermata visibile: done dopo l'invio,
   * form quando il download e' offerto dal percorso d'errore dell'invio. */
  status($('view-done').classList.contains('hidden') ? 'form-status' : 'done-status', '✅ Copia salvata sul dispositivo.', 'ok');
}

/* Autenticazione SPID/CIE: si chiede al server l'URL di autorizzazione OIDC
 * (state e nonce sono legati all'invito lato server) e si segue il redirect.
 * Il callback del server riporta qui con #invito=<token>: la verifica
 * successiva passa da sola perché l'attestazione è stata concessa. */
async function startIdentity() {
  const btn = $('btn-identity-go');
  btn.disabled = true;
  status('identity-status', 'Collego il servizio di verifica dell\'identità…', 'info');
  try {
    let r = await post('/app/invite/auth/start', { token: state.token });
    if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
      const awake = await wakeServer();
      if (awake) r = await post('/app/invite/auth/start', { token: state.token });
    }
    if (r.ok && r.data && r.data.authorization_url) {
      window.location.href = r.data.authorization_url;
      return;
    }
    status('identity-status', (r.data && r.data.error) || 'Verifica non disponibile al momento: riprova più tardi.', 'err');
    btn.disabled = false;
  } catch (_) {
    status('identity-status', 'Rete non disponibile: controlla la connessione e riprova.', 'err');
    btn.disabled = false;
  }
}

/* ---------- installazione PWA ---------- */

let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvt = e;
  $('btn-install').classList.remove('hidden');
});

/* ---------- avvio ---------- */

$('btn-identity-go').addEventListener('click', startIdentity);
$('btn-next').addEventListener('click', advance);
$('btn-back').addEventListener('click', () => show('view-open'));
$('btn-start').addEventListener('click', startSigning);
$('btn-doc-view').addEventListener('click', toggleVisualizzatore);
$('btn-neg-send').addEventListener('click', inviaRichiestaModifica);
$('btn-download').addEventListener('click', downloadSigned);
$('btn-scarica-firmato').addEventListener('click', downloadSigned);
$('btn-final').addEventListener('click', downloadFinal);
$('btn-install').addEventListener('click', async () => {
  if (!installEvt) return;
  installEvt.prompt();
  await installEvt.userChoice;
  installEvt = null;
  $('btn-install').classList.add('hidden');
});

boot();
