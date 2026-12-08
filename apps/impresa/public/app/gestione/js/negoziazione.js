/* PWA V6 — Schermata di negoziazione (fase 2, contrattazione)
 * Tre pannelli: a sinistra il rail delle versioni immutabili del documento
 * (ogni invio congelato col suo hash), al centro il viewer PDF con i pin
 * delle richieste ancorate punto-su-punto, a destra il thread delle richieste
 * (modifica/aggiunta/sistemazione/approvazione) con risposte e risoluzione.
 * Il PDF corrente e' l'ultimo inviato (dall'archivio); le versioni precedenti
 * restano congelate nel registro della pratica col loro hash SHA-256.
 * Tutto client-first: i dati vivono nella pratica (IndexedDB). */

import { $, apiBase, loadScript, show, status } from './core.js';
import { archiveAll } from './db.js';
import { lucchettoToken } from './lucchetto.js';
import { activePratica, cambiaStatoDoc, commenta, documentiPratica, importaCommenti, risolviCommento, rispondiCommento } from './pratiche.js';

const PDFJS_URL = 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js';
const PDFJS_WORKER_URL = 'https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

const RICHIESTE = [
  { key: 'modifica', label: 'Modifica' },
  { key: 'aggiunta', label: 'Aggiunta' },
  { key: 'sistemazione', label: 'Sistemazione' },
  { key: 'approvazione', label: 'Approvazione' }
];

/* Stato della schermata: documento aperto, pdf caricato, ancora in corso. */
const st = { docId: null, pdfDoc: null, pages: [], anchorMode: false, pending: null, currentCid: null };

/* ---------- pdf.js ---------- */

async function loadPdfJs() {
  if (window.pdfjsLib) return window.pdfjsLib;
  await loadScript(PDFJS_URL, 'Impossibile scaricare il visualizzatore PDF');
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
  return window.pdfjsLib;
}

/* ---------- apertura ---------- */

/* docId opzionale: dall'hub V6 Sign si può aprire direttamente il documento
 * di una pratica (anche non attiva); senza id vale l'ultimo documento. */
export async function openNegoziazione(docId) {
  show('negoziazione');
  st.docId = docId || null;
  st.pdfDoc = null;
  st.pages = [];
  st.anchorMode = false;
  st.pending = null;
  st.currentCid = null;
  await renderNegoziazione();
}

async function docCorrente() {
  const docs = await documentiPratica();
  if (!docs.length) return null;
  return docs.find((d) => d.id === st.docId) || docs[docs.length - 1];
}

export async function renderNegoziazione() {
  const pratica = await activePratica();
  const head = $('neg-head');
  const wrap = $('neg-work');
  if (!pratica) {
    if (head) head.innerHTML = '';
    if (wrap) {
      wrap.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = 'Nessuna pratica attiva: attivala nella Libreria (card Invito alla firma) per negoziare i suoi documenti.';
      wrap.appendChild(p);
    }
    return;
  }
  const docs = await documentiPratica();
  if (!docs.length) {
    if (head) head.innerHTML = '';
    if (wrap) {
      wrap.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = 'La pratica ' + (pratica.codice || '') + ' non ha ancora documenti inviati: compila e invia il primo documento dalla Libreria (card Invito alla firma).';
      wrap.appendChild(p);
    }
    return;
  }
  const doc = await docCorrente();
  st.docId = doc.id;
  renderHead(pratica, doc, docs);
  await renderRail(pratica, doc);
  await renderViewer(doc);
  renderThread(doc);
  void sincronizzaCommenti(doc);
}

/* Fase 3: porta nel thread i commenti arrivati dal server V6 (richieste
 * della controparte scritte in V6 Sign col token del loro invito). Fail-open:
 * senza server o senza binding il thread resta quello locale. */
