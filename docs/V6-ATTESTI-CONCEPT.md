# V6 Attesti — Concept (Verification-as-a-Service, aggiornato al 11/12/2026)

Documento di concept: l'idea, l'architettura, il contratto API minimo, la
roadmap del pilota e la sezione compliance da portare a Formanext e a un
cliente bancario/assicurativo. Analisi degli asset esistenti limitata ai due
repo V6 (monorepo PWA + `pwa-v6-document`): **escluso tutto l'ecosistema
erpv6/Odoo**, perché V6 Attesti nasce come prodotto indipendente.

---

## 1. L'idea in una frase

**V6 Attesti risponde a una sola domanda, per tutto il corso: "quello che sta
seguendo è davvero Antonio?"** Non un check all'ingresso, ma la verifica
continua dell'identità del corsista (continuità d'identità), con la
**biometria facciale come sensore principale**; le domande di contenuto sono
al più un segnale complementare, non il cuore del prodotto.

Il motore è un **servizio di verifica d'identità embedded**: qualsiasi
piattaforma formativa (LMS/HR) lo richiama via API, il telefono del corsista
è il sensore, la piattaforma consuma solo **esiti firmati**, senza mai vedere
biometria. Vendibile come: *"aggiungi l'identità certificata del corsista al
tuo corso in un giorno, con 3 API"*.

## 2. Posizionamento

| Ruolo | Chi è |
|---|---|
| Motore (processor) | V6 Attesti: sessioni, checkpoint d'identità, esiti firmati, evidenze |
| Piattaforma formativa (titolare o sub-titolare) | Formanext, o l'erogatore whitelabel (es. Generali) |
| Corsista | Fa l'enrollment facciale e le verifiche sul proprio dispositivo |

Due modalità di distribuzione: **app whitelabel** a marchio del cliente oppure
**SDK** da incorporare nell'app esistente del cliente (via più veloce per il
whitelabel vero: la piattaforma non cambia UX).

## 3. Architettura

```mermaid
flowchart LR
    A[Piattaforma formativa<br>es. Formanext] -- API REST / webhook<br>sessione + soglie --> B[Identity Engine<br>backend whitelabel]
    B -- push / deep link --> C[App corsista<br>sensore facciale]
    C -- verifica facciale 1:1 + liveness<br>solo sul device --> C
    C -- esito firmato JWS --> B
    B -- callback: resoconto,<br>allarmi, hash-chain --> A
    B -- ancoraggio temporale --> D[Archivio evidenze]
```

**Flusso operativo.** La piattaforma apre la sessione via API (iscritto,
corso, soglie richieste). Il corsista fa l'**enrollment facciale** sul
proprio telefono (idealmente ancorato a un atto d'identità: video-ID o SPID).
Durante il corso il motore interpella il telefono a intervalli scelti dal
corso: ogni checkpoint è una **verifica facciale 1:1 + liveness** che gira
sul device — il template biometrico non esce mai dal telefono. L'app
restituisce solo l'esito firmato (verificato / non verificato / allarme con
motivo). Al termine, callback con il resoconto: punteggio di continuità
d'identità, eventi, catena di hash con timestamp, pronto per l'attestato.

**Perché il facciale è la soluzione giusta per questo problema**: è l'unico
sensore che risponde direttamente alla domanda "è Antonio?" per tutta la
durata del corso. Le biometriche del dispositivo (Face ID via passkey)
dicono "c'è il proprietario del telefono"; il facciale con matching contro
l'enrollment iniziale dice "c'è Antonio" — anche nel caso, da coprire, del
telefono consegnato a un altro.

**Anti-frode per checkpoint**: l'istantine casualità dei checkpoint (modalità
`random`: gli orari li sceglie il motore e non li sa né il corsista né la
piattaforma) rende la delega non pianificabile; il matching 1:1 contro
l'enrollment la rende inutile; la liveness smaschera foto/video/maschere.

