/* PWA V6 — Hub V6 Sign: console di amministrazione delle firme.
 * Tre aree: panoramica pratiche (il ciclo di vita di ogni documento),
 * nuova sequenza guidata (pratica → azienda → primo documento → invito) e
 * la card "Invito alla firma" (spostata qui dalla Libreria, stesso motore).
 * Include l'azione "Firma V6": la firma dell'amministrazione va apposta
 * SULLA VERSIONE FINALE approvata, mai su una bozza in negoziazione —
 * firmare prima della contrattazione significherebbe firmare un testo
 * che può ancora cambiare. */

import { $, loadPdfLib, loadSignaturePad, sha256Hex, showLoader, hideLoader, status } from './core.js';
import { archiveAll, archivePut, dbAll, partAdd, partAll } from './db.js';
import { activeId, createPratica, listPratiche, registraFirmaV6, setActive } from './pratiche.js';
import { analizzaDocumento, costruisciChecklist, inviaInvito, renderInvito } from './inviti.js';
import { openNegoziazione } from './negoziazione.js';
import { trimSignatureDataUrl } from './compilatore.js';

/* Stato della firma V6 in corso (documento scelto dalla panoramica). */
const fv = { praticaId: null, docId: null, nome: '', bytes: null, targets: [], pad: null };

/* ---------- panoramica pratiche ---------- */

function statoBadge(stato) {
  const b = document.createElement('span');
  b.className = 'neg-badge neg-stato-' + (stato || 'bozza');
  b.textContent = (stato || 'bozza').replace('_', ' ');
  return b;
}

export async function renderSignHub() {
  await renderPratichePanoramica();
  await renderWizParties();
  await renderWizDocs();
  void renderInvito();
}

async function renderPratichePanoramica() {
  const wrap = $('sign-pratiche');
  if (!wrap) return;
  wrap.innerHTML = '';
  const [rows, attiva] = await Promise.all([listPratiche(), activeId()]);
  if (!rows.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Nessuna pratica: creane una con la sequenza guidata qui sotto (pratica → azienda → documento → invito).';
    wrap.appendChild(p);
    return;
  }
  for (const p of rows.slice().sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))) {
    wrap.appendChild(praticaCard(p, p.id === attiva));
  }
}

function praticaCard(p, attiva) {
  const card = document.createElement('div');
  card.className = 'hub-pratica';
  const head = document.createElement('div');
  head.className = 'hub-pratica-head';
  const title = document.createElement('b');
  title.textContent = '📁 ' + (p.codice ? p.codice + ' · ' : '') + p.titolo;
  head.appendChild(title);
  if (attiva) {
    const badge = document.createElement('span');
    badge.className = 'neg-badge neg-badge-ok';
    badge.textContent = 'attiva';
    head.appendChild(badge);
  } else {
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.textContent = 'Rendi attiva';
    btn.addEventListener('click', async () => {
      await setActive(p.id);
      await renderSignHub();
      sayHub('📁 Pratica ' + (p.codice || p.titolo) + ' attiva: i prossimi inviti finiranno qui.', 'ok');
    });
    head.appendChild(btn);
  }
  card.appendChild(head);
  const sub = document.createElement('p');
  sub.className = 'hint';
  sub.textContent = (p.cliente && p.cliente.name ? p.cliente.name : '') + (p.filoneAttivo ? ' · 🔗 filone ' + p.filoneAttivo : '');
  card.appendChild(sub);
  const docs = Array.isArray(p.documenti) ? p.documenti : [];
  if (!docs.length) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = 'Nessun documento inviato: usa la sequenza guidata o la card Invito alla firma.';
    card.appendChild(empty);
  }
  for (const d of docs) {
    card.appendChild(docRow(p, d));
  }
  return card;
}

