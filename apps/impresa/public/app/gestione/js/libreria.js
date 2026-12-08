/* PWA V6 — Libreria Moduli & Registro Documenti V6
 * Catalogo dei moduli ufficiali (cartella Drive "Documenti V6"), contatore
 * progressivo delle pratiche (V6-<SERIE>-<ANNO>-<PRATICA>) e registro
 * documenti gestito dall'app, allineato al Registro_Documenti_V6_interno.xlsx.
 */

import { $, state, status } from './core.js';
import { attachFilone } from './pratiche.js';
import { ctrGet, ctrPut, regAdd, regAll, regDelete } from './db.js';

/* ---------- catalogo moduli (fonte: cartella Drive, dicembre 2026) ---------- */

export const MODULI = [
  { id: 'nda-ncnd', nome: 'Accordo NDA + NCND (riservatezza e divieto di scavalco)', serie: 'NC', categoria: 'Riservatezza', file: 'Accordo_NDA_NCND_V6_Impresa_compilabile.pdf', acroform: true },
  { id: 'adesione-nda', nome: 'Modulo di Adesione NDA/NCND (un modulo per aderente: /A1, /A2…)', serie: 'NC', categoria: 'Riservatezza', file: 'Modulo_di_Adesione_NDA_NCND_V6_Impresa_compilabile.pdf', acroform: true },
  { id: 'nda-data-room', nome: 'NDA Accesso Data Room', serie: 'NC', categoria: 'Riservatezza', file: 'NDA_Accesso_Data_Room_V6_Impresa_compilabile.pdf', acroform: true },
  { id: 'nda-singolo', nome: 'Accordo di riservatezza (NDA)', serie: 'NC', categoria: 'Riservatezza', file: 'Accordo_di_riservatezza_NDA.pdf', acroform: false },
  { id: 'ok-intro', nome: 'Ok di Introduzione V6 Impresa', serie: 'NC', categoria: 'Introduzione', file: 'Ok_di_Introduzione_V6_Impresa_compilabile.pdf', acroform: true },
  { id: 'ok-intro-cliente', nome: 'Ok di Introduzione cliente (FormaNext)', serie: 'NC', categoria: 'Introduzione', file: 'FormaNext_Ok_di_Introduzione_cliente_compilabile.pdf', acroform: true },
  { id: 'nda-prospect', nome: 'NDA Prospect (FormaNext)', serie: 'NC', categoria: 'Riservatezza', file: 'FormaNext_NDA_Prospect_compilabile.pdf', acroform: true },
  { id: 'nc-formanext', nome: 'Non Circumvenzione (FormaNext)', serie: 'NC', categoria: 'Riservatezza', file: 'FormaNext_NC_V6_Impresa_compilabile.pdf', acroform: true },
  /* Accordo quadro di collaborazione (durata 12 mesi con rinnovo tacito, art. 6; genera Ok di
   * Introduzione come allegati /K2, /K3... legati alla stessa pratica, art. 3): serie propria QC,
   * distinta da CC che resta per le consulenze specifiche legate a un singolo affare. */
  { id: 'contr-consulenza', nome: 'Contratto quadro di consulenza strategica (FormaNext)', serie: 'QC', categoria: 'Collaborazioni', file: 'FormaNext_Contratto_Consulenza_V6_Impresa_compilabile.pdf', acroform: true },
  { id: 'accordo-gruppi', nome: 'Accordo tra i Gruppi', serie: 'AG', categoria: 'Contratti', file: 'Accordo_tra_i_Gruppi_V6_Impresa_compilabile.pdf', acroform: true },
  { id: 'scrittura-riservata', nome: 'Scrittura Riservata di ripartizione', serie: 'SR', categoria: 'Riservato', file: 'Scrittura_Riservata_Davide_V6_Impresa_compilabile.pdf', acroform: true, riservato: true },
  { id: 'registro-condiviso', nome: 'Registro Documenti V6 condiviso', serie: 'RG', categoria: 'Registro', file: 'Registro_Documenti_V6_condiviso_compilabile.pdf', acroform: true },
  /* Verificati AcroForm direttamente sui PDF (dic 2026): widget con campi reali
   * (es. referral_numero, scheda_progressivo, contratto_numero, f05-f14, checkbox base) e
   * valori precompilati V6-RF-2026-375 / V6-CC-2026-375. Solo il nome file non lo diceva. */
  { id: 'referral-compenso', nome: 'Scheda compenso referral', serie: 'RF', categoria: 'Referral', file: 'Scheda_compenso_referral.pdf', acroform: true },
  { id: 'referral-cascata', nome: 'Contratto referral a cascata', serie: 'RF', categoria: 'Referral', file: 'Contratto_referral_a_cascata.pdf', acroform: true },
  { id: 'cessione-crediti', nome: 'Contratto consulenza strategica cessione crediti', serie: 'CC', categoria: 'Contratti', file: 'Contratto_consulenza_strategica_cessione_crediti.pdf', acroform: true },
  { id: 'relazione-consulenza', nome: 'Relazione di consulenza', serie: 'CC', categoria: 'Contratti', file: 'Relazione_di_consulenza.pdf', acroform: true }
];

