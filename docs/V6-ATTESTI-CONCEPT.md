# V6 Attesti — Concept (Verification-as-a-Service, aggiornato al 11/12/2026)

Documento di concept: l'idea, l'architettura, il contratto API minimo, la
roadmap del pilota e la sezione compliance da portare a Formanext e a un
cliente bancario/assicurativo. Parte dalla visione "motore di verifica
d'identità embedded" e la cala su ciò che V6 ha **già in produzione**.

---

## 1. L'idea in una frase

Smette di essere un "controllore" legato a V6 Chat e diventa un **motore di
verifica d'identità embedded**: qualsiasi piattaforma formativa (LMS/HR)
richiamerà via API il motore, il telefono del corsista diventa il "sensore
fidato", e la piattaforma consuma solo **esiti firmati**, senza mai vedere
biometria.

Il prodotto vendibile: *"aggiungi la continuità d'identità certificata al tuo
corso in un giorno, con 3 API"*.

## 2. Posizionamento

| Ruolo | Chi è |
|---|---|
| Motore (processor) | V6 Attesti: sessioni, checkpoint, esiti firmati, evidenze |
| Piattaforma formativa (titolare o sub-titolare) | Formanext, o l'erogatore whitelabel (es. Generali) |
| Corsista | Esegue enrollment e verifiche sul proprio dispositivo |

Due modalità di distribuzione: **app whitelabel** a marchio del cliente oppure
**SDK** da incorporare nell'app esistente del cliente (via più veloce per il
whitewlabel vero: la piattaforma non cambia UX).

## 3. Architettura

```mermaid
flowchart LR
    A[Piattaforma formativa<br>es. Formanext] -- API REST / webhook<br>sessione + checkpoints --> B[Identity Engine<br>backend whitelabel]
    B -- push / deep link --> C[App corsista<br>il sensore fidato]
    C -- verifica 1:1 + liveness<br>solo sul device --> C
    C -- esito firmato JWS --> B
    B -- callback: resoconto,<br>allarmi, hash-chain --> A
    B -- timestamp eIDAS / OTS --> D[Archivio evidenze]
```

**Flusso operativo.** La piattaforma apre la sessione via API (iscritto,
corso, soglie richieste). Il motore notifica l'app del corsista, che esegue
sul telefono enrollment e verifiche: template biometrico nel Secure
Enclave/StrongBox, mai fuori dal device. A ogni checkpoint casuale l'app
restituisce solo un esito firmato (verificato / non verificato / allarme con
motivo). Al termine, callback con il resoconto: punteggio di continuità,
eventi, catena di hash con timestamp, pronto per l'attestato.

**Punto chiave contro la frode**: l'esito non contiene biometria, solo
asserzioni e punteggi — l'API resta "pulita" anche per un cliente bancario.

## 4. Cosa V6 ha già (inventario a fine 2026)

Gran parte dell'infrastruttura di evidenza esiste ed è in produzione:

| Mattone | Stato | Dove |
|---|---|---|
| Certificato di firma v2 con catena di hash, multi-firmatario (IP + ordine), QR di verifica | ✅ attivo | V6 Sign (`docs/V6-SIGN-STATO.md`) |
| Ancoraggio temporale (OTS su Bitcoin, 4 calendar) nel `finish()` | ✅ attivo | V6 Sign + `erpv6_blockchain` in piattaforma |
| Verifica pubblica con token (`/api/v1/public/verify/<token>`) | ✅ attivo | gateway Odoo |
| Verifica identità SPID/CIE via OIDC (attestazione in catena, `requireIdentity`, 403) | ✅ implementata (fase 2) | `pwa-v6-document`, `docs/FASE2-IDENTITA.md` |
| Inviti HMAC monouso + gate d'ordine (`seq`/`signers`, fino a 20 firmatari) | ✅ attivo | `pwa-v6-document` |
| Documenti dalla chat a N parti (flusso "ogni azienda la sua parte" / "compilo tutto io") | ✅ attivo | V6 Chat + `pwa-v6-document` |
| Bot di stanza + stato guidato + audit S3 append-only | ✅ attivo | V6 Chat |
| Passkey/WebAuthn lato client (registrazione e verifica locale) | ✅ attivo | V6 Chat (`biometria.ts`) |
| Sessioni di corso con checkpoint + esiti JWS + callback | ❌ da costruire | V6 Attesti (Fase 1) |
| SDK nativo con face 1:1 + liveness on-device | ❌ da costruire | V6 Attesti (Fase 3, tier nativo) |

## 5. Contratto API minimo (3 endpoint + callback)

Contratto unico per entrambi i tier: **il sensore è sostituibile, il motore no**.

Autenticazione: OAuth2 client-credentials o mTLS per-tenant; payload firmati
**JWS**; `session_id` con idempotenza chiave.

1. **`POST /api/v1/sessions/init`** — la piattaforma apre la sessione:
   `{ corsista_ref, corso_ref, checkpoints: {count, finestra, casualità}, soglia_continuità, branding? }`
   → il motore risponde con l'identificatore di sessione e il deep link/push
   verso l'app del corsista.