function docRow(p, d) {
  const row = document.createElement('div');
  row.className = 'hub-doc';
  const info = document.createElement('div');
  info.className = 'hub-doc-info';
  const name = document.createElement('span');
  name.className = 'hub-doc-nome';
  name.textContent = d.nome;
  info.appendChild(name);
  info.appendChild(statoBadge(d.stato));
  if (d.firmatoV6) {
    const f = document.createElement('span');
    f.className = 'neg-badge neg-badge-ok';
    f.textContent = 'firmata V6';
    info.appendChild(f);
  }
  const aperte = (d.commenti || []).filter((c) => !c.risolta).length;
  if (aperte) {
    const q = document.createElement('span');
    q.className = 'neg-badge';
    q.textContent = '💬 ' + aperte + ' richieste aperte';
    info.appendChild(q);
  }
  const vers = (d.versioni || []).length;
  if (vers) {
    const v = document.createElement('span');
    v.className = 'hint';
    v.textContent = ' · v' + vers;
    info.appendChild(v);
  }
  row.appendChild(info);
  const azioni = document.createElement('div');
  azioni.className = 'row';
  const neg = document.createElement('button');
  neg.className = 'btn';
  neg.textContent = '⚖️ Negozia';
  neg.addEventListener('click', async () => {
    await setActive(p.id);
    await openNegoziazione(d.id);
  });
  azioni.appendChild(neg);
  if (d.stato === 'in_firma' && !d.firmatoV6) {
    const firma = document.createElement('button');
    firma.className = 'btn btn-primary';
    firma.textContent = '✍️ Firma V6';
    firma.addEventListener('click', () => apriFirmaV6(p, d));
    azioni.appendChild(firma);
  }
  row.appendChild(azioni);
  return row;
}

/* ---------- sequenza guidata: pratica → azienda → documento → invito ---------- */

async function renderWizParties() {
  const sel = $('wiz-party');
  if (!sel) return;
  const parties = await partAll();
  sel.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '— scegli il cliente —';
  sel.appendChild(none);
  for (const p of parties.filter((x) => x.kind === 'cliente').sort((a, b) => a.name.localeCompare(b.name))) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name + (p.email ? ' · ' + p.email : '');
    sel.appendChild(o);
  }
  void refreshWizEmail();
}

/* Prefill dell'email del firmatario dal cliente scelto (se ha un'email in
 * anagrafica): nel wizard l'email si sceglie con la pratica, non a mano. */
async function refreshWizEmail() {
  const sel = $('wiz-party');
  const email = $('wiz-email');
  if (!sel || !email) return;
  const box = $('wiz-nuova');
  if (box && box.checked) return;
  if (!sel.value) return;
  const p = (await partAll()).find((x) => x.id === sel.value);
  if (p && p.email) email.value = p.email;
}

export function onWizPartyChange() {
  void refreshWizEmail();
}

export function onWizNuovaToggle() {
  const box = $('wiz-nuova');
  const sel = $('wiz-party');
  const nuova = $('wiz-nuova-fields');
  if (!box || !sel || !nuova) return;
  nuova.classList.toggle('hidden', !box.checked);
  sel.disabled = box.checked;
}