/* ---------- logica pura del contatore (una serie = un progressivo) ---------- */

export const CTR_KEY = 'pratica';
/* Il progressivo e' PER SERIE: ogni serie documentale (NC, RF, QC, CC, AG, SR,
 * MD, RG) ha il suo contatore indipendente, cosi' il codice assegnato rispetta
 * sempre la serie del documento (V6-RF-2026-N per il referral, V6-QC-2026-N
 * per l'accordo quadro...). Da accordo tutte le serie partono dal prossimo
 * numero libero 377: il registro Excel e i PDF precompilati si fermano a 376. */
export const DEFAULT_LAST = 376;

export const ctrKeyFor = (serie) => CTR_KEY + '-' + (serie || 'NC');

export function nextPratica(ctr) {
  return (ctr && ctr.last ? ctr.last : DEFAULT_LAST) + 1;
}

export function buildCode(ctr, serie, n) {
  return (ctr && ctr.prefix ? ctr.prefix : 'V6') + '-' + (serie || 'NC') + '-' +
    (ctr && ctr.year ? ctr.year : '2026') + '-' + n;
}

/* Riconosce la serie di un documento dal catalogo (nome file del PDF, oppure
 * nome/id del modulo); fallback 'NC'. Pura e testabile. */
export function serieForDoc(docName, moduli = MODULI) {
  const name = String(docName || '').trim().toLowerCase();
  if (!name) return 'NC';
  const hit = moduli.find((m) => String(m.file || '').toLowerCase() === name)
    || moduli.find((m) => String(m.nome || '').toLowerCase() === name)
    || moduli.find((m) => name.includes(String(m.file || '').toLowerCase()) && String(m.file || '').length > 3)
    || moduli.find((m) => String(m.nome || '').toLowerCase().includes(name) && name.length > 3);
  return hit ? hit.serie : 'NC';
}

function blankCtr(serie) {
  return { key: ctrKeyFor(serie), prefix: 'V6', year: '2026', serie: serie || 'NC', last: DEFAULT_LAST };
}

export async function serieCounter(serie) {
  return (await ctrGet(ctrKeyFor(serie))) || blankCtr(serie);
}

/* Contatori per serie: crea quelli mancanti al prossimo numero libero e migra
 * il vecchio contatore unico ('pratica') senza perdere il valore gia' usato. */
export async function ensureSerieCounters() {
  const series = [...new Set(['NC'].concat(MODULI.map((m) => m.serie)))];
  for (const s of series) {
    if (!(await ctrGet(ctrKeyFor(s)))) {
      const old = await ctrGet(CTR_KEY);
      await ctrPut(old && old.last ? { ...blankCtr(s), last: old.last } : blankCtr(s));
    }
  }
}

