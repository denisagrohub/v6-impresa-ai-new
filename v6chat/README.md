# V6 Chat

Messaggistica interna V6 basata su Matrix: homeserver Synapse + **PWA custom** (`apps/impresa`, route `/chat`) + client Element Web di cortesia.

## La PWA (dentro apps/impresa, route /chat)

La vera interfaccia di V6 Chat vive in `apps/impresa`, come le altre PWA del gruppo V6 (stesso schema di /sign e /app):

- URL: `https://www.v6impresa.it/chat` — stesso dominio della piattaforma, deploy unico Vercel.
- Codice: route Next.js `apps/impresa/src/app/chat/`, componenti `src/components/chat/`, libreria Matrix `src/lib/chat/` (client via REST, nessuna dipendenza extra).
- Assets PWA: `apps/impresa/public/chat/` (manifest con scope `/chat`, service worker `/chat/sw.js`, icone).
- Middleware: `/chat` in `PUBLIC_PATHS` — l'app gestisce da sola i propri accessi (login chat verso l'homeserver), separata dalla sessione impresa.

- Login con credenziali chat verso l'homeserver (`NEXT_PUBLIC_V6CHAT_HOMESERVER`, default `https://v6chat-synapse.onrender.com`).
- Vista **Tavoli**: gli spazi privati in cui l'utente è stato invitato; chi non è invitato non vede l'esistenza del tavolo.
- Dentro un tavolo: chat di lavoro (room) con titolo-lavoro e creazione di nuove chat ("Nuova chat di lavoro").
- Chat real-time via long-polling `/sync`, invio messaggi, raggruppamento, date in italiano.
- PWA installabile (manifest, service worker, icone, standalone), mobile-first con sidebar drawer.
- Le room cifrate vengono segnalate ma non decodificate: creare le chat da V6 Chat (non cifrate) o da Element disattivando la cifratura.

Deploy: insieme a apps/impresa su Vercel (stesso progetto). Env var da impostare sul progetto Vercel di impresa: `NEXT_PUBLIC_V6CHAT_HOMESERVER` (URL homeserver Render), `NEXT_PUBLIC_V6CHAT_VAPID_PUBLIC_KEY` e `NEXT_PUBLIC_V6CHAT_PUSH_GATEWAY` (per le notifiche, vedi sotto).

## Deploy homeserver su Render

Il blueprint `render.yaml` nella root crea due servizi:

1. **v6chat-synapse** (Web Service Docker, piano Starter): homeserver Matrix con disco persistente su `/data` (database, media, chiavi).
2. **v6chat-web** (Web Service Docker, piano Starter): client Element Web con branding V6 Chat (client di cortesia per admin e supporto).

### Passi

1. Render Dashboard → New → Blueprint → seleziona il repo. Conferma i nomi dei due servizi (es. `v6chat-synapse`, `v6chat-web`): i domini temporanei sono `https://<nome>.onrender.com`.
2. Alla prima creazione ti chiede gli env var `sync: false`:
   - `v6chat-synapse` → `SYNAPSE_SERVER_NAME` = dominio temporaneo del servizio, es. `v6chat-synapse.onrender.com` (senza `https://`).
   - `v6chat-web` → `V6CHAT_HOMESERVER_URL` = `https://v6chat-synapse.onrender.com`, `V6CHAT_SERVER_NAME` = `v6chat-synapse.onrender.com`.
3. Deploy. La prima esecuzione di Synapse genera `homeserver.yaml` (registrazione chiusa) e le chiavi sul disco persistente.

**Importante**: `SYNAPSE_SERVER_NAME` definisce gli ID utente (`@nome:server`) e non si può cambiare dopo: se in futuro passi a un dominio vero (es. `chat.tuodominio.it`), per cambiare server_name serve reiscrivere gli account. Per la prova coi domini temporanei va bene così.

## Creare gli account

La registrazione pubblica è chiusa: gli account si creano via shared secret. Recupera `registration_shared_secret` dal file `/data/homeserver.yaml` (Render Shell → `cat /data/homeserver.yaml`), poi da qualsiasi macchina:

```bash
v6chat/scripts/create_user.sh https://v6chat-synapse.onrender.com <shared_secret> tony <password> admin
```