export async function onWizPratica() {
  const box = $('wiz-nuova');
  let party = null;
  if (box && box.checked) {
    const name = $('wiz-nuova-nome').value.trim();
    const email = $('wiz-nuova-email').value.trim();
    if (!name) { sayHub('Inserisci la ragione sociale della nuova azienda.', 'err'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { sayHub('Inserisci un email valida per la nuova azienda.', 'err'); return; }
    party = {
      id: 'pt-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      kind: 'cliente',
      name,
      email,
      piva: $('wiz-nuova-piva').value.trim(),
      createdAt: new Date().toISOString()
    };
    await partAdd(party);
  } else {
    const sel = $('wiz-party');
    party = (await partAll()).find((x) => x.id === sel.value);
    if (!party) { sayHub('Scegli il cliente (o crea una nuova azienda).', 'err'); return; }
  }
  showLoader('Apro la pratica…');
  try {
    const rec = await createPratica(party);
    await setActive(rec.id);
    if (!$('wiz-email').value.trim()) $('wiz-email').value = party.email || '';
    sayHub('📁 Pratica ' + rec.codice + ' aperta per ' + party.name + ' e attiva: scegli (o compila) il primo documento.', 'ok');
    await renderSignHub();
  } finally {
    hideLoader();
  }
}

async function renderWizDocs() {
  const sel = $('wiz-doc');
  if (!sel) return;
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
    opt.textContent = r.name + (r.ts ? ' · ' + new Date(r.ts).toLocaleDateString('it-IT') : '');
    sel.appendChild(opt);
  }
  if (current) sel.value = current;
}

export async function onWizDocChange() {
  const wrap = $('wiz-fields');
  wrap.innerHTML = '';
  wrap.classList.add('hidden');
  const name = $('wiz-doc').value;
  if (!name) return;
  showLoader('Leggo il documento…');
  try {
    const rec = (await archiveAll()).find((r) => r.name === name);
    if (!rec || !rec.bytes) {
      sayHub('Documento non trovato in archivio.', 'err');
      return;
    }
    const bytes = rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes);
    const { qs, targets } = await analizzaDocumento(bytes);
    if (!targets.length && !qs.length) {
      sayHub('In questo PDF non risultano campi vuoti né spazi firma da concedere: serve un modulo AcroForm.', 'err');
      return;
    }
    costruisciChecklist(wrap, targets, qs);
  } catch (err) {
    sayHub('Errore leggendo il PDF: ' + err.message, 'err');
  } finally {
    hideLoader();
  }
}

export async function sendWizInvito() {
  const stEl = $('wiz-status');
  const btn = $('btn-wiz-send');
  const say = (text, kind) => status(stEl, text, kind);
  btn.disabled = true;
  try {
    const chosen = [...document.querySelectorAll('#wiz-fields input[type=checkbox]:checked')].map((c) => c.value);
    const rec = (await archiveAll()).find((r) => r.name === $('wiz-doc').value);
    if (!rec || !rec.bytes) { say('Scegli prima il documento dall\'archivio.', 'err'); return; }
    const r = await inviaInvito({
      docName: rec.name,
      bytes: rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes),
      email: $('wiz-email').value.trim(),
      fields: chosen,
      days: $('wiz-days').value,
      note: $('wiz-note').value.trim(),
      company: $('wiz-company').value.trim(),
      requireIdentity: false,
      negoziazione: $('wiz-negoziazione').checked,
      seq: $('wiz-seq').value,
      signers: $('wiz-signers').value,
      say
    });
    if (r.ok) {
      /* Reset del wizard dopo l'invio riuscito: senza reset documento e campi
       * concessi restano selezionati e un secondo click su Invio rinvierebbe
       * un invito duplicato allo stesso firmatario. */
      $('wiz-doc').value = '';
      await onWizDocChange();
      $('wiz-email').value = '';
      $('wiz-note').value = '';
      await renderPratichePanoramica();
    }
  } finally {
    btn.disabled = false;
  }
}

/* ---------- firma V6 (sulla versione finale approvata) ---------- */