export function makeCodeAssigner() {
  let base = null;
  let suffix = 0;        // ultimo suffisso /A usato nel filone corrente
  let plainUsed = false; // il codice base nudo e' gia' stato assegnato
  let filoneId = '';     // identita' del filone: uguale per tutte le righe
  return async function assign(docName, note) {
    if (base === null) {
      const filone = state.praticaFilone || '';
      filoneId = filone;
      if (filone) {
        /* Filone in corso (pratica attiva): il documento porta il numero
         * finale del filone con la PROPRIA serie (NDA e quadro hanno quindi
         * lo stesso 390 ma codici diversi V6-NC-... e V6-QC-...). Se quel
         * codice esiste gia' nel filone (es. le schede: una per ogni contatto
         * introdotto), prende il prossimo suffisso /A libero: /A1, /A2, ... */
        const num = filone.split('-').pop();
        const serie = serieForDoc(docName);
        const ctr = await serieCounter(serie);
        base = buildCode(ctr, serie, num);
        const rows = await regAll();
        plainUsed = rows.some((r) => r.code === base);
        suffix = 0;
        for (const r of rows) {
          if (r.code.startsWith(base + '/A')) {
            const m = parseInt(r.code.slice((base + '/A').length), 10);
            if (Number.isFinite(m) && m > suffix) suffix = m;
          }
        }
      } else {
        const serie = serieForDoc(docName);
        const ctr = await serieCounter(serie);
        const n = nextPratica(ctr);
        base = buildCode(ctr, serie, n);
        await ctrPut({ ...ctr, last: n });
        plainUsed = false;
        suffix = 0;
        /* Nuovo filone: se c'e' una pratica attiva glielo leghiamo (no-op
         * altrimenti), cosi' i prossimi documenti della pratica lo continuano. */
        filoneId = base;
        await attachFilone(base);
      }
    }
    let code;
    if (!plainUsed) {
      code = base;
      plainUsed = true;
    } else {
      suffix += 1;
      code = base + '/A' + suffix;
    }
    await regAdd({
      code,
      doc: docName || 'Documento V6',
      parti: '',
      emesso: new Date().toISOString().slice(0, 10),
      firmato: '',
      stato: 'Bozza',
      filone: filoneId,
      collegato: state.praticaCode || '',
      hash: '',
      note: note || 'Codice assegnato dal Compilatore',
      auto: true
    });
    return code;
  };
}

export async function nextRegistroCode(docName, note) {
  return makeCodeAssigner()(docName, note);
}

/* ---------- seed iniziale dal registro ufficiale (Excel, dicembre 2026) ---------- */

const SEED_ROWS = [
  { code: 'V6-NC-2026-376', doc: 'Accordo di riservatezza e divieto di scavalco (NDA+NCND) v1', parti: 'V6 Impresa \u2013 Intermediario', emesso: '2026-11-13', stato: 'Bozza', note: 'Dati intermediario da compilare', collegato: '' },
  { code: 'V6-NC-2026-376/A1', doc: 'Modulo di Adesione n. 1', parti: 'Soggetto introdotto 1', emesso: '', stato: 'Bozza', note: 'Un modulo per aderente: /A2, /A3\u2026', collegato: 'V6-NC-2026-376' },
  { code: 'V6-AG-2026-376', doc: 'Accordo tra i Gruppi v1', parti: 'Gruppo Davide, Giancarlo, Mauro, V6', emesso: '2026-11-13', stato: 'Bozza', note: 'Dati dei gruppi da compilare', collegato: 'V6-NC-2026-376' },
  { code: 'V6-MD-2026-376', doc: 'Incarico di mediazione (fee da definire)', parti: 'V6 \u2013 cedente / cessionario', emesso: '', stato: 'Bozza', note: 'Da redigere', collegato: 'V6-NC-2026-376' },
  { code: 'V6-SR-2026-376', doc: 'Scrittura riservata di ripartizione v1', parti: 'Gruppo Davide \u2013 V6 Impresa', emesso: '2026-11-13', stato: 'Bozza', note: 'Solo Davide e Denis. Mai nel registro condiviso', collegato: 'V6-AG-2026-376', riservato: true }
];

export async function seedRegistro() {
  const existing = await regAll();
  if (existing.length) return 0;
  for (const row of SEED_ROWS) {
    await regAdd({ ...row, firmato: '', hash: '', seed: true });
  }
  await ensureSerieCounters();
  return SEED_ROWS.length;
}

/* ---------- rendering ---------- */

export async function renderLibreria() {
  await seedRegistro();
  const serie = $('lib-serie');
  const nextInput = $('lib-next');
  if (serie && nextInput) {
    if (!serie.value) serie.value = 'NC';
    const ctr = await serieCounter(serie.value);
    nextInput.value = String(nextPratica(ctr));
    /* Cambiando serie, il "prossimo numero" segue il progressivo di quella serie. */
    serie.onchange = async () => {
      const c = await serieCounter(serie.value || 'NC');
      nextInput.value = String(nextPratica(c));
    };
  }
  renderCatalog();
  await renderRegistry();
}