L'ultimo argomento è `admin` o `notadmin`.

## Chi può fare cosa (governance)

Il default di Matrix lascia l'invito a livello 0: **chiunque sia dentro** un tavolo potrebbe invitare chiunque abbia un account. Per una chat aziendale non va bene, quindi i tavoli si creano sempre con i poteri enterprise (nella PWA con il bottone "Nuovo tavolo", da terminale con lo script `tavolo.sh`): creatore e amministrazione a 100, membri a 0, **invito/kick/ban a livello 50**, creazione di chat di lavoro dentro il tavolo aperta a tutti i membri.

I ruoli si assegnano **dall'app** (pannello "Organizzazione", visibile al super amministratore e agli amministratori di reparto) e vivono in un **registro su Synapse**: eventi di stato `it.v6.chat.ruolo` in una stanza `#v6chat-registro:<server>` letta e scritta dal bot (`V6CHAT_BOT_TOKEN`). Synapse ha disco persistente, quindi i ruoli sopravvivono ai riavvii del servizio API (la cui RAM è volatile su Render free). La verifica è comunque lato server (whoami sull'homeserver col token di sessione): il client non dichiara mai il proprio ruolo.

La gerarchia è **superadmin > admin (reparto) > chief > agente**, più **esterno** per le controparti. Le env restano solo la fondazione e l'infrastruttura del servizio API V6 (quello su Render che serve anche V6 Sign):

- `V6CHAT_ADMIN_UTENTI` — la **fondazione**: i superadmin permanenti (es. `@denis:v6chat-synapse.onrender.com`), separati da virgole o spazi. Il superadmin di fondazione non si può demuovere dall'app (tetto di sicurezza: c'è sempre almeno un proprietario del sistema);
- `V6CHAT_CHIEF_UTENTI` — facoltativa: chief di fallback se il registro è irraggiungibile;
- `V6CHAT_BOT_TOKEN` — access token di un account bot che legge/scrive il registro e, se **server admin**, fornisce le statistiche organizzazione (tavoli e chat per admin/chief) via admin API Synapse;
- `V6CHAT_REGISTRATION_SECRET` — lo shared secret di registrazione Synapse, per creare gli account esterni dall'app;
- `GROQ_API_KEY` o `MISTRAL_API_KEY` — l'assistente AI del debrief: **Groq** (llama, endpoint OpenAI-compatibile) ha la precedenza, Mistral è la riserva; `GROQ_MODEL` cambia modello. Il super amministratore può scegliere **motore e chiave per ogni reparto** dal pannello Organizzazione (salvate nel registro, la chiave non torna mai al client);
- `V6CHAT_HOMESERVER` — facoltativa (default `https://v6chat-synapse.onrender.com`).

Chi non è in nessuna lista è un **agente**: partecipa ai tavoli dove è stato invitato e crea chat di lavoro, ma non crea tavoli e non invita nessuno.

### Matrice assegnazione ruoli (pannello Organizzazione)

- **Super amministratore**: assegna qualsiasi ruolo a chiunque, in qualsiasi reparto (compresi gli amministratori di reparto) e tocca anche la fondazione;
- **Amministratore di reparto**: assegna solo chief/agente/esterno **nel proprio reparto** e vede le statistiche del proprio reparto;
- L'auto-modifica del proprio ruolo è bloccata a livello endpoint.

Quando una controparte esterna viene creata dall'app, entra nel registro come `esterno` nel reparto di chi l'ha creata: in app vede solo il suo tavolo bianco e la sua chat (che le si apre direttamente), e i tavoli bianchi hanno colore e badge dedicati per tutti.

| Azione | Amministrazione | Chief agent | Agente |
|---|---|---|---|
| Creare account aziendali | ✅ (script `create_user.sh`) | ❌ | ❌ (registrazione chiusa) |
| Creare account esterni (controparti) | ✅ (dall'app o script) | ✅ (dall'app, tavolo bianco) | ❌ |
| Creare un tavolo | ✅ (bottone "Nuovo tavolo") | ✅ (bottone "Nuovo tavolo") | ❌ |
| Invitare nel proprio tavolo / nelle chat | ✅ (livello 100) | ✅ (livello 100 nei tavoli che crea) | ❌ (livello 50 richiesto) |
| Creare chat di lavoro dentro un tavolo | ✅ | ✅ | ✅ |
| Vedere i tavoli e quante chat hanno | ✅ (solo i propri) | ✅ (solo i propri) | ✅ (solo i propri) |

