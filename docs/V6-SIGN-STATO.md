# Stato del lavoro — V6 Sign (aggiornato al 06/12/2026)

Documento di ripresa: tutto quello che è stato fatto e **solo quello che
manca** per ripartire. Se questa sessione si chiude, basta questo file.

---

## 1. Dove siamo

| Componente | Stato | Riferimento |
|---|---|---|
| Certificato di firma v2 (5 sezioni) + OTS dentro Sign + multi-firmatario + identità (parte 1 e flusso fase 2 client) | **Pushato** | PR #69 monorepo, branch `vibe/certificato-v2-f57faa`, commit `e5a16cf` → `f741c7b` → `c1992ee` → `9046ee4` → `69a5984` |
| Server `pwa-v6-document`: eventi di firma (store + `POST /app/invite/event` + `GET /app/invite/events`) | **PR #7** (aperta/mergiata dall'altra sessione) | repo `denisagrohub/pwa-v6-document` |
| Server: parte 1 identità (`requireIdentity`, store attestazioni, 403) + flag `identityVerified` + spec fase 2 | **In locale, NON consegnata** (allowlist firma commit) | snapshot locale commit `97f7956` + spec `docs/FASE2-IDENTITA.md` (snapshot 2) nel clone `/workspace/server-v6-document` |
| Suite test server | 216/216 (sezioni [16][17][18]) | `tests/run-tests.js` |

## 2. Completato in questa serie di sessioni

1. **Certificato v2** (PR #69): 5 sezioni enterprise — documento, catena
   eventi di firma, ancoraggio temporale, impronta radice, verifica con QR
   (`V6SIGN|<cid>|<radice>`). Pagine automatiche, watermark demo, palette
   navy `#0d2347` / oro.
2. **OTS dentro V6 Sign, fuori da Odoo**: route same-origin
   `/api/sign/ots/anchor` + `/api/sign/ots/confirm` (proxy verso i 4 calendar,
   pubblico nel middleware), ancoraggio in `finish()` prima del certificato,
   prova `.ots` in cache IndexedDB e allegata all'email. Fail-open.
3. **Multi-firmatario**: `reportSignatureEvent()` → `POST /app/invite/event`;
   il certificato elenca tutti i firmatari con **IP e ordine** dal server,
   catena di hash su tutti gli eventi.
4. **Identità parte 1**: casella admin "Obbligo verifica identità" (disabilitata
   finché health non dice `identity:true`), `requireIdentity` nel token HMAC
   (`idauth: true`), gate PWA, enforcement 403 server-side, riga
   "identità: SPID livello N (IdP)" nel certificato (l'attestazione entra
   nell'hash di catena).
5. **Fase 2 client (flusso completo, inerte finché il connettore non è attivo)**:
   vista `view-identity`, pulsante "Prosegui con SPID/CIE" →
   `POST /app/invite/auth/start` → redirect OIDC → ritorno con token →
   verify con `identityVerified: true` → firma normale.
6. **Scelte di fondo prese**: firma = **FEA** (eIDAS art. 26); SPID/CIE →
   resta FEA con identità certificata; **fai-da-te** con proxy
   `spid-cie-oidc-php` in container **nel VPS grande** (sotto-dominio tipo
   `id.v6impresa.it`, Caddy); data certa legale = MTQ ( QTSP) e/o PEC.

## 3. Formule e costanti (da non reinventare)

- `cid = 'V6S-' + yyyyMMdd + '-' + 8 hex random uppercase`
- `genesis = SHA-256(cid + sha256(firmato))`
- `evHash(n) = SHA-256(certCanonical(evento_n) + evHash(n-1))` con
  `certCanonical` = JSON chiavi ordinate (`document_sha256, email, ip, kind,
  method, n, name, signed_at, auth?`)
- `root = SHA-256(sha256(firmato) + ultimo evHash + issued + cid)`
- Calendar OTS: `a/b.pool.opentimestamps.org`, `a.pool.eternitywall.com`,
  `ots.btc.catallaxy.com` — `POST /digest` (32 byte raw) / `GET /timestamp/<hex>`
- Cache SW: `v6-sign-v10` (sign) e `pdf-compilatore-v29` (gestione)

## 4. Regole di lavoro (valide sempre)

- Un PR = una modifica focale; branch `vibe/<slug>-<suffix>`; commit e PR in
  italiano; mai push diretto su `main`.
- **Fail-open**: certificato, loghi, QR, OTS, eventi, identità non bloccano
  MAI la firma.
- Bump della cache SW a ogni cambio di PWA.
- Email/IP/attestazioni arrivano SEMPRE dal server, mai dal client.

## 5. SOLO CIÒ CHE MANCA (in ordine)

### 5a. Subito
1. **Merge PR #69** + deploy Vercel; verificare su preview che `/api/sign/ots/*`
   risponda (rete reale verso i calendar: dal sandbox è bloccata).
2. **Server — parte 1 identità**: consegnare con il prompt qui sotto
   nell'altra sessione (repo `pwa-v6-document`), dopo il merge della PR #7.
3. **Server — fase 2 (endpoint auth)**: prompt qui sotto, dopo la parte 1.

Prompt parte 1 (incollare nell'altra sessione):
> Task: obbligo verifica identità (SPID/CIE) a scelta dell'admin.
> 1) `validateInviteInput` accetta `requireIdentity` booleano (default false,
> non-booleano → rifiutato) e lo restituisce; `mintInviteToken` mette
> `idauth: true` nel payload quando true. 2) `server.js`: costante
> `IDENTITY_CONFIGURED = !!(SPID_OIDC_CLIENT_ID && SPID_OIDC_CLIENT_SECRET &&
> SPID_OIDC_REDIRECT_URI)`; health aggiunge `identity`; `handleAppInvite`
> 400 se `requireIdentity` senza connettore; `handleInviteVerify` restituisce
> `requireIdentity`, `identityActive`, `identityVerified` (attestazione
> presente per il jti); `handleInviteEvent` con token `idauth` accetta l'evento
> SOLO se `identityStore.get(jti)` ha attestazione (403) e la include come
> `auth` nel record. 3) `app-invite.js`: `createIdentityStore(clock)`
> (grant/get/sweep per exp, get ritorna copie) e `sanitizeIdentityAttestation`
> (schema solo 'SPID'|'CIE', level solo 2|3, idp ≤80, sub ≤128 opaco, auth_at
> normalizzata UTC). 4) `.env.example`: blocco SPID_OIDC_* commentato.
> 5) Test [18]. Suite attesa ~216.

