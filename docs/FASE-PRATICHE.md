# Fase Pratiche — dossier documentale + contrattazione in V6 Sign

Documento di progetto (schema). Definisce entità, stati, regole di binding e
API della fase "pratiche": una pratica raggruppa i documenti di un progetto per
una azienda specifica (es. Formanext: NDA → contratto quadro → schede) e il
ciclo di contrattazione precede la firma.

## 0. Principi (invariati rispetto a V6 Sign)

- **Client-first**: fonte di verità della pratica è la PWA (IndexedDB); il
  server Render tiene solo ciò che DEVE tenere (binding invito↔versione,
  stato negoziazione) con store in-memory a TTL, stesso pattern di
  `createInviteStore`/`createEventStore`.
- **Hash come ancora**: ogni versione di documento ha il suo SHA-256; il
  certificato v2 riusa la stessa catena (nessun nuovo schema di firma).
- **Fail-open**: la contrattazione non blocca mai la firma; se il server non
  risponde si firma comunque la versione che il firmatario ha sullo schermo.
- **Odoo fuori dal perimetro**: nessuna modifica ai moduli Odoo.

## 1. Entità

### `pratica`
| Campo | Tipo | Note |
|---|---|---|
| `id` | string | `pratica` +ULID, generato client |
| `codice` | string | `PRAT-<anno>-<n>` progressivo (contatore dedicato `pratica-codice`), assegnato alla creazione e immutabile |
| `azienda` | object | ragione sociale, P.IVA (da anagrafica PWA gestione), sede, legale rapppresentante |
| `v6` | object | consulente, divisione, riferimenti V6 |
| `titolo` | string | es. "Onboarding Formanext 2026" |
| `stato` | enum | vedi §3 |
| `documenti` | `praticaDoc[]` | ordinati, vedi sotto |
| `createdAt` / `updatedAt` | ISO | |

### `praticaDoc` (un documento dentro la pratica)
| Campo | Tipo | Note |
|---|---|---|
| `id` | string | ULID |
| `tipo` | enum | `nda` / `contratto-quadro` / `scheda` / `custom` |
| `template` | string | id del template con placeholder `{{...}}` |
| `progressivo` | number | ordine nella pratica; codice esterno `PRAT-<anno>-<nPratica>/doc-<n>` |
| `negoziazione` | boolean | flag per documento, a decisione di V6 (default `true`): abilita il ciclo di contrattazione prima della firma (v. §3) |
| `versioni` | `praticaVersione[]` | cronologia immutabile |
| `stato` | enum | `bozza` / `in_negoziazione` / `approvato` / `in_firma` / `firmato` |

### `praticaVersione` (IMMUTABILE una volta creata)
| Campo | Tipo | Note |
|---|---|---|
| `n` | number | v1, v2, … |
| `pdfSha256` | string | hash del PDF renderizzato di quella versione |
| `dati` | object | snapshot dei valori placeholder risolti (chiave→valore) |
| `origine` | enum | `creazione` / `modifica-v6` / `proposta-controparte` |
| `nota` | string | facoltativa ("sistemata clausola 4 su richiesta") |
| `createdAt` | ISO | |

### `commento` (negoziazione)
| Campo | Tipo | Note |
|---|---|---|
| `id` | string | ULID |
| `docId` / `versioneN` | string/number | punto su punto |
| `pag` / `x` / `y` | number | ancora visuale nel PDF (facoltativi) |
| `autore` | enum | `v6` / `controparte` |
| `testo` | string | |
| `richiesta` | enum | `modifica` / `aggiunta` / `sistemazione` / `approvazione` |
| `risoltaDa` | string | id versione che la risolve, se risolta |

## 2. Dataset e snapshot (regola concordata)

- Il **dataset di pratica è vivo**: finché la pratica non è in `in_firma`, i
  documenti si rigenerano con i valori correnti di anagrafica (P.IVA dalla
  verifica `POST /api/vat/check`, ragione sociale, ecc.).
- **Il filone attraversa gli invii**: il primo documento compilato con la
  pratica attiva apre il filone (nuovo numero `V6-<SERIE>-<ANNO>-<n>` dal
  contatore di serie) e lo lega alla pratica. I documenti successivi della
  STESSA pratica portano lo stesso numero finale, ciascuno con la propria
  serie: la NDA prende `V6-NC-2026-390` e il quadro `V6-QC-2026-390` (390
  pieno per entrambi). I suffissi `/A1, /A2, ...` spettano solo alle istanze
  successive della STESSA serie (es. le schede: una per ogni contatto
  introdotto). L'identita' del filone nel registro e' unica per tutte le
  righe. Un secondo lavoro per lo stesso cliente = un filone nuovo (con
  "Nuovo filone" nella card Invito): prende il prossimo numero del
  contatore di serie (400 dopo il 399) e resta nella stessa pratica. I
  documenti compilati senza pratica attiva restano col comportamento attuale
  (numero nuovo per serie).