async function sincronizzaCommenti(doc) {
  const token = lucchettoToken();
  const v = (doc.versioni || []).slice(-1)[0];
  if (!token || !v || !v.pdfSha256) return;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(apiBase() + '/app/pratica/comments?sha256=' + v.pdfSha256, {
      headers: { Authorization: 'Bearer ' + token },
      signal: ctrl.signal
    });
    clearTimeout(t);
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    if (data && data.ok && Array.isArray(data.comments) && data.comments.length) {
      const aggiunti = await importaCommenti(doc.id, data.comments);
      if (aggiunti) {
        say('\ud83e\uddcd ' + aggiunti + (aggiunti === 1 ? ' richiesta della controparte arrivata dal server: aggiunta al thread.' : ' richieste della controparte arrivate dal server: aggiunte al thread.'), 'ok');
        await renderNegoziazione();
      }
    }
  } catch (_) { /* fail-open */ }
}

/* ---------- header ---------- */

function statoBadge(stato) {
  const b = document.createElement('span');
  b.className = 'neg-badge neg-stato-' + (stato || 'bozza');
  b.textContent = (stato || 'bozza').replace('_', ' ');
  return b;
}

function renderHead(pratica, doc, docs) {
  const head = $('neg-head');
  head.innerHTML = '';
  const sel = document.createElement('select');
  sel.id = 'neg-doc';
  for (const d of docs) {
    const o = document.createElement('option');
    o.value = d.id;
    o.textContent = d.nome + ' \u00b7 ' + (d.stato || 'bozza').replace('_', ' ');
    sel.appendChild(o);
  }
  sel.value = doc.id;
  sel.addEventListener('change', async () => {
    st.docId = sel.value;
    st.anchorMode = false;
    st.pending = null;
    st.currentCid = null;
    await renderNegoziazione();
  });
  head.appendChild(sel);
  head.appendChild(statoBadge(doc.stato));
  const apri = document.createElement('button');
  apri.className = 'btn btn-primary';
  apri.id = 'btn-neg-approve';
  apri.textContent = '\u2696\ufe0f Approva e chiudi la negoziazione';
  apri.disabled = doc.stato === 'in_firma' || doc.stato === 'firmato';
  apri.addEventListener('click', async () => {
    try {
      await cambiaStatoDoc(doc.id, 'in_firma');
      /* Fase B: mirror autorevole sul server — sblocca il gate firma di V6 Sign
       * sulla versione legata (fail-open: il server e' il ponte, non la fonte). */
      const ultima = (doc.versioni || [])[doc.versioni.length - 1];
      const tk = lucchettoToken();
      if (ultima && ultima.pdfSha256 && tk) {
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 8000);
          await fetch(apiBase() + '/app/pratica/stato', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tk },
            body: JSON.stringify({ sha256: ultima.pdfSha256, stato: 'in_firma' }),
            signal: ctrl.signal
          });
          clearTimeout(t);
        } catch (_) { /* il mirror non deve mai bloccare l'approvazione */ }
      }
      await renderNegoziazione();
      say('\u2705 Negoziazione chiusa: \u201c' + doc.nome + '\u201d \u00e8 in firma. Le richieste restano tracciate nel thread.', 'ok');
    } catch (err) {
      say(err.message, 'err');
    }
  });
  head.appendChild(apri);
}

/* ---------- rail versioni ---------- */

async function renderRail(pratica, doc) {
  const rail = $('neg-versioni');
  rail.innerHTML = '';
  const title = document.createElement('p');
  title.className = 'neg-rail-title';
  title.textContent = '\ud83d\udcc1 ' + (pratica.codice || 'Pratica');
  rail.appendChild(title);
  const versioni = doc.versioni || [];
  if (!versioni.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Nessuna versione congelata.';
    rail.appendChild(p);
  }
  for (const v of versioni.slice().reverse()) {
    const item = document.createElement('div');
    item.className = 'neg-versione' + (v.n === versioni.length ? ' neg-versione-corrente' : '');
    const num = document.createElement('div');
    num.className = 'neg-versione-num';
    num.textContent = 'v' + v.n + (v.n === versioni.length ? ' \u00b7 corrente' : '');
    const meta = document.createElement('div');
    meta.className = 'neg-versione-meta';
    const origine = v.origine === 'modifica-v6' ? 'modifica V6' : 'creazione';
    meta.textContent = origine + ' \u00b7 ' + new Date(v.createdAt).toLocaleString('it-IT');
    const hash = document.createElement('div');
    hash.className = 'neg-versione-hash';
    hash.textContent = v.pdfSha256 ? v.pdfSha256.slice(0, 16) + '\u2026' : '';
    hash.title = v.pdfSha256 || '';
    item.appendChild(num);
    item.appendChild(meta);
    item.appendChild(hash);
    rail.appendChild(item);
  }
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = 'Le versioni restano congelate col loro hash. Per la versione successiva: ricompila il documento e reinvialo dall\u2019Invito \u2014 si congela qui e i pin restano.';
  rail.appendChild(hint);
}