**Durante la lezione a video (FAD/e-learning).** Antonio apre il modulo del
corso su Formanext dal telefono: prima di partire, una schermata rapida —
"Corso con identità certificata: durante il video riceverai alcune
verifiche" — e l'enrollment del volto se è la prima sessione (10 secondi,
template mai fuori dal device). Poi guarda il video come al solito: l'app V6
Attesti sta in ascolto sullo sfondo con la protezione armata (screen-share,
emulator, root). A un istante scelto a caso dal motore — diciamo 10:47 —
arriva la notifica "Verifica d'identità: hai 10 minuti"; se la piattaforma ha
integrato il mini-SDK JS, il player mette in pausa da solo. Antonio tocca,
il telefono fa la verifica: video-selfie di 2–3 secondi, face 1:1 contro
l'enrollment + liveness interamente on-device, nessuna immagine in transito.
Esito firmato JWS al motore → evento in catena. Visto verde: un segno di
spunta e il video riprende (interruzione totale ~15 secondi, di solito 4–6
volte al giorno). Se Antonio ignora la notifica fino a fine finestra →
checkpoint `non_verificato` (motivo `fuori_finestra`), il punteggio di
continuità scende; se scende sotto soglia o arriva un allarme (screen-share
durante la verifica, tentativo di replay) → `allarme_grave` in tempo reale a
Formanext e sessione sospesa. A fine corso il resoconto con catena e link di
verifica, poi l'attestato a N parti. Variante in aula: stesso meccanismo,
il checkpoint arriva come notifica/deep link sul telefono anche in presenza.

**Variante più comune: lezione sul computer, verifiche sul telefono.**
Antonio segue il modulo FAD sul PC: la piattaforma mostra un **QR code di
accoppiamento** (o passa il deep link della sessione) che lui scansiona col
telefono → enrollment + binding telefono↔sessione in 30 secondi, una volta
sola. Da lì la sessione vive **sul telefono**: i checkpoint arrivano come
notifica push a istante casuale e la verifica facciale gira sul telefono —
dove comunque serve la fotocamera. Sul PC non c'è nulla da installare: il
mini-SDK JS (facoltativo) serve solo a far comparire un badge "verifica in
corso" e un conto alla rovescia, e a rilevare lo screen-share lato browser.
Con la Generazione 1 (PWA) esiste anche la via senza telefono: la verifica
può girare **sulla webcam del PC** con lo stesso processing on-device nel
browser — ma il telefono resta il sensore consigliato perché è personale,
porta sempre dietro la biometria del proprietario e non si presta a essere
condiviso come il PC di azienda. Limite onesto dello scenario PC+telefono:
la biometria prova che Antonio c'è sul telefono a quell'istante, non che i
suoi occhi siano sul monitor — la copertura si completa con lo screen-share
detect lato browser e, se il cliente lo chiede, con le domande di contenuto
complementari.

## 4. Cosa V6 ha già (inventario senza erpv6)

Mattoni nei due repo V6, tutti in produzione:

| Mattone | Stato | Dove |
|---|---|---|
| Certificato di firma v2: catena di hash, multi-firmatario con IP e ordine, QR di verifica (`V6SIGN\|<cid>\|<radice>`) | ✅ attivo | V6 Sign (`docs/V6-SIGN-STATO.md`) |
| Ancoraggio temporale OTS su Bitcoin nel `finish()` (4 calendar, prova `.ots` in cache e in email) | ✅ attivo | V6 Sign (`/api/sign/ots/*`) |
| Verifica identità SPID/CIE via OIDC: attestazione in catena, `requireIdentity`, 403 server-side | ✅ implementata | `pwa-v6-document` (`docs/FASE2-IDENTITA.md`) |
| Inviti HMAC monouso + gate d'ordine (`seq`/`signers`, fino a 20 firmatari) | ✅ attivo | `pwa-v6-document` |
| Documenti dalla chat a N parti (fino a 20, marcatore "io" risolto dal registro) | ✅ attivo | V6 Chat + `pwa-v6-document` |
| Bot di stanza, stato guidato, audit S3 append-only | ✅ attivo | V6 Chat |
| Passkey/WebAuthn lato client (registrazione e verifica locale) | ✅ attivo | V6 Chat (`biometria.ts`) |
| Sessioni di corso con checkpoint d'identità + esiti JWS + callback | ❌ da costruire | V6 Attesti (Fase 1) |
| Enrollment e verifica facciale 1:1 + liveness on-device | ❌ da costruire | V6 Attesti (Fase 2, SDK) |