Nota onesta: un agente con un client Matrix esterno potrebbe ancora **creare uno spazio proprio** — ma resta vuoto e invisibile agli altri finché qualcuno non viene invitato, e gli inviti nei tavoli esistenti restano bloccati dai poteri. Gli estranei non possono autoregistrarsi: ogni account esterno esiste solo se amministrazione o chief lo creano.

### Creare un tavolo con i poteri enterprise

**Dall'app (consigliato)**: bottone "Nuovo tavolo" nella schermata Tavoli — nome, descrizione, agenti scelti dalla rubrica e, per il tavolo bianco, la controparte esterna (l'account viene creato al momento con password generata).

### Rubrica del telefono (controparte esterna)

Su Android/Chrome (anche come PWA installata) il dialog "Nuovo tavolo" mostra **"Scegli dalla rubrica del telefono"** (Contact Picker API): si seleziona il contatto, il nome utente dell'account si precompila da email o nome (con le regole del server: `a-z0-9._-`) e, una volta generata la password, le credenziali si inviano con un tap via **email** o **WhatsApp** al contatto scelto. Su iOS Safari l'API non esiste: il pulsante non compare e i dati si inseriscono a mano.

### Rubrica aziendale e presenza (chi è online)

La sidebar ha una voce **Rubrica**: l'elenco dei colleghi (fondazione + registro ruoli) con ruolo, reparto e lo **stato di attività** — pallino verde = online adesso, ambra = assente, grigio = offline, con «Ultimo accesso 5 min fa / oggi alle 14:32». È la **presenza Matrix** dello standard (la stessa base tecnica di «online» e «ultimo accesso» di WhatsApp/Telegram), aggiornata ogni minuto mentre la rubrica è aperta. Toccare un nome apre la **chat diretta**: se esiste già una chat con solo quella persona la riapre invece di crearne un'altra.

Note oneste:
- la presenza misura l'**attività**, non l'installazione: Matrix non espone «ha l'app installata»; una persona attiva di recente appare come tale, chi non si è mai collegato mostra «—»;
- l'amministratore di reparto vede nella rubrica il proprio reparto (più superadmin e senza reparto); gli altri vedono tutta l'azienda;
- se l'homeserver ha la presenza disattivata la rubrica funziona uguale, solo senza pallini (mostra «—» al posto dell'ultimo accesso).

**Da terminale (script)**:

```bash
# 1. crea il tavolo (spazio privato, invito riservato all'amministrazione)
v6chat/scripts/tavolo.sh crea https://v6chat-synapse.onrender.com <admin_user> <password> 'Commerciale' 'Trattative e clienti'
# 2. crea la prima chat di lavoro dentro il tavolo
v6chat/scripts/tavolo.sh chat https://v6chat-synapse.onrender.com <admin_user> <password> '<tavolo_id>' 'accessondata room'
# 3. invita gli agenti (con o senza il suffisso @nome:server)
v6chat/scripts/tavolo.sh invita https://v6chat-synapse.onrender.com <admin_user> <password> '<tavolo_id>' marco giulia
```

## Debrief di chat e call Meet

Ogni chat è una discussione su un argomento: a tre **gate** la chat propone il **debrief**, un riassunto strutturato (Contesto / Decisioni / Azioni / Aperti) che resta nel documento della chat:

1. **Discussione ricca** — dopo 40 messaggi senza debrief appare un banner "Prepara il debrief";
2. **Aggiornamento** — dopo il debrief, con nuovi messaggi, la versione successiva è un **debrief aggiornato**: l'assistente riceve anche il precedente ed evidenzia cosa è cambiato (nuove decisioni, azioni completate, nuovi aperti);
3. **Call** — il bottone **📅 Programma** non chiama subito: apre il dialog di programmazione (titolo, domani 10:00–11:00 come default, partecipanti della chat, email cliente facoltative); alla conferma il server registra la call come stato `it.v6.call.programmata` (chat + registro, con annuncio del bot) e si apre **Google Calendar precompilato** con il Meet generato al salvataggio dell'evento. A **fine + 30 minuti** il bot scrive in chat il promemoria del debrief (precisione ± minuti, dipende dai ping di risveglio del servizio API);
4. **Chiamata interna** — nelle chat 1:1 il bottone **📞 Chiama** apre una chiamata WebRTC audio direttamente nell'app (signaling via eventi Matrix `m.call.*` nella room, STUN Google): al riattacco la chat propone il debrief.

