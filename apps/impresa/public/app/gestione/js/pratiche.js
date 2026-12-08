/* PWA V6 — Pratiche: dossier documentale per cliente
 * Fase 1 (dataset + prefill): una pratica raggruppa i documenti di un progetto
 * per una azienda specifica (es. Formanext: NDA -> contratto quadro -> schede);
 * il dataset unisce i dati V6 (Profilo) e quelli del cliente (Anagrafica) e il
 * Compilatore precompila da solo ragione sociale, P.IVA e sede del cliente.
 * Fase 2 (versioni + contrattazione): ogni invio registra nella pratica una
 * versione immutabile del documento (hash SHA-256 del PDF, snapshot dei dati
 * al momento dell'invio). Con la contrattazione attiva il documento va in
 * in_negoziazione: le richieste della controparte (commenti) lo riportano in
 * negoziazione a ogni nuovo giro, finche' V6 non lo approva per la firma.
 * Fonte di verita' resta IndexedDB; nessuna persistenza lato server in fase 2.
 * Schema completo in docs/FASE-PRATICHE.md. */

import { state } from './core.js';
import { coGet, coPut, ctrGet, ctrPut, partAll, praAll, praDelete, praPut } from './db.js';
import { profileGet } from './profile.js';

const ACTIVE_KEY = 'pratica-attiva';
const CODE_CTR_KEY = 'pratica-codice';

/* Codice esterno della pratica: PRAT-<anno>-<n> progressivo (contatore propio,
 * separato dai contatori per serie del registro V6-<SERIE>-<ANNO>-<n>). */
async function nextPraticaCode() {
  const ctr = (await ctrGet(CODE_CTR_KEY)) || { key: CODE_CTR_KEY, last: 0 };
  const n = (ctr.last || 0) + 1;
  await ctrPut({ ...ctr, key: CODE_CTR_KEY, last: n });
  return 'PRAT-' + new Date().getFullYear() + '-' + String(n).padStart(3, '0');
}

/* ---------- store ---------- */

async function listPratiche() {
  return (await praAll()).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

async function createPratica(party, titolo) {
  const id = 'pr-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const rec = {
    id,
    codice: await nextPraticaCode(),
    titolo: titolo || party.name,
    partyId: party.id,
    cliente: { name: party.name, piva: party.piva || '', email: party.email || '', address: party.address || '' },
    stato: 'attiva',
    documenti: [],
    createdAt: new Date().toISOString()
  };
  await praPut(rec);
  return rec;
}

async function deletePratica(id) {
  await praDelete(id);
  if ((await activeId()) === id) await setActive('');
}

async function activeId() {
  const rec = await coGet(ACTIVE_KEY);
  return (rec && rec.value) || '';
}

async function activePratica() {
  const id = await activeId();
  if (!id) return null;
  return (await praAll()).find((p) => p.id === id) || null;
}

async function setActive(id) {
  await coPut({ key: ACTIVE_KEY, value: id || '' });
  await refreshGuesses();
}

/* ---------- dataset ---------- */

async function datasetOf(pratica) {
  const prof = await profileGet();
  const party = pratica && pratica.partyId != null ? (await partAll()).find((p) => p.id === pratica.partyId) : null;
  const cliente = party
    ? { ragioneSociale: party.name || '', piva: party.piva || '', sede: party.address || '', email: party.email || '' }
    : pratica && pratica.cliente
      ? { ragioneSociale: pratica.cliente.name || '', piva: pratica.cliente.piva || '', sede: pratica.cliente.address || '', email: pratica.cliente.email || '' }
      : { ragioneSociale: '', piva: '', sede: '', email: '' };
  return {
    v6: {
      ragioneSociale: prof.company || '',
      piva: prof.piva || '',
      sede: prof.address || '',
      email: prof.email || '',
      telefono: prof.phone || ''
    },
    azienda: cliente
  };
}

/* ---------- prefill (letto da core.extractQuestions, sincrono) ---------- */