/* ---------- viewer ---------- */

async function renderViewer(doc) {
  const viewer = $('neg-viewer');
  viewer.innerHTML = '';
  st.pages = [];
  st.pdfDoc = null;
  let bytes = null;
  try {
    const rec = (await archiveAll()).find((r) => r.name === doc.nome);
    bytes = rec && rec.bytes ? (rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes)) : null;
  } catch (_) { bytes = null; }
  if (!bytes) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Il PDF di \u201c' + doc.nome + '\u201d non \u00e8 pi\u00f9 in archivio: i pin e il thread restano, ma per rivederlo serve ricompilarlo (stesso nome).';
    viewer.appendChild(p);
    return;
  }
  try {
    const pdfjs = await loadPdfJs();
    st.pdfDoc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    viewer.appendChild(buildToolbar(doc));
    const pagesWrap = document.createElement('div');
    pagesWrap.className = 'neg-pages';
    pagesWrap.id = 'neg-pages';
    viewer.appendChild(pagesWrap);
    const width = Math.max(320, viewer.clientWidth - 48);
    for (let n = 1; n <= st.pdfDoc.numPages; n++) {
      const page = await st.pdfDoc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const scale = width / base.width;
      const vp = page.getViewport({ scale: scale * (window.devicePixelRatio || 1) });
      const wrap = document.createElement('div');
      wrap.className = 'neg-page-wrap';
      wrap.dataset.pag = String(n);
      const canvas = document.createElement('canvas');
      canvas.width = vp.width;
      canvas.height = vp.height;
      canvas.style.width = '100%';
      canvas.style.display = 'block';
      wrap.appendChild(canvas);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      pagesWrap.appendChild(wrap);
      st.pages.push(wrap);
      attachPins(wrap, doc, n);
      attachAnchor(wrap, doc, n);
    }
  } catch (err) {
    viewer.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Impossibile mostrare il PDF: ' + err.message;
    viewer.appendChild(p);
  }
}

function buildToolbar(doc) {
  const bar = document.createElement('div');
  bar.className = 'neg-toolbar';
  const anchor = document.createElement('button');
  anchor.className = 'btn' + (st.anchorMode ? ' btn-primary' : '');
  anchor.textContent = st.anchorMode ? '\u270d\ufe0f Clicca un punto del documento\u2026' : '\u2795 Ancora una richiesta sul documento';
  anchor.addEventListener('click', () => {
    st.anchorMode = !st.anchorMode;
    st.pending = null;
    renderThread(doc);
    for (const w of st.pages) w.classList.toggle('neg-anchor-mode', st.anchorMode);
    anchor.className = 'btn' + (st.anchorMode ? ' btn-primary' : '');
    anchor.textContent = st.anchorMode ? '\u270d\ufe0f Clicca un punto del documento\u2026' : '\u2795 Ancora una richiesta sul documento';
  });
  bar.appendChild(anchor);
  const open = (doc.commenti || []).filter((c) => !c.risolta).length;
  const cnt = document.createElement('span');
  cnt.className = 'neg-toolbar-count';
  cnt.textContent = open ? open + ' richieste aperte' : 'nessuna richiesta aperta';
  bar.appendChild(cnt);
  return bar;
}

function attachPins(wrap, doc, n) {
  const layer = document.createElement('div');
  layer.className = 'neg-pins';
  for (const c of (doc.commenti || []).filter((cm) => cm.pag === n && cm.x != null && cm.y != null)) {
    const pin = document.createElement('button');
    pin.className = 'neg-pin' + (c.risolta ? ' neg-pin-risolta' : '') + (st.currentCid === c.id ? ' neg-pin-attiva' : '');
    pin.dataset.cid = c.id;
    pin.style.left = (c.x * 100) + '%';
    pin.style.top = (c.y * 100) + '%';
    pin.textContent = String((doc.commenti || []).indexOf(c) + 1);
    pin.title = c.richiesta + ': ' + c.testo;
    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      focusThread(c.id);
    });
    layer.appendChild(pin);
  }
  wrap.appendChild(layer);
}

