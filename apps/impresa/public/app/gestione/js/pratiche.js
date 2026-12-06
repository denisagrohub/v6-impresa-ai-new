/* PWA V6 — Pratiche: dossier documentale per cliente (fase 1: dataset + prefill)
 * Una pratica raggruppa i documenti di un progetto per una azienda specifica
 * (es. Formanext: NDA -> contratto quadro -> schede). Il dataset della pratica
 * unisce i dati V6 (Profilo) e quelli del cliente (Anagrafica): quando la
 * pratica e' attiva, il Compilatore precompila da solo ragione sociale, P.IVA
 * e sede del cliente nei nuovi documenti, senza ricompilarli a ogni invio.
 * Fonte di verita' resta IndexedDB; nessuna persistenza lato server in fase 1.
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

export { ACTIVE_KEY, activeId, activePratica, attachFilone, createPratica, datasetOf, deletePratica, listPratiche, nextPraticaCode, refreshGuesses, setActive, setFiloneAttivo };