/* Regole in ordine di priorita': le chiavi specifiche V6 prima di quelle
 * generiche, perche' il match e' per inclusione sul nome del campo. Nota: la
 * normalizzazione del label toglie le cifre, quindi "V6" nei nomi dei campi
 * diventa solo "v": le chiavi specifiche finiscono con la "v" finale. */
const GUESS_RULES = [
  { key: 'ragionesocialev', get: (d) => d.v6.ragioneSociale },
  { key: 'ragionesocialeemittente', get: (d) => d.v6.ragioneSociale },
  { key: 'partitaivav', get: (d) => d.v6.piva },
  { key: 'pivav', get: (d) => d.v6.piva },
  { key: 'sedelegalev', get: (d) => d.v6.sede },
  { key: 'ragionesociale', get: (d) => d.azienda.ragioneSociale },
  { key: 'nomeazienda', get: (d) => d.azienda.ragioneSociale },
  { key: 'partitaiva', get: (d) => d.azienda.piva },
  { key: 'piva', get: (d) => d.azienda.piva },
  { key: 'sedelegale', get: (d) => d.azienda.sede },
  { key: 'sede', get: (d) => d.azienda.sede },
  { key: 'emailazienda', get: (d) => d.azienda.email },
  { key: 'emailcliente', get: (d) => d.azienda.email }
];

async function refreshGuesses() {
  const pratica = await activePratica();
  state.praticaCode = (pratica && pratica.codice) || '';
  state.praticaFilone = (pratica && pratica.filoneAttivo) || '';
  if (!pratica) { state.praticaGuesses = []; return; }
  const d = await datasetOf(pratica);
  state.praticaGuesses = GUESS_RULES
    .map((r) => ({ key: r.key, value: r.get(d) || '' }))
    .filter((g) => g.value);
}

/* Lega un filone (codice base del registro) alla pratica attiva: il primo
 * documento compilato con la pratica attiva apre il filone, i successivi lo
 * continuano con i suffissi /A. Senza pratica attiva e' un no-op. */
async function attachFilone(code) {
  const pratica = await activePratica();
  if (!pratica || !code) return;
  const filoni = Array.isArray(pratica.filoni) ? pratica.filoni.slice() : [];
  if (!filoni.includes(code)) filoni.push(code);
  pratica.filoni = filoni;
  pratica.filoneAttivo = code;
  await praPut(pratica);
  state.praticaFilone = code;
}

/* Sceglie il filone in corso della pratica attiva: un codice esistente
 * (i prossimi documenti lo continuano) o '' (il prossimo documento apre un
 * filone nuovo). Persistito sulla pratica, cosi' la scelta resta al reload. */
async function setFiloneAttivo(code) {
  const pratica = await activePratica();
  if (!pratica) return;
  pratica.filoneAttivo = code || '';
  await praPut(pratica);
  await refreshGuesses();
}

/* ---------- fase 2: versioni, stati, contrattazione ---------- */

const STATI_DOC = ['bozza', 'in_negoziazione', 'approvato', 'in_firma', 'firmato'];

/* Registra un invio nella pratica attiva: la prima volta crea il documento
 * della pratica, poi aggiunge una versione immutabile (hash del PDF al momento
 * dell'invio, email del firmatario, snapshot dei dati con cui e' stato
 * compilato). Il dataset e' vivo finche' si compila: qui si congela.
 * Con la contrattazione disattivata (flag a livello di documento) il documento
 * salta la negoziazione e va dritto in_firma. */