2. **`POST /api/v1/sessions/result`** — l'app (o il sensore) consegna l'esito
   firmato JWS del checkpoint: `{ session_id, checkpoint, esito: verificato|non_verificato|allarme, motivo?, contatore }`
   → il motore verifica la firma, accoda l'evento nella catena, risponde con
   l'hash di catena aggiornato. Il `contatore` crescente smaschera i replay.
3. **`POST /api/v1/sessions/alarm`** — eventi anomali del device
   (root/jailbreak/emulator, screen-sharing, screenshot durante il checkpoint):
   come `result` ma con `esito: allarme`; il resoconto li segnala sempre.
4. **Callback verso la piattaforma** (al termine o su allarme grave): resoconto
   con punteggio di continuità, elenco eventi, catena di hash e link di verifica
   pubblica.

## 6. Due livelli di garanzia (stessa API, sensore diverso)

**Tier 1 — PWA (costruibile subito, zero store).**
Il sensore è la PWA V6: enrollment = passkey WebAuthn con **public key
registrata sul server** (oggi la biometria di V6 Chat è solo serratura
locale: per il motore serve la verifica server-side). I checkpoint casuali
del corso diventano challenge WebAuthn firmata + domanda di comprensione sul
materiale appena condiviso dal bot. Prova crittografica per-dispositivo,
niente biometria in transito, stessa API del concept. Copre la fascia
"formazione obbligatoria con attestati opponibili" a costo contenuto.

**Tier 2 — SDK nativo (il concept completo, bank-grade).**
App/SDK con face 1:1 + liveness nel Secure Enclave/StrongBox, anti-tamper
(root/jailbreak/emulator, screen-sharing bloccato durante i checkpoint),
video-ID o SPID al re-enrollment. È il tier che si vende a banche e
assicurazioni e per gli esami a distanza.

Il motore non sa (e non deve sapere) quale sensore ha parlato: riceve esiti
JWS firmati. Questo permette di partire dal Tier 1 con i primi clienti e
montare il Tier 2 senza riscrivere nulla.

## 7. Gestione cambio device

Il template biometrico è locale al device: il cambio telefono richiede un
**re-enrollment** (una sola volta, con video-ID o SPID/CIE — per il Tier 1,
una nuova registrazione passkey con verifica SPID). È il costo nascosto del
modello edge: va previsto nel prodotto e nel DPIA, non improvvisato.

## 8. Compliance

- **GDPR/whitelabel**: con il whitelabel i titolari si moltiplicano (Generali,
  l'erogatore, …); V6 resta **processor** e responsabile del motore. Serve un
  DPIA template per-tenant e una matrice "chi tratta cosa" pronta per gli
  audit: ogni cliente bancario/assicurativo la chiederà.
- **eIDAS**: attestato firmato con **FEA** (art. 26, scelta già presa in
  V6 Sign) + identità certificata SPID/CIE dove richiesta (resta FEA con
  identità attestata). Ancoraggio temporale: OTS già attivo; per il tier
  bancario si aggiunge un **timestamp qualificato (QTSP, RFC 3161)** come
  fonte aggiuntiva nella stessa catena.
- **Minimizzazione**: l'esito non contiene biometria; gli errori OIDC restano
  come motivo generico senza PII nei log (pattern già in uso).
- **Base giuridica del punteggio**: il "punteggio di continuità" va descritto
  nel DPIA come valutazione tecnica di completezza delle prove, non come
  profiling del comportamento.

## 9. Roadmap del pilota

| Fase | Cosa | Dipendenze |
|---|---|---|
| 1 | Motore minimale: `sessions/init` + checkpoint + esiti in catena di hash + callback; sensore = PWA con passkey server-side; tavolo-corso col bot esistente | nessuna — impalcature nuova app nel monorepo |
| 2 | Attestato a N parti (corsista → formatore → ente) via flusso documenti già attivo + API di verifica pubblica | Fase 1 |
| 3 | Connettore Formanext (webhook HMAC / polling / CSV) + push-back dell'attestato nella loro scheda corsista | specifiche API Formanext |
| 4 | Tier nativo: SDK face 1:1 + liveness + anti-tamper; re-enrollment video-ID/SPID | scelta partner biometrico on-device |
| 5 | Timestamp qualificato QTSP + DPIA per-tenant asciugato coi primi audit | primo cliente bancario |

## 10. Mercato e moat

Mercato naturale: banche e assicurazioni (formazioni obbligatorie con
attestati opponibili), certificazioni professionali, esami a distanza,
qualsiasi LMS/HR. Il moat è la combinazione **edge processing + evidenze
firmate con catena di hash + timestamp (OTS→QTSP) + DPIA pronto**, che il
proctoring classico non offre — e che in V6 è per gran parte **già costruita**
per la firma, non per la formazione.

## 11. Aperti (serve dal committente)

- [ ] Specifiche API di Formanext (o un export di prova del loro registro presenze)
- [ ] Primo corso pilota: ente, numero corsisti, soglie di continuità
- [ ] Decidere il nome commerciale e il marchio whitelabel del primo cliente
- [ ] Partner biometrico on-device per il Tier 2 (valutare 2-3 candidati)
- [ ] QTSP per il timestamp qualificato (Aruba/InfoCert/Namirial: preventivo)