Chi scrive il debrief è il **bot V6** (`V6CHAT_BOT_TOKEN`): l'app lo invita in ogni chat che crea, legge il transcript e pubblica il riassunto come messaggio `it.v6.debrief` con numero di versione. La generazione usa l'**API Mistral** (`MISTRAL_API_KEY` sul servizio API, model `mistral-small-latest`). Senza chiave AI il flusso funziona uguale ma il debrief si scrive **a mano** dal dialog in app (fail-open) — oppure si scarica il **PDF compilabile** (AcroForm, `POST /api/chat/debrief/pdf`) per compilarlo fuori dall'app e archiviarlo con la pratica.

Note:
- le chat esistenti **prima** del bot non lo hanno dentro: per il debrief automatico va invitato a mano (l'app suggerisce l'ID del bot);
- chi chiede il debrief deve essere nella chat (verifica lato server col suo token) e c'è un rate limit per IP;
- senza `MISTRAL_API_KEY` il server risponde `ai_non_configurata` e l'app apre il dialog di scrittura manuale col PDF compilabile;
- il promemoria del debrief a fine+30min è gestito da uno sweeper sul servizio API che gira a ogni ping di `/api/health` (throttato a 60s): la precisione è ± minuti e dipende da ping esterni (cron-job.org ogni 5–10 min consigliato su Render free).

### V6 Call (fase futura)

La roadmap del telefono aziendale V6 (fork Linphone con pelle V6, provisioning QR, account store, licenza) è in [docs/V6-CALL.md](docs/V6-CALL.md).

### Calendario V6 (doppio calendario) e allegati

- Ogni call programmata vive nel registro con un **ID** e compare nella vista **Calendario** della sidebar (prossime e passate, con partecipanti, note e apri chat): è il calendario **V6**. Il bottone "Mio calendario" su ogni call apre il link Google precompilato: è il calendario **personale**, con Meet generato al salvataggio.
- Le chat accettano **allegati** (📎 nel composer, max 10 MB): file, immagini, audio e video caricati sul homeserver con **media autenticato** — il download esce solo a chi ha la sessione (il PDF compilato del debrief si può allegare al thread a mano).

## Invitare gli agenti ai tavoli

Il metodo consigliato è lo script `tavolo.sh` (sezione sopra). Da Element Web (loggati come admin) si può fare a mano, ma attenzione: gli spazi creati da Element hanno i poteri di default, dove ogni membro può invitare. Se usi Element, dopo la creazione alza il livello di invito dalle impostazioni della room (Impostazioni → Autorizzazioni → "Invita" → Moderatore).

Chi non è invitato non vede l'esistenza del tavolo.

## App-first: uso da telefono

I consulenti installano **Element X** (Android/iOS) e al login scelgono l'opzione "altro server" indicando `https://v6chat-synapse.onrender.com`. Le notifiche push passano dal gateway ospitato di Element e funzionano senza configurazioni extra: per il pilot è sufficiente. Quando il sistema diventa produzione, la via enterprise è un push gateway self-hosted (Sygnal) con credenziali Firebase/APNs proprie.

## SSO (OIDC)

Facoltativo. L'IdP previsto è il futuro **Login V6** (Odoo come provider OIDC): la specifica di riferimento è [docs/LOGIN-V6-IDP-OIDC-SPEC.md](../docs/LOGIN-V6-IDP-OIDC-SPEC.md). Per attivare il login SSO si aggiungono tre env var al servizio `v6chat-synapse` nella dashboard Render e si riavvia:

- `V6CHAT_OIDC_ISSUER` — es. `https://<provider>/realms/v6`
- `V6CHAT_OIDC_CLIENT_ID`
- `V6CHAT_OIDC_CLIENT_SECRET`