function attachAnchor(wrap, doc, n) {
  wrap.classList.toggle('neg-anchor-mode', st.anchorMode);
  wrap.addEventListener('click', (e) => {
    if (!st.anchorMode || e.target.closest('.neg-pin')) return;
    const rect = wrap.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    st.pending = { pag: n, x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
    st.anchorMode = false;
    for (const w of st.pages) w.classList.remove('neg-anchor-mode');
    renderThread(doc);
    const composer = $('neg-composer-testo');
    if (composer) composer.focus();
    say('Ancora piazzata a pagina ' + n + ': scrivi la richiesta e inviala.', 'ok');
  });
}

/* ---------- thread richieste ---------- */

function richiestaLabel(key) {
  const r = RICHIESTE.find((x) => x.key === key);
  return r ? r.label : key;
}

function renderThread(doc) {
  const thread = $('neg-thread');
  thread.innerHTML = '';
  const commenti = doc.commenti || [];

  const composer = document.createElement('div');
  composer.className = 'neg-composer';
  const chip = document.createElement('p');
  chip.className = 'neg-composer-chip' + (st.pending ? ' neg-composer-chip-on' : '');
  chip.textContent = st.pending
    ? '\ud83d\udccd ancora a pagina ' + st.pending.pag + ' (clicca di nuovo sul documento per spostarla)'
    : 'Richiesta generica senza pin (oppure usa \u201cAncora una richiesta\u201d sul documento)';
  const sel = document.createElement('select');
  sel.id = 'neg-composer-tipo';
  for (const r of RICHIESTE) {
    const o = document.createElement('option');
    o.value = r.key;
    o.textContent = r.label;
    sel.appendChild(o);
  }
  const testo = document.createElement('textarea');
  testo.id = 'neg-composer-testo';
  testo.rows = 3;
  testo.placeholder = 'Es. Aggiungere la clausola di riservatezza durata 3 anni\u2026';
  const invia = document.createElement('button');
  invia.className = 'btn btn-primary btn-wide';
  invia.id = 'btn-neg-comment';
  invia.textContent = '\ud83d\udce4 Invia la richiesta';
  invia.addEventListener('click', async () => {
    const t = testo.value.trim();
    if (!t) { say('Scrivi il testo della richiesta.', 'err'); return; }
    try {
      await commenta(doc.id, {
        autore: 'v6',
        testo: t,
        richiesta: sel.value,
        pag: st.pending ? st.pending.pag : null,
        x: st.pending ? st.pending.x : null,
        y: st.pending ? st.pending.y : null
      });
      st.pending = null;
      await renderNegoziazione();
      say('\u2705 Richiesta aggiunta al thread.', 'ok');
    } catch (err) {
      say(err.message, 'err');
    }
  });
  composer.appendChild(chip);
  composer.appendChild(sel);
  composer.appendChild(testo);
  composer.appendChild(invia);
  thread.appendChild(composer);

  const titolo = document.createElement('p');
  titolo.className = 'neg-rail-title';
  titolo.textContent = '\ud83d\udcac Richieste (' + commenti.length + ')';
  thread.appendChild(titolo);

  if (!commenti.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Nessuna richiesta: aggiungine una dal documento o dal compositore qui sopra.';
    thread.appendChild(p);
    return;
  }
  commenti.forEach((c, i) => {
    thread.appendChild(threadItem(doc, c, i + 1));
  });
}

function threadItem(doc, c, num) {
  const item = document.createElement('div');
  item.className = 'neg-richiesta' + (c.risolta ? ' neg-richiesta-risolta' : '') + (st.currentCid === c.id ? ' neg-richiesta-attiva' : '');
  item.id = 'neg-cm-' + c.id;
  const head = document.createElement('div');
  head.className = 'neg-richiesta-head';
  const numEl = document.createElement('span');
  numEl.className = 'neg-num';
  numEl.textContent = String(num);
  const who = document.createElement('span');
  who.className = 'neg-autore neg-autore-' + c.autore;
  who.textContent = c.autore === 'controparte' ? '\ud83e\uddcd controparte' : '\ud83c\udfe2 V6';
  const tipo = document.createElement('span');
  tipo.className = 'neg-tipo';
  tipo.textContent = richiestaLabel(c.richiesta);
  head.appendChild(numEl);
  head.appendChild(who);
  head.appendChild(tipo);
  if (c.pag != null) {
    const loc = document.createElement('button');
    loc.className = 'neg-loc';
    loc.textContent = '\ud83d\udccd pag ' + c.pag;
    loc.title = 'Vai al punto del documento';
    loc.addEventListener('click', () => focusPin(c.id, c.pag));
    head.appendChild(loc);
  }
  if (c.risolta) {
    const ok = document.createElement('span');
    ok.className = 'neg-badge neg-badge-ok';
    ok.textContent = '\u2705 risolta in v' + c.risoltaIn;
    head.appendChild(ok);
  }
  item.appendChild(head);
  const testo = document.createElement('p');
  testo.className = 'neg-testo';
  testo.textContent = c.testo;
  item.appendChild(testo);
  for (const r of c.risposte || []) {
    const resp = document.createElement('div');
    resp.className = 'neg-risposta';
    const rWho = document.createElement('span');
    rWho.className = 'neg-autore neg-autore-' + r.autore;
    rWho.textContent = r.autore === 'controparte' ? '\ud83e\uddcd controparte' : '\ud83c\udfe2 V6';
    resp.appendChild(rWho);
    resp.appendChild(document.createTextNode(' ' + r.testo));
    item.appendChild(resp);
  }
  const azioni = document.createElement('div');
  azioni.className = 'neg-azioni';
  if (!c.risolta) {
    const rispondi = document.createElement('button');
    rispondi.className = 'btn';
    rispondi.textContent = '\ud83d\udcac Rispondi';
    rispondi.addEventListener('click', () => {
      const box = item.querySelector('.neg-rispondi-box');
      if (box) { box.classList.toggle('hidden'); const ta = box.querySelector('textarea'); if (ta) ta.focus(); return; }
      const form = document.createElement('div');
      form.className = 'neg-rispondi-box';
      const ta = document.createElement('textarea');
      ta.rows = 2;
      ta.placeholder = 'Rispondi nel thread…';
      const send = document.createElement('button');
      send.className = 'btn btn-primary';
      send.textContent = 'Invia risposta';
      send.addEventListener('click', async () => {
        const t = ta.value.trim();
        if (!t) return;
        await rispondiCommento(doc.id, c.id, { autore: 'v6', testo: t });
        await renderNegoziazione();
      });
      form.appendChild(ta);
      form.appendChild(send);
      item.insertBefore(form, azioni);
      ta.focus();
    });
    const risolvi = document.createElement('button');
    risolvi.className = 'btn';
    risolvi.textContent = '\u2705 Segna risolta';
    risolvi.addEventListener('click', async () => {
      await risolviCommento(doc.id, c.id);
      await renderNegoziazione();
      say('Richiesta segnata risolta nella versione corrente.', 'ok');
    });
    azioni.appendChild(rispondi);
    azioni.appendChild(risolvi);
  }
  item.appendChild(azioni);
  return item;
}

function focusPin(cid, pag) {
  st.currentCid = cid;
  const wrap = st.pages[pag - 1];
  if (wrap) {
    wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
    for (const w of st.pages) {
      for (const p of w.querySelectorAll('.neg-pin')) {
        p.classList.toggle('neg-pin-attiva', p.dataset.cid === cid);
      }
    }
  }
  renderThreadOfCurrent();
}

function focusThread(cid) {
  st.currentCid = cid;
  for (const w of st.pages) {
    for (const p of w.querySelectorAll('.neg-pin')) {
      p.classList.toggle('neg-pin-attiva', p.dataset.cid === cid);
    }
  }
  renderThreadOfCurrent();
}

/* Re-render del thread preservando il documento aperto (per highlight). */
async function renderThreadOfCurrent() {
  const doc = await docCorrente();
  if (!doc) return;
  renderThread(doc);
  const el = $('neg-cm-' + st.currentCid);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/* ---------- status ---------- */

function say(text, kind) { status($('neg-status'), text, kind); }
