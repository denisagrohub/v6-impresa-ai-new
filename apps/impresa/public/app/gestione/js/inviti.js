/* PWA V6 — Inviti di firma (lato amministrazione)
 * La card "🔗 Invito alla firma" della Libreria Moduli: selezioni un documento
 * dall'archivio, concedi SOLO i campi e le firme che spettano al firmatario,
 * e il server V6 gli invia l'email con il link per firmare con V6 Sign.
 * Il documento NON parte in allegato: lo carica qui il server, che lo tiene
 * legato al token dell'invito — si può vedere e firmare solo dentro V6 Sign.
 * L'autorizzazione a coniare inviti è il token del lucchetto (accesso admin). */

import { $, apiBase, bytesToB64, extractQuestions, extractSignatureTargets, loadPdfLib, sha256Hex, showLoader, hideLoader, state, status, wakeServer } from './core.js';
import { archiveAll, partAll, regAdd } from './db.js';
import { lucchettoToken } from './lucchetto.js';
import { renderRegistry } from './libreria.js';
import { activeId, activePratica, createPratica, datasetOf, deletePratica, listPratiche, registraInvito, setActive, setFiloneAttivo } from './pratiche.js';

const COMPANY_DEFAULT = 'V6 Impresa';

/* Stato della card: documento scelto e campi rilevati. */
const st = { doc: null, bytes: null, sigTargets: [], textFields: [] };

/* ---------- rendering ---------- */

/* Connettore identità (SPID/CIE): il server dichiara in /health se è attivo.
 * Finché non lo è la casella resta disabilitata: creare inviti con obbligo di
 * verifica senza connettore lascerebbe il firmatario davanti a un vicolo cieco. */
async function refreshIdentityCheckbox() {
  const box = $('inv-identity');
  const hint = $('inv-identity-hint');
  if (!box || !hint) return;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(apiBase() + '/health', { signal: ctrl.signal });
    clearTimeout(t);
    const data = await res.json().catch(() => ({}));
    if (data && data.ok && data.identity) {
      box.disabled = false;
      hint.textContent = 'Connettore identità attivo: spuntando, il firmatario dovrà autenticarsi con SPID/CIE prima di firmare.';
    } else {
      box.disabled = true;
      box.checked = false;
      hint.textContent = 'Connettore identità (SPID/CIE) non ancora attivo sul server: l\'opzione sarà disponibile quando verrà configurato.';
    }
  } catch (_) {
    box.disabled = true;
    box.checked = false;
    hint.textContent = 'Server non raggiungibile: stato del connettore identità sconosciuto.';
  }
}

export async function renderInvito() {
  const sel = $('inv-doc');
  if (!sel) return;
  void refreshIdentityCheckbox();
  void renderPratiche();
  /* Anagrafica nel campo email: si sceglie il cliente (con email salvata in
   * Profilo Azienda) invece di riscriverla a ogni invito. */
  const dl = $('dl-inv-emails');
  if (dl) {
    dl.innerHTML = '';
    for (const p of (await partAll()).filter((p) => p.email).sort((a, b) => a.name.localeCompare(b.name))) {
      const opt = document.createElement('option');
      opt.value = p.email;
      opt.textContent = (p.kind === 'cliente' ? '👥 ' : '🚚 ') + p.name;
      dl.appendChild(opt);
    }
  }
  const rows = await archiveAll();
  const current = sel.value;
  sel.innerHTML = '';
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = rows.length ? '— scegli il documento —' : '— archivio vuoto: compila prima un documento —';
  sel.appendChild(empty);
  for (const r of rows.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0))) {
    const opt = document.createElement('option');
    opt.value = r.name;
    const when = r.ts ? ' · ' + new Date(r.ts).toLocaleDateString('it-IT') : '';
    opt.textContent = r.name + when + (r.sent ? ' · inviato' : '');
    sel.appendChild(opt);
  }
  if (current) sel.value = current;
}

/* Analisi condivisa di un PDF dell'archivio: spazi firma e campi compilabili.
 * Usata dalla card Invito e dal wizard dell'hub V6 Sign. */
export async function analizzaDocumento(bytes) {
  await loadPdfLib();
  const [qs, targets] = await Promise.all([
    extractQuestions(bytes).catch(() => []),
    extractSignatureTargets(bytes).catch(() => [])
  ]);
  return { qs, targets };
}