async function registraInvito({ nome, sha256, negoziazione, email, dati, concessi }) {
  const pratica = await activePratica();
  if (!pratica || !sha256) return null;
  const documenti = Array.isArray(pratica.documenti) ? pratica.documenti : [];
  let doc = documenti.find((d) => d.nome === nome);
  if (!doc) {
    doc = {
      id: 'pd-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      nome,
      negoziazione: negoziazione !== false,
      stato: 'bozza',
      versioni: [],
      commenti: [],
      concessi: [],
      firmatoV6: false,
      createdAt: new Date().toISOString()
    };
    documenti.push(doc);
  }
  doc.versioni = Array.isArray(doc.versioni) ? doc.versioni : [];
  doc.versioni.push({
    n: doc.versioni.length + 1,
    pdfSha256: sha256,
    email: email || '',
    dati: dati || null,
    createdAt: new Date().toISOString(),
    origine: doc.versioni.length ? 'modifica-v6' : 'creazione'
  });
  /* I campi concessi all'ultima versione vincono: "Firma V6" firmerà solo
   * gli spazi NON concessi (quelli che spettano all'amministrazione). */
  if (Array.isArray(concessi)) doc.concessi = concessi;
  doc.stato = doc.negoziazione === false ? 'in_firma' : 'in_negoziazione';
  pratica.documenti = documenti;
  await praPut(pratica);
  return doc;
}

/* Registra la firma dell'amministrazione ("Firma V6") su una versione del
 * documento: nuova versione immutabile con origine 'firma-v6'. La firma va
 * apposta solo sulla versione finale approvata, mai su bozze in negoziazione.
 * Prende la pratica per id (l'azione parte dalla panoramica dell'hub, anche
 * su pratiche non attive). */
async function registraFirmaV6(praticaId, docId, sha256) {
  const pratica = (await praAll()).find((p) => p.id === praticaId);
  if (!pratica || !sha256) return null;
  const doc = (pratica.documenti || []).find((d) => d.id === docId);
  if (!doc) return null;
  doc.versioni = Array.isArray(doc.versioni) ? doc.versioni : [];
  doc.versioni.push({
    n: doc.versioni.length + 1,
    pdfSha256: sha256,
    email: '',
    dati: null,
    createdAt: new Date().toISOString(),
    origine: 'firma-v6'
  });
  doc.firmatoV6 = true;
  doc.stato = 'in_firma';
  await praPut(pratica);
  return doc;
}

/* Commento su un documento (V6 o controparte), eventualmente ancorato a un
 * punto del PDF (pag 1-based, x/y come frazioni 0..1 della pagina: le
 * percentuali sopravvivono a zoom e resize del viewer). Una richiesta di
 * modifica della controparte su un documento in firma riporta la negoziazione
 * in moto (torna in_negoziazione), cosi' il ciclo versione -> richiesta ->
 * nuova versione e' tracciato dentro la pratica. */
async function commenta(docId, { autore, testo, richiesta, pag, x, y }) {
  const pratica = await activePratica();
  if (!pratica) return null;
  const doc = (pratica.documenti || []).find((d) => d.id === docId);
  if (!doc) return null;
  doc.commenti = Array.isArray(doc.commenti) ? doc.commenti : [];
  const cm = {
    id: 'cm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    autore: autore === 'controparte' ? 'controparte' : 'v6',
    testo: testo || '',
    richiesta: richiesta || 'annotazione',
    pag: Number.isFinite(pag) && pag > 0 ? pag : null,
    x: Number.isFinite(x) && x >= 0 && x <= 1 ? x : null,
    y: Number.isFinite(y) && y >= 0 && y <= 1 ? y : null,
    versione: (doc.versioni || []).length,
    risolta: false,
    risoltaIn: 0,
    risposte: [],
    createdAt: new Date().toISOString()
  };
  doc.commenti.push(cm);
  if (autore === 'controparte' && doc.stato === 'in_firma' && doc.negoziazione !== false) {
    doc.stato = 'in_negoziazione';
  }
  await praPut(pratica);
  return cm;
}

/* Risposta nel thread di una richiesta (V6 o controparte). */
async function rispondiCommento(docId, commentoId, { autore, testo }) {
  const pratica = await activePratica();
  if (!pratica) return null;
  const doc = (pratica.documenti || []).find((d) => d.id === docId);
  if (!doc) return null;
  const cm = (doc.commenti || []).find((c) => c.id === commentoId);
  if (!cm) return null;
  cm.risposte = Array.isArray(cm.risposte) ? cm.risposte : [];
  cm.risposte.push({
    autore: autore === 'controparte' ? 'controparte' : 'v6',
    testo: testo || '',
    versione: (doc.versioni || []).length,
    createdAt: new Date().toISOString()
  });
  await praPut(pratica);
  return cm;
}

