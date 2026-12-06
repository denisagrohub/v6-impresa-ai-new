# Login V6 come IdP OIDC — Specifica di riferimento

Documento di specifica per il futuro "Login V6": il servizio di autenticazione unico del V6, basato su Odoo, che espone **OpenID Connect (OIDC)** con discovery. V6 Chat (Synapse) è il primo client confermato; V6 Gestione, V6 Sign e le app future sono client attesi.

Stato: proposta / da confermare prima dello sviluppo.

## 1. Ruoli

- **IdP (Identity Provider)**: Login V6 su Odoo. È l'unico posto dove vivono credenziali, TOTP, recupero account (cfr. commit "Accesso V6 con più metodi, fase 4").
- **RP (Relying Party / client)**: ogni app V6 che delega il login. Primo client: V6 Chat (Synapse, via `oidc_providers` già predisposto in `v6chat/synapse/start.sh`).

## 2. Requisito primario

Il Login V6 **deve esporre OIDC con documento di discovery**:

- `GET /.well-known/openid-configuration` — documento di discovery standard.
- Odoo 18 nativamente non emette token OIDC: serve un modulo provider OIDC per Odoo (soluzione preferita per time-to-value) oppure implementazione degli endpoint dentro `erpv6_api_gateway` (soluzione da valutare solo se il modulo comunitario non copre i requisiti).
- HTTPS obbligatorio su tutto il dominio IdP.

## 3. Endpoint minimi

| Endpoint | Note |
|---|---|
| `/.well-known/openid-configuration` | Discovery; elenca authorize, token, userinfo, jwks |
| `/authorize` | Authorization Code + PKCE (S256 obbligatorio) |
| `/token` | `authorization_code` e `refresh_token` |
| `/userinfo` | Restituisce i claim di §5 |
| `/jwks.json` | Chiavi di firma (RS256) |

Flussi richiesti: **Authorization Code + PKCE**. Implicit e password grant: vietati.

## 4. Client registrati

Primo client da registrare lato IdP:

- **V6 Chat (Synapse)**
  - `client_id` / `client_secret`: generati lato IdP, inseriti poi nelle env var Render (§7).
  - Redirect URI: `https://<dominio-synapse>/_synapse/client/oidc/callback` (temporaneo: `https://v6chat-synapse.onrender.com/_synapse/client/oidc/callback`).
  - Scopes: `openid profile email`.

## 5. Claim

| Claim | Sorgente Odoo | Vincoli |
|---|---|---|
| `sub` | `res.users.id` | stabile, mai riusato |
| `preferred_username` | `res.users.login` | minuscolo, senza spazi: diventa il localpart Matrix (`@login:server`) |
| `name` | display name `res.users` | mostrato in chat |
| `email` | email utente | opzionale, mai visibile ad altri utenti |

**Vincolo forte**: `preferred_username` deve essere già normalizzato alla creazione dell'utente (il login Matrix non si può cambiare dopo).

## 6. Token e sessioni

- Access token: JWT RS256, durata consigliata 15 minuti.
- Refresh token: durata 30 giorni, rotazione a ogni uso.
- ID token: durata 15 minuti, `aud` = client_id, `nonce` verificato.
- Logout: supporto a logout frontend (end-session) con redirect; revoca refresh token alla disattivazione dell'utente Odoo.
- Un utente **disattivato in Odoo** deve perdere l'accesso a tutti i client: la revoca parte da `res.users.active=False` (webhook o verifica al refresh).

## 7. Collegamento con V6 Chat

Al momento dell'attivazione, sul servizio Render `v6chat-synapse`:

- `V6CHAT_OIDC_ISSUER` = URL base del Login V6 (quello che serve la discovery).
- `V6CHAT_OIDC_CLIENT_ID` / `V6CHAT_OIDC_CLIENT_SECRET` = credenziali del client §4.
- Riavvio: la config Synapse è rigenerata da `v6chat/synapse/start.sh`.

L'account admin con password resta come **break-glass**: non eliminarlo mai, non usarlo per l'uso quotidiano.

## 8. Note di adozione

- Ordine del lavoro: (1) IdP OIDC funzionante e testato con un client di prova; (2) registrazione client V6 Chat; (3) env var + riavvio; (4) verifica login e provisioning automatico account.
- Regola di scope: l'IdP emette identità; i permessi (tavoli, ruoli chat) restano competenza del singolo client — l'IdP non sa nulla dei tavoli V6 Chat.