Manca dunque solo il **motore** (sessioni/checkpoint/esiti) e il **sensore
facciale**: le evidenze firmate, la catena di hash, l'ancoraggio temporale,
l'identità legale (SPID/CIE) e la firma degli attestati esistono già.

## 5. Contratto API minimo (3 endpoint + callback)

Contratto stabile mentre il sensore evolve: **il sensore è sostituibile, il
motore no**. Specifica completa con i JSON di richiesta/risposta (anche per
l'emissione dell'attestato e la verifica pubblica):
`docs/V6-ATTESTI-API-SPEC.md`.

Autenticazione: HMAC per-tenant in MVP (stesso schema degli inviti V6 Sign)
e OAuth2 client-credentials/mTLS per i clienti enterprise; payload firmati
**JWS**; `session_id` con idempotenza chiave.

1. **`POST /api/v1/sessions/init`** — la piattaforma apre la sessione:
   `{ corsista_ref, corso_ref, checkpoints: {count, modalita: random|finestre|fissi}, soglia_continuità, branding? }`
   → il motore risponde con l'identificatore di sessione e il deep link/push
   verso l'app del corsista (dove fa l'enrollment se è la prima volta).
2. **`POST /api/v1/sessions/result`** — il sensore consegna l'esito firmato
   JWS del checkpoint: `{ session_id, checkpoint, esito: verificato|non_verificato|allarme, motivo?, contatore, match_score? }`
   → il motore verifica la firma, aggiunge l'evento alla catena, risponde con
   l'hash di catena aggiornato. Il `contatore` crescente smaschera i replay;
   il `match_score` (soglia decisa per-tenant) resta nel resoconto, mai
   l'immagine.
3. **`POST /api/v1/sessions/alarm`** — eventi anomali del device
   (root/jailbreak/emulator, screen-sharing, screenshot durante il checkpoint,
   tentativo di replay): come `result` ma con `esito: allarme`; il resoconto
   li segnala sempre.
4. **Callback verso la piattaforma** (al termine o su allarme grave): resoconto
   con punteggio di continuità d'identità, elenco eventi, catena di hash e
   link di verifica dell'attestato.

**L'esito non contiene biometria**: solo asserzioni firmate e punteggi.
È questo che rende l'API accettabile per un cliente bancario.

## 6. Il sensore: due generazioni, stessa API

**Generazione 1 — PWA con passkey biometriche (subito).**
Enrollment: registrazione di una passkey con **public key server-side** (la
biometria odierna di V6 Chat è solo serratura locale: per il motore serve la
verifica server-side). Ogni checkpoint è una challenge WebAuthn con **user
verification** richiesta: il telefono si sblocca solo col volto/dito di chi
ha registrato la passkey. Prova crittografica non esportabile, zero app da
installare, funziona già su iOS/Android/desktop. Limite onesto: dimostra che
c'è "il proprietario del telefono", non fa il matching contro un'enrollment
facciale V6 — copre bene il caso ordinario, non la consegna del telefono.

