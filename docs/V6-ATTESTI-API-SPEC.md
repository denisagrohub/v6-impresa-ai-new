# V6 Attesti — Specifica API (bozza 1, aggiornata al 11/12/2026)

Contratto che le piattaforme formative (es. Formanext) chiamano per aprire e
seguire una sessione di verifica d'identità, più le due voci verso il sensore
(l'app del corsista) e la verifica pubblica. Riferimento concept:
`docs/V6-ATTESTI-CONCEPT.md`.

---

## 0. Convenzioni

- **Base**: `https://attesti.v6impresa.it/api/v1`
- **Formato**: JSON UTF-8, date ISO 8601 con fuso, identificatori con prefisso
  (`sess_…`, `att_…`), esiti sempre con `ok: true|false`.
- **Autenticazione (MVP)**: HMAC per-tenant, stesso schema degli inviti V6 Sign.
  Header richiesti su ogni chiamata piattaforma→motore:

  | Header | Valore |
  |---|---|
  | `X-V6-Client` | `client_id` del tenant (es. `formanext`) |
  | `X-V6-Timestamp` | unix epoch secondi, scarto massimo ±300 s |
  | `X-V6-Signature` | `hex(HMAC-SHA256(secret, timestamp + "." + raw_body))` |

  `secret` è consegnato una sola volta all'attivazione del tenant. Per i
  clienti enterprise è prevista l'alternativa OAuth2 `client_credentials`
  (stessi endpoint, header `Authorization: Bearer`).
- **Idempotenza**: header opzionale `Idempotency-Key`; con lo stesso valore e
  lo stesso payload, la richiesta ripetuta restituisce la risposta originale
  (409 se il payload cambia).
- **Errori**: `4xx/5xx` con corpo `{ "ok": false, "error": "<messaggio>", "codice": "<macchinico>" }`.
  Codici: `firma_non_valida`, `timestamp_scaduto`, `payload_non_valido`,
  `sessione_sconosciuta`, `sessione_chiusa`, `stato_non_compatibile`,
  `tenant_sospeso`.

## 1. POST `/sessions/init` — la piattaforma apre la sessione

Chiamato all'avvio del corso (o all'iscrizione del corsista al corso).

**Richiesta:**

```json
{
  "corsista_ref": "formanext-c-88123",
  "corsista": {
    "nome": "Antonio",
    "cognome": "Rossi",
    "email": "antonio.rossi@azienda.it"
  },
  "corso_ref": "formanext-corso-2026-haccp-3",
  "corso": {
    "titolo": "HACCP base — aggiornamento",
    "ore_totali": 8,
    "inizio": "2026-12-15T09:00:00+01:00",
    "fine": "2026-12-15T17:00:00+01:00"
  },
  "checkpoints": {
    "numero": 6,
    "modalita": "random",
    "spaziatura_min_minuti": 20,
    "finestra_minuti": 10,
    "toleranza_minuti": 5
  },
  "soglia_continuita": 0.8,
  "sensore": { "tipo": "passkey", "soglia_match": null },
  "branding": { "marchio": "Formanext", "colore": "#0d2347" },
  "callback_url": "https://api.formanext.it/v6attesti/callback",
  "scadenza": "2026-12-15T20:00:00+01:00"
}
```

| Campo | Vincoli |
|---|---|
| `corsista_ref`, `corso_ref` | obbligatori, univoci per tenant, max 64 caratteri |
| `corsista.email` | obbligatorio: serve per l'enrollment e l'invito firma |
| `checkpoints.numero` | 1–20 |
| `checkpoints.modalita` | `random` (default) \| `finestre` \| `fissi` — vedi sotto |
| `checkpoints.spaziatura_min_minuti` | solo `random`: distanza minima tra due checkpoint (default 20, max metà della durata del corso) |
| `checkpoints.finestra_minuti` | 5–60; con `random` è il tempo che il corsista ha per rispondere dalla notifica, con `finestre` è anche la finestra di distribuzione |
| `checkpoints.fissi[]` | solo `fissi`: orari espliciti ISO 8601 forniti dalla piattaforma (massimo 20) |