Prompt fase 2 (dopo la parte 1):
> Task: fase 2 — endpoint autenticazione SPID/CIE. Specifica completa in
> `docs/FASE2-IDENTITA.md` (aggiungerla al repo se assente). Implementare:
> `POST /api/app/invite/auth/start` (state 32 byte, TTL 10 min, legato a
> jti+nonce, uso unico, `{ok, authorization_url}`); `GET
> /api/app/invite/auth/callback` (scambio code, verifica `id_token` RS256 via
> JWKS del proxy con `node:crypto`: iss/aud/exp/nonce; `identityStore.grant`;
> 302 alla PWA `#invito=<token>` in OGNI caso, errori solo nei log senza PII).
> Test [19] con chiave RSA di test + JWKS finto. Suite attesa ~230.

### 5b. Infrastruttura e PA (da fare in parallelo, lato V6/utente)
4. **VPS**: container `spid-cie-oidc-php` + Caddy su `id.v6impresa.it`;
   DNS; metadata SP.
5. **Onboarding AGID**: PEC aziendale + firma digitale legale rappresentante →
   Area Riservata AGID → accordo di adesione SPID standard + CIE →
   validator SPID/CIE (IdP demo) → preproduzione → produzione.
6. **Scegliere il QTSP** per la **MTQ** (marca temporale qualificata, data
   certa legale; stesso fornitore può dare anche API PEC): integrarla nello
   stesso pattern OTS (env-driven, fail-open, sezione 3 del certificato con
   entrambe le ancore).

### 5c. Debounce registrati (non urgenti)
7. **Odoo**: `erpv6_blockchain/models/blockchain_record.py:129`
   `action_verify_ots` non fa mai upgrade della proof dai calendar e non c'è
   cron → stato mai `confirmed`.
8. **Server Render — dati certificato**: con gli eventi (PR #7) il client ha
   già tutto; eventuali dati extra (ragione sociale del firmatario, note
   pratica) richiederebbero estensione payload — solo su richiesta.

### 5d. Verifica Partite IVA gratuita (fase 1, fatto in PR separata)
9. **Fatto**: `POST /api/vat/check` (proxy same-origin, nessuna chiave):
   check digit italiano offline (algoritmo ufficiale) + esistenza/stato da
   VIES (`POST rest-api/check-vat-number`, endpoint ufficiale gratuito della
   Commissione Europea; il GET `/ms/...` NON esiste più). Fail-open: se VIES
   non risponde il salvataggio in anagrafica NON è mai bloccato. Risposta con
   `requestId` VIES quando fornito (evidenza della consultazione).
10. **Fatto**: campo P.IVA nella PWA gestione (profilo) con verifica live
    `vatParse`/`vatValidIT` allineate al server; cache SW bumpata.
11. **Da fare (fase 2, su decisione)**: cache locale dei risultati VIES per
    quota/ridondanza; eventuale verifica ragione sociale vs anagrafica.

## 6. File toccati (mappa rapida)

- Monorepo: `apps/impresa/public/sign/js/app.js` (certificato, OTS, eventi,
  identità), `apps/impresa/public/sign/{index.html,sw.js}`,
  `apps/impresa/src/app/api/sign/ots/{anchor,confirm}/route.ts`,
  `apps/impresa/src/middleware.ts`,
  `apps/impresa/public/app/gestione/{index.html,js/inviti.js,sw.js}`.
- Server: `server/app-invite.js`, `server/server.js`, `tests/run-tests.js`,
  `.env.example`, `docs/FASE2-IDENTITA.md`.
- Smoke test (fuori repo): `/tmp/v6/smoke.js` (Node + pdf-lib + pypdfium2 per
  il render PNG); verifica P.IVA: `/tmp/v6piva/smoke.mjs` (estrae le funzioni
  pure dal route reale e da profile.js e testa allineamento + esempi noti).