**Generazione 2 — SDK facciale nativo (la soluzione completa).**
App/SDK con **face 1:1 contro l'enrollment iniziale + liveness** interamente
on-device (Secure Enclave/StrongBox), ancoraggio dell'enrollment a un atto
d'identità (video-ID o SPID/CIE), anti-tamper (root/jailbreak/emulator,
screen-sharing bloccato durante i checkpoint), re-enrollment una sola volta al
cambio device. È il tier che risponde pienamente a "è Antonio?" anche col
telefono in altre mani, e quello che si vende a banche, assicurazioni ed esami
a distanza.

Nota di architettura: il **matching server-side** (foto/video inviati al
server e confrontati lì) scarta d'ufficio: la biometria lascerebbe il device,
con GDPR a categoria speciale, DPIA molto più pesante e una storia di privacy
debole da raccontare — esattamente ciò che il moat edge promette di evitare.

## 7. Gestione cambio device

Il template biometrico è locale al device: il cambio telefono richiede un
**re-enrollment** (una sola volta, con video-ID o SPID/CIE; in Generazione 1,
una nuova passkey con verifica SPID). Va previsto nel prodotto e nel DPIA,
non improvvisato.

## 8. Compliance

- **GDPR/whitelabel**: con il whitelabel i titolari si moltiplicano (Generali,
  l'erogatore, …); V6 resta **processor** e responsabile del motore. Serve un
  DPIA template per-tenant e una matrice "chi tratta cosa" pronta per gli
  audit: ogni cliente bancario/assicurativo la chiederà. Il DPIA facciale è
  più pesante di quello passkey: trattare biometria come categoria speciale
  on-device (nessuna trasmissione) è l'argomento che lo rende sostenibile.
- **eIDAS**: attestato firmato con **FEA** (art. 26, scelta già presa in
  V6 Sign) + identità certificata SPID/CIE all'enrollment dove richiesta.
  Ancoraggio temporale: OTS già attivo; per il tier bancario si aggiunge un
  **timestamp qualificato (QTSP, RFC 3161)** come fonte aggiuntiva.
- **Minimizzazione**: esiti senza biometria, errori OIDC come motivo generico
  senza PII nei log (pattern già in uso in V6 Sign).
- **Base giuridica del punteggio**: il "punteggio di continuità" va descritto
  nel DPIA come valutazione tecnica di completezza delle prove d'identità,
  non come profiling del comportamento.

## 9. Roadmap del pilota

| Fase | Cosa | Dipendenze |
|---|---|---|
| 1 | Motore minimale: `sessions/init` + checkpoint + esiti in catena di hash + callback; sensore = PWA con passkey server-side (user verification) | nessuna — impalcatura nuova app nel monorepo |
| 2 | SDK facciale nativo: enrollment 1:1 + liveness on-device, anti-tamper, re-enrollment con video-ID/SPID; sensore sostituto dietro la stessa API | scelta partner biometrico on-device |
| 3 | Attestato a N parti (corsista → formatore → ente) via flusso documenti già attivo + link di verifica | Fase 1-2 |
| 4 | Connettore Formanext (webhook HMAC / polling / CSV) + push-back dell'attestato nella loro scheda corsista | specifiche API Formanext |
| 5 | Timestamp qualificato QTSP + DPIA per-tenant asciugato coi primi audit | primo cliente bancario |

Nota: la fase 2 (facciale) è anticipata rispetto a un'ipotesi "prima tutte le
API, poi il sensore" perché **il facciale è il prodotto**: senza continuità
d'identità il motore da solo non risponde alla domanda del cliente.

## 10. Mercato e moat

Mercato naturale: banche e assicurazioni (formazioni obbligatorie con
attestati opponibili), certificazioni professionali, esami a distanza,
qualsiasi LMS/HR. Il moat è la combinazione **biometria edge (mai fuori dal
device) + esiti firmati con catena di hash + ancoraggio temporale + DPIA
pronto**, che il proctoring classico (basato su video server-side) non offre
né in privacy né in costo — e che in V6 è per metà già costruita per la firma.

## 11. Partner biometrico: opzioni a costo zero per il pilota

Premessa onesta: **la biometria certificata "gratis in produzione" non
esiste** — gratis sono lo sviluppo, il test e il pilota; si paga quando va in
ercizio (pochi centesimi a verifica, già inside del prezzo del prodotto).

### Commerciali con account/trial gratuito

| Candidato | Cosa trovi gratis | Quando paghi | Certificazione |
|---|---|---|---|
| **FaceTec** | Developer account gratuito self-service (niente sales call): SDK iOS/Android/Browser, app demo, testing API. Il **3D:3D face matching è gratis** anche per i clienti | Solo il **3D Liveness** è a consumo, con minimo mensile | iBeta L1+L2 (ISO 30107-3), test injection 2025 |
| **Innovatrics (DOT/IDV)** | App demo + trial license su richiesta, componenti web auto-capture su GitHub | Licenza SDK in produzione | NIST FRTE top-ranked, liveness iBeta L2 |
| **KBY-AI / Faceplugin** | Trial SDK su GitHub con server demo pubblico | Licenza in produzione (prezzi PMI) | Nessuna ISO indipendente |

### Open source (gratis davvero, con cautela)

| Opzione | Licenza | Limite |
|---|---|---|
| **Silent-Face-Anti-Spoofing** (MiniVision) + varianti MiniFASNet (~600KB) | Apache 2.0 | Solo liveness, niente matching, niente certificazione |
| **Faceplugin Open-Source-Face-Liveness-Detection-SDK** | **MIT-0, uso commerciale libero**, MobileNetV2 su CPU, on-premise | Liveness base (foto/video/schermo), non attacchi 3D sofisticati |
| **InsightFace** (matching 1:1 di livello top) | Codice **MIT commerciale OK**; i **modelli pre-addestrati (buffalo) sono solo non-commerciali** → per prodotto serve licenza loro o modelli propri | Liveness RGB opzionale, non certificata |
| **TensorFlow.js / MediaPipe nel browser** | Apache 2.0 | Matching + liveness a sfide (blink/gira la testa) **interamente on-device nella PWA**, senza app nativa: robustezza inferiore, zero costi e zero store |

### Piano a tre strati (tutti gratuiti al pilota)

1. **Strato 0 — Passkey (€0 assoluto)**: user verification biometrica con
   public key server-side, già in roadmap come Generazione 1. Gratis per
   sempre, copre il caso ordinario.
2. **Strato 1 — PWA + open source on-device (pilota tecnico, €0)**:
   MediaPipe/TensorFlow.js nel browser per enrollment e matching 1:1 +
   liveness a sfide (MiniFASNet portato on-device). Non è "bancario", ma fa
   girare il pilota reale con Formanext a costo zero e valida il motore
   (sessioni, esiti JWS, catena).
3. **Strato 2 — FaceTec dev account (€0 oggi, il serio domani)**: integrazione
   dell'SDK vero col testing API gratuito da subito; l'unica voce a pagamento
   (liveness a consumo) si attiva solo al passaggio in produzione.

Vantaggio del percorso: il **contratto API del motore non cambia mai** — al
pilota risponde il sensore open source, al cliente bancario risponde FaceTec,
e nessuno se ne accorge. La scelta del partner definitivo si fa solo alla
Fase 2 della roadmap, coi dati del pilota in mano.

## 12. Aperti (serve dal committente)

- [ ] Confermare il piano a tre strati (passkey → open source → FaceTec) come
      percorso del sensore per il pilota
- [ ] Specifiche API di Formanext (o un export di prova del loro registro presenze)
- [ ] Primo corso pilota: ente, numero corsisti, soglie di continuità
- [ ] Atto d'identità per l'enrollment: video-ID o SPID/CIE (connettore già
      implementato lato firma)
- [ ] QTSP per il timestamp qualificato (Aruba/InfoCert/Namirial: preventivo)
- [ ] Decidere il nome commerciale e il marchio whitelabel del primo cliente