**Modalità di distribuzione dei checkpoint.** Con **`random`** (default e
consigliata) il motore sceglie da solo gli **istanti** dei checkpoint,
uniformemente a caso tra `corso.inizio` e `corso.fine`, rispettando
`spaziatura_min_minuti` (niente due verifiche ravvicinate). Il calendario
**non viene rivelato né al corsista né alla piattaforma** — nemmeno nella
risposta di `init`: la piattaforma conosce solo `numero`. Ogni istante viene
colpito al momento con una notifica push; così la verifica non è pianificabile
e non può essere aggirata sapendo gli orari. Con **`finestre`** il motore
distribuisce i checkpoint dentro le finestre indicate dalla piattaforma
(es. ogni ora di lezione); con **`fissi`** la piattaforma impone gli orari
(il caso debole: utile solo se un bando lo richiede). In tutte le modalità il
corsista ha `finestra_minuti` di tempo per rispondere alla notifica.
| `soglia_continuita` | 0–1, default 0.8: quota minima di checkpoint positivi per l'esito idoneo |
| `sensore.tipo` | `passkey` (default) \| `facciale_pwa` \| `facciale_sdk`; `soglia_match` solo per i sensori facciali |
| `callback_url` | obbligatorio, https; è dove il motore consegna resoconti e allarmi gravi |
| `scadenza` | oltre la scadenza la sessione chiude con esito `non_idoneo` |

**Risposta 201:**

```json
{
  "ok": true,
  "session_id": "sess_9f2a71c4",
  "stato": "in_attesa_corsista",
  "deep_link": "https://attesti.v6impresa.it/s/sess_9f2a71c4",
  "scadenza": "2026-12-15T20:00:00+01:00",
  "catena_radice": "9be1c4…"
}
```

`deep_link`/push è ciò che la piattaforma mostra al corsista (o passa alla
nostra app whitelabel): porta all'enrollment se è la prima sessione, poi ai
checkpoint. `catena_radice` è l'hash del primo blocco di sessione.

## 2. GET `/sessions/:id` — stato della sessione

Polling leggero per la dashboard della piattaforma.

**Risposta 200:**

```json
{
  "ok": true,
  "session_id": "sess_9f2a71c4",
  "stato": "in_corso",
  "punteggio_continuita": 0.67,
  "checkpoint_previsti": 6,
  "checkpoint": [
    { "n": 1, "richiesto_il": "2026-12-15T09:41:00+01:00", "esito": "verificato", "firmato_il": "2026-12-15T09:43:12+01:00", "match_score": 0.97 },
    { "n": 2, "richiesto_il": "2026-12-15T10:57:00+01:00", "esito": "in_attesa" },
    { "n": 3, "richiesto_il": "2026-12-15T11:22:00+01:00", "esito": "non_verificato", "motivo": "fuori_finestra" }
  ],
  "allarmi": [],
  "catena_testa": "77ab02…"
}
```

`stato` ∈ `in_attesa_corsista | in_corso | chiusa | scaduta | sospesa`.
`esito` ∈ `in_attesa | verificato | non_verificato | allarme`.
`match_score` è presente solo con sensore facciale e mai con l'immagine.

## 3. POST `/sessions/:id/chiudi` — chiusura anticipata

Chiusura volontaria della piattaforma (es. corsista assente dal pomeriggio).
Stessi header, corpo `{ "motivo": "assenza" }`. Risposta 200 con il
resoconto finale (stesso schema del §5). La sessione chiusa non accetta più
esiti dal sensore.

## 4. Sensore → motore (l'app del corsista, non la piattaforma)

