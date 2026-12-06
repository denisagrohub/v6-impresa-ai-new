# V6 Chat

Messaggistica interna V6 basata su Matrix: homeserver Synapse + client Element Web con branding "V6 Chat".

## Deploy su Render

Il blueprint `render.yaml` nella root crea due servizi:

1. **v6chat-synapse** (Web Service Docker, piano Starter): homeserver Matrix con disco persistente su `/data` (database, media, chiavi).
2. **v6chat-web** (Web Service Docker, piano Starter): client Element Web con branding V6 Chat.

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

## Invitare gli agenti ai tavoli

Da Element Web (loggati come admin):

1. Nuovo spazio (il "tavolo") → privacy **privato, solo su invito**.
2. Dentro lo spazio crea le room di lavoro (es. "accessondata room").
3. Impostazioni spazio → Persone → Invita → `@tony:v6chat-synapse.onrender.com`.

Chi non è invitato non vede l'esistenza del tavolo.

## Note operative

- Piano Starter obbligatorio per Synapse: il piano free va in sleep e la chat risulterebbe lenta al risveglio.
- Nessuna federazione: `trusted_key_servers: []`, il server è privato.
- Il cambio di dominio/domini custom si fa dopo, dal menu Settings → Custom Domains di Render, aggiornando `SYNAPSE_SERVER_NAME` solo se accetti di rigenerare gli account.