/* Chiude la richiesta: resta nel thread con la versione che l'ha risolta
 * (di regola quella appena caricata dopo la modifica). */
async function risolviCommento(docId, commentoId) {
  const pratica = await activePratica();
  if (!pratica) return null;
  const doc = (pratica.documenti || []).find((d) => d.id === docId);
  if (!doc) return null;
  const cm = (doc.commenti || []).find((c) => c.id === commentoId);
  if (!cm) return null;
  cm.risolta = true;
  cm.risoltaIn = (doc.versioni || []).length;
  await praPut(pratica);
  return cm;
}

/* Importa i commenti arrivati dal server V6 (richieste della controparte
 * scritte in V6 Sign col token del loro invito): li fonde nel thread locale
 * senza duplicare quelli gia' presenti (match per id 'pc-...'). Con la
 * contrattazione attiva una richiesta della controparte su un documento in
 * firma lo riporta in negoziazione, come per i commenti locali. La fonte di
 * verita' resta la pratica: una volta importati, i commenti vivono qui. */
async function importaCommenti(docId, lista) {
  const pratica = await activePratica();
  if (!pratica || !Array.isArray(lista) || !lista.length) return 0;
  const doc = (pratica.documenti || []).find((d) => d.id === docId);
  if (!doc) return 0;
  doc.commenti = Array.isArray(doc.commenti) ? doc.commenti : [];
  const noti = new Set(doc.commenti.map((c) => c.id));
  let aggiunti = 0;
  for (const cm of lista) {
    if (!cm || !cm.id || !String(cm.testo || '').trim() || noti.has(cm.id)) continue;
    doc.commenti.push({
      id: String(cm.id).slice(0, 60),
      autore: cm.autore === 'v6' ? 'v6' : 'controparte',
      testo: String(cm.testo || '').slice(0, 1000),
      richiesta: ['modifica', 'aggiunta', 'sistemazione', 'annotazione'].includes(cm.richiesta) ? cm.richiesta : 'annotazione',
      email: cm.email || '',
      pag: null,
      x: null,
      y: null,
      versione: Number.isInteger(cm.versione) && cm.versione >= 1 ? cm.versione : (doc.versioni || []).length,
      risolta: false,
      risoltaIn: 0,
      risposte: [],
      createdAt: cm.at || new Date().toISOString()
    });
    noti.add(cm.id);
    aggiunti++;
  }
  if (aggiunti) {
    if (doc.stato === 'in_firma' && doc.negoziazione !== false) doc.stato = 'in_negoziazione';
    await praPut(pratica);
  }
  return aggiunti;
}

/* Cambia stato a un documento della pratica attiva, validato sui soli stati
 * del ciclo di vita (il passaggio chiave e' approvato -> in_firma: e' la
 * decisione di V6 che chiude la negoziazione). */
async function cambiaStatoDoc(docId, stato) {
  if (!STATI_DOC.includes(stato)) throw new Error('Stato non valido: ' + stato);
  const pratica = await activePratica();
  if (!pratica) return null;
  const doc = (pratica.documenti || []).find((d) => d.id === docId);
  if (!doc) return null;
  doc.stato = stato;
  await praPut(pratica);
  return doc;
}

/* Documenti della pratica attiva (per la futura schermata di negoziazione). */
async function documentiPratica() {
  const pratica = await activePratica();
  return pratica && Array.isArray(pratica.documenti) ? pratica.documenti : [];
}

export { ACTIVE_KEY, STATI_DOC, activeId, activePratica, attachFilone, cambiaStatoDoc, commenta, createPratica, datasetOf, deletePratica, documentiPratica, importaCommenti, listPratiche, nextPraticaCode, registraFirmaV6, registraInvito, risolviCommento, rispondiCommento, refreshGuesses, setActive, setFiloneAttivo };