function renderCatalog() {
  const wrap = $('lib-catalog');
  if (!wrap) return;
  wrap.innerHTML = '';
  const cats = [...new Set(MODULI.map((m) => m.categoria))];
  for (const cat of cats) {
    const det = document.createElement('details');
    det.className = 'arch-project';
    const sum = document.createElement('summary');
    const n = MODULI.filter((m) => m.categoria === cat).length;
    sum.textContent = '\ud83d\udcc1 ' + cat + ' (' + n + ')';
    det.appendChild(sum);
    for (const m of MODULI.filter((x) => x.categoria === cat)) {
      const row = document.createElement('div');
      row.className = 'lib-modulo';
      const name = document.createElement('div');
      name.className = 'lib-modulo-name';
      name.textContent = (m.riservato ? '\ud83d\udd12 ' : '') + m.nome;
      const meta = document.createElement('div');
      meta.className = 'lib-modulo-meta';
      meta.textContent = 'Serie ' + m.serie + ' \u00b7 ' + m.file +
        (m.acroform ? ' \u00b7 \u2705 AcroForm' : ' \u00b7 \ud83d\udcc4 solo lettura');
      row.appendChild(name);
      row.appendChild(meta);
      det.appendChild(row);
    }
    wrap.appendChild(det);
  }
}

export async function renderRegistry() {
  const wrap = $('lib-registry');
  if (!wrap) return;
  wrap.innerHTML = '';
  const rows = (await regAll()).sort((a, b) => b.code.localeCompare(a.code));
  if (!rows.length) {
    const note = document.createElement('p');
    note.className = 'empty-note';
    note.textContent = 'Registro vuoto: assegna il primo codice qui sopra.';
    wrap.appendChild(note);
    return;
  }
  for (const r of rows) {
    const row = document.createElement('div');
    row.className = 'lib-reg-row';
    const info = document.createElement('div');
    const code = document.createElement('div');
    code.className = 'lib-reg-code';
    code.textContent = (r.riservato ? '\ud83d\udd12 ' : '') + r.code;
    const meta = document.createElement('div');
    meta.className = 'lib-modulo-meta';
    meta.textContent = r.doc + (r.parti ? ' \u00b7 ' + r.parti : '') +
      (r.emesso ? ' \u00b7 ' + r.emesso : '') + ' \u00b7 ' + r.stato +
      (r.filone && r.filone !== r.code ? ' \u00b7 \ud83d\udd17 filone ' + r.filone : '') +
      (r.collegato ? ' \u00b7 \ud83d\udcc1 ' + r.collegato : '') + (r.note ? ' \u00b7 ' + r.note : '');
    info.appendChild(code);
    info.appendChild(meta);
    const actions = document.createElement('div');
    actions.className = 'run-actions';
    const del = document.createElement('button');
    del.textContent = '\ud83d\uddd1';
    del.title = 'Rimuovi dal registro';
    del.addEventListener('click', async () => {
      await regDelete(r.id);
      renderRegistry();
    });
    actions.appendChild(del);
    row.appendChild(info);
    row.appendChild(actions);
    wrap.appendChild(row);
  }
}

/* ---------- azioni ---------- */

export async function assignLibCode() {
  const st = $('lib-status');
  const doc = $('lib-doc').value.trim();
  const parti = $('lib-parti').value.trim();
  if (!doc) {
    status(st, 'Indica il nome del documento prima di assegnare il codice.', 'err');
    return;
  }
  const nextInput = $('lib-next');
  const wanted = parseInt(nextInput.value, 10);
  const serie = $('lib-serie').value;
  const ctr = await serieCounter(serie);
  const n = Number.isFinite(wanted) && wanted > 0 ? wanted : nextPratica(ctr);
  const code = buildCode(ctr, serie, n);
  await ctrPut({ ...ctr, last: n });
  await regAdd({
    code,
    doc,
    parti,
    emesso: new Date().toISOString().slice(0, 10),
    firmato: '',
    stato: 'Bozza',
    filone: code,
    collegato: state.praticaCode || '',
    hash: '',
    note: 'Assegnato dalla Libreria Moduli'
  });
  $('lib-doc').value = '';
  $('lib-parti').value = '';
  nextInput.value = String(n + 1);
  status(st, '\u2705 Codice ' + code + ' assegnato a \u201c' + doc + '\u201d e registrato.', 'ok');
  renderRegistry();
}

export async function exportRegistryCsv() {
  const rows = (await regAll()).sort((a, b) => a.code.localeCompare(b.code));
  const esc = (v) => '"' + String(v || '').replace(/"/g, '""') + '"';
  const head = ['Codice', 'Documento', 'Parti / soggetto', 'Emesso', 'Firmato', 'Stato', 'Filone', 'Collegato a', 'Hash / OTS', 'Note'];
  const lines = [head.join(';')];
  for (const r of rows) {
    lines.push([r.code, r.doc, r.parti, r.emesso, r.firmato, r.stato, r.filone || '', r.collegato, r.hash, r.note].map(esc).join(';'));
  }
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'Registro_Documenti_V6.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

