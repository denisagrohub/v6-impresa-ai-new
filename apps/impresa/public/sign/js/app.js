/* V6 Sign — PWA di firma per gli invitati (aziende esterne e secondo firmatario).
 * Nessun account, nessun lucchetto: l'accesso È il token dell'invito
 * (#invito=<token> nel link ricevuto via email), firmato HMAC dal server V6 e
 * vincolato a: un documento (hash SHA-256 del PDF), certi campi, una scadenza
 * e un uso unico. Il PDF viaggia via email (allegato dell'invito): il server
 * non archivia nulla; l'app verifica l'hash prima di aprire la pratica.
 *
 * Flusso: verifica invito -> apri il PDF ricevuto -> controllo hash ->
 * compilazione dei soli campi autorizzati -> firma touch sui soli target
 * autorizzati -> invio del firmato all'amministrazione -> consumo del token.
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
    if (res.status === 410) return { err: 'Questo invito è già stato usato: la firma è stata completata o l\'accesso è stato chiuso.' };
    if (res.status === 401) return { err: 'Invito scaduto o non valido. Chiedi a V6 Impresa un nuovo invito.' };
    if (res.status === 404) return { err: 'Il documento non è più disponibile sul server (riavvio del servizio): chiedi a V6 Impresa un nuovo invito.' };
    if (!res.ok) return { err: 'Il server ha risposto con un errore (' + res.status + '). Riprova più tardi.' };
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
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  const token = parseInvite();
  if (!token) { showGate(); return; }
  state.token = token;
  show('view-loading');
  $('loading-text').textContent = 'Verifico l\'invito…';
  const r = await verifyInvite(token);
  if (r.status === 410) { showGate('Questo invito è già stato usato: la firma è stata completata o l\'accesso è stato chiuso.'); return; }
  if (r.status === 401) { showGate('Invito scaduto o non valido. Chiedi a V6 Impresa un nuovo invito.'); return; }
  if (!r.ok || !r.data || !r.data.ok) {
    showGate(r.status === 503
      ? 'Il server non ha ancora gli inviti configurati: avvisa V6 Impresa.'
      : 'Server irraggiungibile: controlla la connessione e riapri il link.');
    return;
  }
  state.info = r.data;
  /* Documento scaricato dal server, legato al token — mai da un allegato email. */
  $('loading-text').textContent = 'Ricevo il documento protetto…';
  const doc = await fetchDocument(token);
  if (doc.err) { showGate(doc.err); return; }
  const hash = await sha256Hex(doc.bytes);
  if (hash !== state.info.doc.sha256) {
    showGate('Il documento sul server non corrisponde all\'impronta dell\'invito: avvisa V6 Impresa.');
    return;
  }
  state.bytes = doc.bytes;
  $('inv-doc').textContent = r.data.doc.name;
  $('inv-email').textContent = r.data.email;
  $('inv-exp').textContent = fmtDate(new Date(r.data.exp).toISOString());
  $('inv-nfields').textContent = r.data.fields.length + (r.data.fields.length === 1 ? ' campo da completare' : ' campi da completare');
  show('view-open');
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
    show('view-form');
    renderQuestion();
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
  if (state.qIndex < state.questions.length) {
    renderQuestion();
  } else {
    await finish();
  }
}

/* ---------- applicazione dei valori e invio ---------- */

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
  } catch (err) {
    state._retry = 'finish';
    status('form-status', 'Errore preparando il PDF: ' + err.message, 'err');
    btn.disabled = false;
    btn.textContent = '🔄 Riprova';
    return;
  }
  await sendSigned();
}

async function sendSigned() {
  const btn = $('btn-next');
  const dot = state.info.doc.name.lastIndexOf('.');
  const base = dot > 0 ? state.info.doc.name.slice(0, dot) : state.info.doc.name;
  const outName = base + '-firmato.pdf';
  const payload = {
    to: state.info.notifyTo || state.info.email,
    subject: 'Documento firmato — ' + state.info.doc.name,
    body: 'Documento firmato tramite V6 Sign.\nDocumento: ' + state.info.doc.name +
      '\nFirmatario: ' + state.info.email + '\nData: ' + new Date().toLocaleString('it-IT'),
    attachments: [{ filename: outName, content: bytesToB64(state.finalBytes) }]
  };
  let r = await post('/send', payload);
  if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
    $('loading-text').textContent = 'Accendo il server V6…';
    show('view-loading');
    const awake = await wakeServer();
    show('view-form');
    hideStatus('form-status');
    if (awake) r = await post('/send', payload);
  }
  if (!r.ok) {
    state._retry = 'send';
    status('form-status', 'Invio non riuscito (' + (r.status || 'rete') + '). Puoi comunque scaricare il PDF firmato e inviarlo manualmente; l\'invito NON è chiuso.', 'err');
    btn.disabled = false;
    btn.textContent = '🔄 Riprova l\'invio';
    return;
  }
  /* Token consumato: l'invito è chiuso anche se il consume fallisse di rete,
   * il server lo marca comunque alla prima verifica successiva. */
  await post('/app/invite/consume', { token: state.token });
  $('done-to').textContent = payload.to;
  show('view-done');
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