Due voci, documentate per completezza del contratto: `POST /sessions/:id/result`
e `POST /sessions/:id/alarm`. Il payload è un **JWS firmato dal sensore**
(ES256, `kid` del sensore registrato per-tenant):

```json
{
  "session_id": "sess_9f2a71c4",
  "checkpoint": 2,
  "esito": "verificato",
  "contatore": 17,
  "match_score": 0.96,
  "iat": 1765795392,
  "jti": "ev_b31f…"
}
```

Il motore verifica firma, finestra, contatore crescente (anti-replay) e
idempotenza (`jti`), poi appende l'evento alla catena. `alarm` aggiunge
`tipo`: `root_jailbreak | emulator | screen_share | screenshot | replay |
troppo_facile` (verifica sotto la soglia di matching). L'esito **non contiene
mai biometria**: solo asserzioni e punteggi.

**Screen-share, dove si rileva e che peso ha.** Il rilevamento è del sensore,
mai del motore: nell'SDK nativo via media projection (Android) e broadcast
extension (iOS); nel browser via mini-SDK JS sulla pagina del corso
(`document.visibilityState`/focus persi durante il checkpoint, e heuristics
di cattura schermo dove disponibili). Politica consigliata per-tenant:
`screen_share`/`screenshot` durante un checkpoint = checkpoint negato +
allarme non grave (nel resoconto); `screen_share` ripetuto o attivo al momento
dell'apertura sessione = `allarme_grave` e sessione sospesa (§5). In ogni
caso l'evento va in catena con timestamp: la piattaforma decide, il motore
registra.

## 5. Callback motore → piattaforma: il resoconto

Il motore chiama `callback_url` (registrata in `init`) con le **nostre** firme
HMAC (header `X-V6-Client: attestati`, `X-V6-Timestamp`, `X-V6-Signature`
calcolata col `secret` del tenant). Rilanci con backoff esponenziale fino a
`2xx` per 24 ore. Due `evento`:

**`resoconto`** (a fine corso, su `chiudi` o su scadenza):

```json
{
  "evento": "resoconto",
  "session_id": "sess_9f2a71c4",
  "corso_ref": "formanext-corso-2026-haccp-3",
  "corsista_ref": "formanext-c-88123",
  "esito": "idoneo",
  "punteggio_continuita": 0.83,
  "soglia_continuita": 0.8,
  "checkpoint": [
    { "n": 1, "esito": "verificato", "richiesto_il": "…", "firmato_il": "…", "match_score": 0.97 },
    { "n": 2, "esito": "verificato", "richiesto_il": "…", "firmato_il": "…", "match_score": 0.96 },
    { "n": 3, "esito": "non_verificato", "motivo": "fuori_finestra" },
    { "n": 4, "esito": "verificato", "richiesto_il": "…", "firmato_il": "…", "match_score": 0.95 },
    { "n": 5, "esito": "verificato", "richiesto_il": "…", "firmato_il": "…", "match_score": 0.98 },
    { "n": 6, "esito": "verificato", "richiesto_il": "…", "firmato_il": "…", "match_score": 0.94 }
  ],
  "allarmi": [],
  "catena": { "radice": "9be1c4…", "testa": "88d0aa…", "lunghezza": 9 },
  "verifica_url": "https://attesti.v6impresa.it/verifica/88d0aa…",
  "ts": "2026-12-15T17:05:33+01:00"
}
```

`esito` ∈ `idoneo | non_idoneo` (confronto `punteggio_continuita` ≥ soglia e
nessun allarme grave irrisolto). La piattaforma chiama `verifica_url` senza
credenziali: è la pagina di verifica pubblica della catena.

**`allarme_grave`** (in tempo reale, es. `screen_share` durante un checkpoint):
stesso schema, solo l'evento incriminato, `esito: "sospesa"` e la sessione
passa a `sospesa` finché la piattaforma non decide (ripresa via `POST
/sessions/:id/riprendi`, chiusura via §3).