export async function apriFirmaV6(pratica, doc) {
  const card = $('card-firma-v6');
  card.classList.remove('hidden');
  fv.praticaId = pratica.id;
  fv.docId = doc.id;
  fv.nome = doc.nome;
  fv.bytes = null;
  fv.targets = [];
  status($('fv-status'), 'Carico il documento…', 'info');
  const rec = (await archiveAll()).find((r) => r.name === doc.nome);
  if (!rec || !rec.bytes) {
    status($('fv-status'), 'Il PDF non è più in archivio: ricompilalo (stesso nome) e riprova.', 'err');
    return;
  }
  fv.bytes = rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes);
  const { targets } = await analizzaDocumento(fv.bytes);
  const concessi = new Set(doc.concessi || []);
  fv.targets = targets.filter((t, i, arr) => arr.findIndex((x) => x.name === t.name) === i && !concessi.has(t.name));
  const list = $('fv-targets');
  list.innerHTML = '';
  if (!fv.targets.length) {
    status($('fv-status'), 'Nessuno spazio firma per V6: i target rilevati sono tutti concessi al firmatario.', 'err');
    return;
  }
  const p = document.createElement('p');
  p.className = 'hint';
  p.textContent = 'Spazi firma di V6 in questo documento: ' + fv.targets.map((t) => t.name).join(', ');
  list.appendChild(p);
  await initFvPad();
  status($('fv-status'), 'Firma nel riquadro (o usa la firma salvata) e applica: la firma andrà sulla versione finale.', 'info');
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function initFvPad() {
  await loadSignaturePad();
  const canvas = $('fv-canvas');
  const ratio = Math.max(window.devicePixelRatio || 1, 1);
  const width = canvas.offsetWidth || canvas.parentElement.clientWidth - 40;
  const height = 200;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  canvas.style.height = height + 'px';
  canvas.getContext('2d').scale(ratio, ratio);
  if (fv.pad) fv.pad.off();
  fv.pad = new window.SignaturePad(canvas, { penColor: '#1c1c4e', minWidth: 1.1 });
  const rec = (await dbAll()).find((r) => r.name === '__signature__');
  if (rec) {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min((width * 0.6) / img.width, (height * 0.7) / img.height, 1);
      canvas.getContext('2d').drawImage(img, 10, 10, img.width * scale, img.height * scale);
    };
    img.src = URL.createObjectURL(new Blob([rec.bytes], { type: 'image/png' }));
  }
}

export function pulisciFirmaV6() {
  if (fv.pad) fv.pad.clear();
}

export async function applicaFirmaV6() {
  const stEl = $('fv-status');
  if (!fv.pad || fv.pad.isEmpty()) {
    status(stEl, 'Disegna la firma prima di applicare, oppure usa quella salvata.', 'err');
    return;
  }
  showLoader('Applico la firma V6…');
  try {
    const dataUrl = await trimSignatureDataUrl(fv.pad.toDataURL('image/png'));
    const bin = atob(dataUrl.split(',')[1]);
    const sigBytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    await loadPdfLib();
    const doc = await window.PDFLib.PDFDocument.load(fv.bytes, { ignoreEncryption: true });
    const img = await doc.embedPng(sigBytes);
    for (const t of fv.targets) {
      const page = doc.getPages()[t.pageIndex];
      if (!page) continue;
      const pad = Math.max(Math.min(t.rect.width, t.rect.height) * 0.06, 1);
      page.drawImage(img, {
        x: t.rect.x + pad,
        y: t.rect.y + pad,
        width: Math.max(t.rect.width - pad * 2, 1),
        height: Math.max(t.rect.height - pad * 2, 1)
      });
    }
    const bytes = await doc.save();
    const hash = await sha256Hex(bytes);
    const rec = (await archiveAll()).find((r) => r.name === fv.nome);
    if (rec) {
      rec.bytes = bytes;
      rec.ts = Date.now();
      await archivePut(rec);
    }
    const docAgg = await registraFirmaV6(fv.praticaId, fv.docId, hash);
    $('card-firma-v6').classList.add('hidden');
    sayHub('✍️ Firma V6 applicata a "' + fv.nome + '"' + (docAgg ? ' · versione ' + docAgg.versioni.length + ' congelata' : '') + '. Ora reinvita la controparte col nuovo invito per far firmare la versione finale.', 'ok');
    fv.pad = null;
    await renderPratichePanoramica();
  } catch (err) {
    status(stEl, 'Firma non applicata: ' + err.message, 'err');
  } finally {
    hideLoader();
  }
}

/* ---------- status ---------- */

function sayHub(text, kind) { status($('sign-hub-status'), text, kind); }