/* Checklist condivisa dei campi da concedere al firmatario. */
export function costruisciChecklist(wrap, targets, qs) {
  wrap.innerHTML = '';
  const title = document.createElement('p');
  title.className = 'hint';
  title.textContent = 'Concedi SOLO i campi che il firmatario può compilare e le firme che gli spettano (il resto del documento resta com\'è):';
  wrap.appendChild(title);
  if (targets.length) {
    const g = document.createElement('div');
    g.className = 'inv-group';
    g.textContent = '✍️ Firme rilevate (' + targets.length + ')';
    wrap.appendChild(g);
    const seen = new Set();
    for (const t of targets) {
      if (seen.has(t.name)) continue;
      seen.add(t.name);
      wrap.appendChild(fieldCheck(t.name, true));
    }
  }
  if (qs.length) {
    const g = document.createElement('div');
    g.className = 'inv-group';
    g.textContent = '📝 Campi compilabili (' + qs.length + ')';
    wrap.appendChild(g);
    for (const q of qs) wrap.appendChild(fieldCheck(q.field.name, false));
  }
  wrap.classList.remove('hidden');
}

export async function onInvitoDocChange() {
  hideStatus();
  const wrap = $('inv-fields');
  st.doc = null;
  st.bytes = null;
  st.sigTargets = [];
  st.textFields = [];
  wrap.innerHTML = '';
  wrap.classList.add('hidden');
  const name = $('inv-doc').value;
  if (!name) return;
  showLoader('Leggo il documento…');
  try {
    const rec = (await archiveAll()).find((r) => r.name === name);
    if (!rec || !rec.bytes) {
      say('Documento non trovato in archivio.', 'err');
      return;
    }
    st.doc = name;
    st.bytes = rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes);
    const { qs, targets } = await analizzaDocumento(st.bytes);
    st.sigTargets = targets;
    st.textFields = qs;
    if (!targets.length && !qs.length) {
      say('In questo PDF non risultano campi vuoti né spazi firma da concedere: serve un modulo AcroForm.', 'err');
      return;
    }
    costruisciChecklist(wrap, targets, qs);
  } catch (err) {
    say('Errore leggendo il PDF: ' + err.message, 'err');
  } finally {
    hideLoader();
  }
}

function fieldCheck(name, checked) {
  const label = document.createElement('label');
  label.className = 'inv-field';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.value = name;
  box.checked = checked;
  const span = document.createElement('span');
  span.textContent = name;
  label.appendChild(box);
  label.appendChild(span);
  return label;
}

/* ---------- invio ---------- */

/* Fase 3: lega la versione inviata alla pratica sul server V6, così la
 * controparte (col token del suo invito) vede la pratica e scrive le
 * richieste di modifica, e il certificato porta la riga pratica. Fail-open:
 * il server è il ponte, la fonte di verità resta la pratica in locale. */
async function bindPraticaServer(pdfSha256, doc, email) {
  const token = lucchettoToken();
  const pratica = await activePratica();
  if (!token || !pratica || !doc || !(doc.versioni || []).length) return;
  const v = doc.versioni[doc.versioni.length - 1];
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    await fetch(apiBase() + '/app/pratica/bind', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        pdfSha256,
        praticaId: pratica.id,
        docId: doc.id,
        versioneN: v.n,
        nome: doc.nome,
        email,
        stato: doc.stato
      }),
      signal: ctrl.signal
    });
  } catch (_) { /* il bind non deve mai bloccare l'invito */ } finally {
    clearTimeout(t);
  }
}