## 6. POST `/attestati` — emissione dell'attestato firmato

Su sessione `chiusa` con `esito: idoneo` la piattaforma (o il motore, se
configurato in `init` con `attestato_automatico: true`) emette l'attestato:
il motore genera il PDF e apre le **firme a N parti** via V6 Sign (stesso
flusso dei documenti dalla chat: corsista `seq 1`, formatore `seq 2`, ente
`seq 3`…, gate d'ordine lato firma).

**Richiesta:**

```json
{
  "session_id": "sess_9f2a71c4",
  "modello": "attestato_frequenza_v6",
  "firmatari": [
    { "ruolo": "corsista", "nome": "Antonio Rossi", "email": "antonio.rossi@azienda.it" },
    { "ruolo": "formatore", "nome": "M. Bianchi", "email": "m.bianchi@formanext.it" },
    { "ruolo": "ente", "nome": "Ente Certificatore X", "email": "firme@entex.it" }
  ],
  "giorni": 10,
  "note": "Corso HACCP base del 15/12/2026"
}
```

Vincoli: 1–20 firmatari, email valide e univoche, il `corsista` deve essere
primo (l'ordine in ingresso è l'ordine di firma, il corsista dichiara prima).

**Risposta 201:**

```json
{
  "ok": true,
  "attestato_id": "att_5c07e9",
  "session_id": "sess_9f2a71c4",
  "firmatari": [
    { "seq": 1, "ruolo": "corsista", "email": "antonio.rossi@azienda.it", "link": "https://www.v6impresa.it/sign/#invito=…" },
    { "seq": 2, "ruolo": "formatore", "email": "m.bianchi@formanext.it", "link": "https://www.v6impresa.it/sign/#invito=…" },
    { "seq": 3, "ruolo": "ente", "email": "firme@entex.it", "link": "https://www.v6impresa.it/sign/#invito=…" }
  ],
  "scadenza_firme": "2026-12-25T23:59:59+01:00"
}
```

I link non vanno inoltrati: ogni firmatario riceve la sua email col proprio
turno ("firmatario k di N"). **`GET /attestati/:id`** restituisce lo stato
delle firme (`stato ∈ in_corso | completato`), e alla chiusura l'hash radice
del certificato V6 Sign.

## 7. GET `/verifica/:hash` — verifica pubblica (senza credenziali)

Risposta 200:

```json
{
  "ok": true,
  "attestato_id": "att_5c07e9",
  "corso": { "titolo": "HACCP base — aggiornamento", "ore_totali": 8, "giorno": "2026-12-15" },
  "corsista": { "nome": "Antonio Rossi", "token_privacy": "A***o R***i" },
  "continuita_identita": { "punteggio": 0.83, "checkpoint": "5/6", "allarmi_gravi": 0 },
  "firme": { "totale": 3, "completate": 3, "stato": "completato" },
  "catena": { "radice": "9be1c4…", "testa": "88d0aa…", "lunghezza": 9, "ancorata": true }
}
```

Nessun dato biometrico, nessun documento: solo l'asserzione verificabile.
`ancorata: true` indica il timestamp (OTS, e QTSP quando attivo).

## 8. Flusso minimo per Formanext (il giorno uno)

1. `POST /sessions/init` all'inizio del corso → mostri `deep_link` al corsista.
2. Ricevi i callback `resoconto`/`allarme_grave` su `callback_url` (verifica
   la firma HMAC e rispondi `204`).
3. A corso positivo `POST /attestati` → le email di firma partono dal motore.
4. (Opzionale) `GET /sessions/:id` per la dashboard, `GET /verifica/:hash` per
   il controllo a freddo.

Tutto il resto (checkpoint casuali, esiti JWS del sensore, catena di hash,
ancheggi temporali) gira dentro il motore: la piattaforma non tocca nulla di
biometrico e non conserva nulla che non abbia già ricevuto nel resoconto.