- **Snapshot all'invio**: quando un documento passa a `in_firma` si crea la
  `praticaVersione` corrente con `dati` congelati e `pdfSha256`. L'invito V6
  Sign viene emesso **su quella versione** (il token invito porta l'hash
  atteso; il gate già confronta l'hash del documento aperto).
- Cambi anagrafici successivi all'invio NON toccano le versioni in firma: la
  pratica segnala "anagrafica aggiornata dopo l'invio" come nota, senza
  bloccare nulla.

## 3. Stati

Pratica: `bozza → attiva → (tutti i doc firmati) → completata → archiviata`.

Documento con `negoziazione: true` (default):
`bozza → in_negoziazione ⇄ (nuove versioni) → approvato → in_firma → firmato`.
La transizione `approvato → in_firma` è l'unico punto in cui si fa lo
snapshot e si genera l'invito.

Documento con `negoziazione: false` (deciso da V6 per quel documento):
`bozza → in_firma → firmato`, nessuna riga di negoziazione nel certificato —
l'invito parte direttamente sulla versione corrente (snapshot alla scelta
`in_firma`, identico agli altri).

## 4. Contrattazione (requisito nativo V6 Sign)

- Il flag `negoziazione` è per SINGOLO documento, scelto da V6 al momento
  dell'aggiunta (modificabile finché il documento è in `bozza`): la NDA può
  girare in contrattazione e il contratto quadro partire dritto in firma, o
  viceversa.
- In `in_negoziazione` la controparte NON firma: può commentare (punto su
  punto) e richiedere modifiche.
- V6 carica la nuova versione (o accetta/rifiuta una proposta controparte);
  ogni versione è immutabile e hashata.
- L'approvazione della controparte (commento `approvazione`) consente il
  passaggio a `in_firma`.
- Il certificato v2 aggiunge la riga di negoziazione: "firmato la versione vN
  (sha256), esito della contrattazione v1→…→vN" — argomento legale
  distintivo: la firma attesta la versione concordata.

## 5. API

### Monorepo (Next, stesso stile delle route esistenti, stateless)
- `POST /api/pratiche/resolve` — risolve i placeholder di un template col
  dataset passato in input (anagrafica pratica); ritorna i valori + eventuali
  placeholder non risolti. Puro, nessuna persistenza.
- `POST /api/pratiche/hash` — SHA-256 del PDF versione, vincolo formato HEX_64,
  per registrare la versione nel payload invito (riuso pattern OTS anchor).

### Server Render (v6-document-api, store in-memory a TTL)
- `createPraticaStore(clock)` in `server/app-pratiche.js`:
  `byDocVersion`: `pdfSha256 → { praticaId, docId, versioneN, exp }`
  (binding versione↔pratica, TTL come eventi).
- `POST /app/pratica/bind` — V6 registra il binding alla creazione invito.
- `GET /app/pratica/resolve?sha256=` — il firmatario (o il certificato)
  verifica che la versione firmata appartenga a una pratica nota e ottiene
  `praticaId/docId/versioneN` per il certificato.
- Fail-open: se il server non ha il binding, il certificato esce senza la
  riga di negoziazione (come oggi senza OTS).

## 6. Fasi di consegna

1. **Fase 1 — dataset + prefill** (in consegna): `pratica`/`dataset` client
   (IndexedDB), `POST /api/pratiche/resolve`, prefill NDA/quadro/schede
   dall'anagrafica PWA gestione; codice pratica `PRAT-<anno>-<n>`; nel
   registro documenti ogni riga porta `filone` (codice base della run di
   compilazione: i documenti dello stesso invio condividono il numero finale,
   i moduli aggiuntivi hanno i suffissi /A) e `collegato` con il codice
   pratica — visibili nel registro e nell'export CSV.
2. **Fase 2 — versioni e negoziazione** (motore in consegna): ogni invio
   dalla card Invito registra nella pratica attiva una versione immutabile
   (hash SHA-256 del PDF, email del firmatario, origine
   creazione/modifica-v6) congelando il dataset al momento dell'invio; flag
   "Contrattazione prima della firma" per invito (attivo di default): con la
   contrattazione il documento va in `in_negoziazione`, senza va dritto in
   `in_firma`; motore in `js/pratiche.js` — `STATI_DOC`, `registraInvito`,
   `commenta` (le richieste della controparte su un documento in firma lo
   riportano in negoziazione, tracciate con la versione di riferimento),
   `cambiaStatoDoc`, `documentiPratica`. Fail-open: né il registro né la
   pratica bloccano un invito.

   Schermata di negoziazione (opzione A, viewer con annotazioni ancorate):
   tre pannelli — rail delle versioni immutabili (origine, data, hash
   SHA-256), viewer PDF con pdf.js e pin punto-su-punto (coordinate
   frazionari 0..1 della pagina, incrocio highlight pin↔thread), thread
   delle richieste (modifica/aggiunta/sistemazione/approvazione) con
   risposte inline e risoluzione ("risolta in vN"); badge di stato e
   "Approva e chiudi la negoziazione" (in_firma). Il PDF corrente è
   l'ultimo inviato; le versioni precedenti restano congelate col loro
   hash nel registro della pratica.
3. **Fase 3 — binding server + certificato**: `app-pratiche.js` sul server
   Render, riga di negoziazione nel certificato v2 (sezione 3, accanto a
   OTS/identità).

Ogni fase è consegnabile e utilizzabile da sola; la 1 da sola dà già il
guadagno pratico (zero ricompilazioni tra NDA, quadro e schede).