async function postInvite(token, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const res = await fetch(apiBase() + '/app/invite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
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

/* ---------- invio (motore condiviso) ---------- */

/* Motore unico d'invio: usato sia dalla card Invito ( wrapper sendInvito,
 * che legge i suoi input) sia dal wizard dell'hub V6 Sign. say(text, kind)
 * è la callback di stato del chiamante. Ritorna { ok, expiresAt, doc } o
 * { ok: false, message }. */
export async function inviaInvito({ docName, bytes, email, fields, days, note, company, requireIdentity, negoziazione, seq, signers, say }) {
  if (!bytes || !docName) {
    say('Scegli prima il documento dall\'archivio.', 'err');
    return { ok: false, message: 'documento mancante' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    say('Inserisci l\'email del firmatario.', 'err');
    return { ok: false, message: 'email mancante' };
  }
  if (!Array.isArray(fields) || !fields.length) {
    say('Concedi almeno un campo o una firma al firmatario.', 'err');
    return { ok: false, message: 'campi mancanti' };
  }
  const token = lucchettoToken();
  if (!token) {
    say('Sessione amministratore scaduta: ricarica l\'app e reinserisci il codice d\'accesso.', 'err');
    return { ok: false, message: 'sessione scaduta' };
  }
  const body = {
    email,
    pdfName: docName,
    pdfSha256: await sha256Hex(bytes),
    fields,
    days: parseInt(days, 10) || 5,
    pdfBase64: bytesToB64(bytes),
    note: note || '',
    company: (company || '').trim() || COMPANY_DEFAULT,
    requireIdentity: !!requireIdentity,
    /* Fase B: negoziazione pre-firma e routing ordinato multi-firmatario
     * (seq = posizione del firmatario, signers = totale atteso sul documento). */
    negoziazione: negoziazione !== false,
    seq: Math.max(parseInt(seq, 10) || 1, 1),
    signers: Math.max(parseInt(signers, 10) || parseInt(seq, 10) || 1, 1)
  };
  let r = await postInvite(token, body);
  if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
    showLoader('Accendo il server V6…');
    const awake = await wakeServer();
    hideLoader();
    if (awake) r = await postInvite(token, body);
  }
  if (!r.ok) {
    if (r.status === 401) {
      say('Sessione amministratore scaduta o non valida: ricarica l\'app e reinserisci il codice d\'accesso.', 'err');
    } else if (r.status === 429) {
      say('Troppi tentativi: riprova tra qualche minuto.', 'err');
    } else if (r.status === 503) {
      say('Il server non ha ancora SMTP/inviti configurati: imposta le variabili su Render (SMTP_*, APP_TOKEN_SECRET) e riprova.', 'err');
    } else {
      say('Invito non inviato (' + (r.status || 'rete') + ')' + (r.data && r.data.error ? ': ' + r.data.error : '') + '.', 'err');
    }
    return { ok: false, message: 'invito non inviato (' + (r.status || 'rete') + ')' };
  }
  const exp = r.data && r.data.expiresAt ? new Date(r.data.expiresAt).toLocaleString('it-IT') : '';
  /* Traccia l'invito nel Registro documenti: se il firmatario segnala che il
   * documento non era più disponibile (riavvio server) o l'invito è scaduto,
   * qui si vede subito quale riga rigenerare. */
  try {
    await regAdd({
      code: '',
      doc: '🔗 Invito firma — ' + docName,
      parti: email,
      emesso: new Date().toISOString().slice(0, 10),
      firmato: '',
      stato: 'Invito',
      collegato: '',
      hash: '',
      note: 'Validità ' + body.days + ' gg' + (exp ? ' · scade ' + exp : '') + ' · monouso (V6 Sign)'
    });
    renderRegistry();
  } catch (_) { /* il registro non deve mai bloccare l'invito */ }
  /* Pratiche: congela la versione del documento nella pratica attiva (hash del
   * PDF + dati al momento dell'invio) e salva i campi concessi al firmatario
   * (servirà a "Firma V6" per firmare solo gli spazi rimasti). Con la
   * contrattazione attiva il documento va in in_negoziazione. Fail-open. */
  let praticaInfo = '';
  let doc = null;
  try {
    doc = await registraInvito({
      nome: docName,
      sha256: body.pdfSha256,
      negoziazione: negoziazione !== false,
      email,
      concessi: fields
    });
    if (doc && doc.versioni) {
      const v = doc.versioni[doc.versioni.length - 1];
      praticaInfo = ' · 📁 ' + (state.praticaCode || 'pratica') + ' · versione ' + v.n + ' · ' + doc.stato.replace('_', ' ');
      await bindPraticaServer(body.pdfSha256, doc, email);
    }
  } catch (_) { /* la pratica non deve mai bloccare l'invito */ }
  say('✅ Invito inviato a ' + email + ' per “' + docName + '”' + praticaInfo + (exp ? ' · scade il ' + exp : '') + '. Il firmatario aprirà il link e firmerà dentro V6 Sign.', 'ok');
  return { ok: true, expiresAt: exp, doc };
}

export async function sendInvito() {
  hideStatus();
  const btn = $('btn-invito-send');
  btn.disabled = true;
  try {
    const chosen = [...document.querySelectorAll('#inv-fields input[type=checkbox]:checked')].map((c) => c.value);
    const negBox = $('inv-negoziazione');
    const r = await inviaInvito({
      docName: st.doc,
      bytes: st.bytes,
      email: $('inv-email').value.trim(),
      fields: chosen,
      days: $('inv-days').value,
      note: $('inv-note').value.trim(),
      company: $('inv-company').value.trim(),
      requireIdentity: !!(($('inv-identity') && !$('inv-identity').disabled && $('inv-identity').checked)),
      negoziazione: !(negBox && !negBox.checked),
      say
    });
    if (r.ok) {
      $('inv-email').value = '';
      $('inv-note').value = '';
      void refreshPraticaHint();
    }
  } finally {
    btn.disabled = false;
  }
}

function say(text, kind) { status($('inv-status'), text, kind); }

function hideStatus() { const el = $('inv-status'); if (el) el.className = 'status hidden'; }

/* ---------- pratiche (fase 1: dataset + prefill) ---------- */

/* Selettore della pratica attiva nella card Invito: attivandola, il Compilatore
 * precompila da solo i dati del cliente nei nuovi documenti. La creazione parte
 * dal cliente scelto per l'invito (email in anagrafica) o dal cliente corrente
 * del Profilo. */

async function refreshPraticaHint() {
  const hint = $('inv-pratica-hint');
  if (!hint) return;
  const act = await activePratica();
  if (!act) {
    hint.textContent = 'Senza pratica il precompilato usa solo i tuoi dati. Attivane una per portare nei documenti anche i dati del cliente (ragione sociale, P.IVA, sede).';
    return;
  }
  const d = await datasetOf(act);
  const parts = [d.azienda.ragioneSociale, d.azienda.piva ? 'P.IVA ' + d.azienda.piva : '', d.azienda.sede].filter(Boolean);
  const filone = act.filoneAttivo
    ? ' · 🔗 filone ' + act.filoneAttivo + ' (i prossimi documenti lo continuano)'
    : ' · 🔗 il prossimo documento aprià un filone nuovo';
  const docs = Array.isArray(act.documenti) ? act.documenti : [];
  const docsInfo = docs.length
    ? ' · 📄 ' + docs.map((dd) => dd.nome + ' (' + (dd.stato || 'bozza') + (dd.versioni && dd.versioni.length > 1 ? ' · v' + dd.versioni.length : '') + ')').join(', ')
    : '';
  hint.textContent = '📁 Pratica attiva: ' + (act.codice ? act.codice + ' · ' : '') + act.titolo + (parts.length ? ' — ' + parts.join(' · ') : '') + filone + docsInfo + '. I documenti compilati prenderanno questi dati da soli e finiranno nel registro con 📁 ' + (act.codice || 'pratica') + '.';
}

export async function renderPratiche() {
  const sel = $('inv-pratica');
  if (!sel) return;
  const [rows, act] = await Promise.all([listPratiche(), activeId()]);
  sel.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '— nessuna pratica attiva —';
  sel.appendChild(none);
  for (const p of rows) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = (p.codice ? p.codice + ' · ' : '') + p.titolo;
    sel.appendChild(o);
  }
  sel.value = act || '';
  await renderFiloni(act);
  await refreshPraticaHint();
}

/* Selettore del filone in corso: i filoni della pratica + la scelta di aprirne
 * uno nuovo col prossimo documento (il 400 per un secondo lavoro, per es.). */
export async function renderFiloni(praticaId) {
  const sel = $('inv-filone');
  if (!sel) return;
  const act = praticaId ? (await listPratiche()).find((p) => p.id === praticaId) : null;
  sel.disabled = !act;
  sel.innerHTML = '';
  const filoni = act && Array.isArray(act.filoni) ? act.filoni : [];
  if (act) {
    for (const f of filoni) {
      const o = document.createElement('option');
      o.value = f;
      o.textContent = '🔗 ' + f + ' (continua)';
      sel.appendChild(o);
    }
    const nuovo = document.createElement('option');
    nuovo.value = '__nuovo__';
    nuovo.textContent = '🆕 Nuovo filone al prossimo documento';
    sel.appendChild(nuovo);
    sel.value = act.filoneAttivo || '__nuovo__';
  } else {
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '— attiva una pratica —';
    sel.appendChild(none);
  }
}

export async function onFiloneChange() {
  const v = $('inv-filone').value;
  await setFiloneAttivo(v === '__nuovo__' ? '' : v);
  await renderFiloni(await activeId());
  await refreshPraticaHint();
}

export async function onPraticaChange() {
  await setActive($('inv-pratica').value || '');
  await renderFiloni(await activeId());
  await refreshPraticaHint();
}

export async function onPraticaNew() {
  const email = $('inv-email').value.trim().toLowerCase();
  const parties = await partAll();
  let party = email ? parties.find((p) => (p.email || '').toLowerCase() === email) : null;
  if (!party) {
    party = parties.find((p) => p.kind === 'cliente');
  }
  if (!party) {
    say('Per aprire una pratica serve un cliente in anagrafica (Profilo → clienti).', 'err');
    return;
  }
  const rec = await createPratica(party);
  await setActive(rec.id);
  await renderPratiche();
  say('📁 Pratica ' + rec.codice + ' aperta per ' + party.name + ': ora è attiva, i documenti compilati prenderanno i suoi dati da soli.', 'ok');
}

export async function onPraticaDelete() {
  const id = $('inv-pratica').value;
  if (!id) {
    say('Nessuna pratica selezionata.', 'err');
    return;
  }
  await deletePratica(id);
  await renderPratiche();
  say('Pratica eliminata.', 'ok');
}