Con SSO attivo la schermata di login mostra il pulsante "V6 SSO" accanto a password; gli account vengono provisionati al primo login. Finché le var non sono impostate, resta solo l'accesso con password.

## Retention messaggi

Attiva di default: i messaggi più vecchi di **365 giorni** vengono eliminati con job di purge automatici. Si cambia con l'env var `V6CHAT_RETENTION_DAYS` sul servizio `v6chat-synapse` (minimo gestito dal server: 7 giorni, massimo 730). Le room possono avere retention proprie più strette, mai più larghe del massimo.

## Notifiche push

Le notifiche a PWA chiusa passano da tre pezzi che funzionano insieme:

1. **PWA** (`apps/v6chat`): il bottone "Attiva le notifiche" nella sidebar chiede il permesso al browser, si iscrive al push con la chiave VAPID (`NEXT_PUBLIC_V6CHAT_VAPID_PUBLIC_KEY`) e registra il pusher su Synapse verso il gateway (`NEXT_PUBLIC_V6CHAT_PUSH_GATEWAY`).
2. **Gateway** (`v6chat/push-gateway`, terzo servizio Render del blueprint): riceve le notifiche da Synapse sul protocollo push di Matrix e le inoltra via web-push al browser dell'agente. iOS richiede la PWA installata in home screen (iOS 16.4+).
3. **Service worker**: mostra la notifica; il tap sulla notifica apre la PWA direttamente sulla chat del messaggio.

**Catena di risveglio**: la PWA tiene sveglio il gateway finché c'è almeno un utente con l'app aperta (ping a `/health` all'apertura, al ritorno in primo piano, ogni 10 minuti e a ogni invio). Poiché per inviare un messaggio l'app è per forza aperta, il gateway è sempre sveglio nel momento in cui Synapse gli invia una notifica. Con entrambi i servizi su Starter la catena è superflua; diventa rilevante solo se si scende al piano free, dove il primo invio dopo una pausa lunga può comunque incontrare il cold start.

Setup una tantum:

- Genera le chiavi VAPID: `npx web-push generate-vapid-keys` (usarle una sola volta e custodirle: se cambiano, tutte le sottoscrizioni vanno rifatte).
- Sul servizio Render `v6chat-push-gateway`: `V6CHAT_VAPID_PUBLIC_KEY`, `V6CHAT_VAPID_PRIVATE_KEY`, `V6CHAT_VAPID_SUBJECT` (formato `mailto:...`) e `V6CHAT_GATEWAY_TOKEN` (un segreto a piacere: senza, il gateway accetta notifiche da chiunque e lo segnala nei log).
- Sulla PWA (Vercel o ambiente di deploy): `NEXT_PUBLIC_V6CHAT_VAPID_PUBLIC_KEY` (la pubblica), `NEXT_PUBLIC_V6CHAT_PUSH_GATEWAY` = URL del gateway Render (senza path finale) e `NEXT_PUBLIC_V6CHAT_GATEWAY_TOKEN` = lo stesso segreto del gateway (il client lo appende alla URL del pusher, che Synapse richiama così com'è).
- Se le env var non sono impostate, la PWA nasconde il bottone e funziona senza notifiche.

**Blindatura del gateway**: le notifiche in ingresso accettano il token via header `X-V6-Gateway-Token` o via query `?v6token=` (confronto timing-safe); dopo 60 richieste al minuto da uno stesso IP il gateway risponde 429. Un endpoint morto segnalato da web-push (404/410) viene rifiutato verso Synapse come da protocollo. Test: `node v6chat/tests/e2e-push-gateway.js`.

## Note operative

- Piano Starter obbligatorio per Synapse: il piano free va in sleep e la chat risulterebbe lenta al risveglio.
- Nessuna federazione: `trusted_key_servers: []`, il server è privato.
- Le immagini Docker sono pinnate a versione (Synapse `v1.166.0`, Element Web `v1.12.36`): gli upgrade sono deliberati, non automatici.
- Il cambio di dominio/domini custom si fa dopo, dal menu Settings → Custom Domains di Render, aggiornando `SYNAPSE_SERVER_NAME` solo se accetti di rigenerare gli account.
