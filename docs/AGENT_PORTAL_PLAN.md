# Piano — V6 Agenti: portale agente nazionale per promozione corsi (primo verticale V6 Performance)

Creato: 2026-12-03. Stato: proposta. Branch di lavoro: `feature/verticale-agenti` (da creare da `main` quando si avvia la Fase 1).

## 1. CONTESTO E OBIETTIVO

Richiesta: rendere la piattaforma adatta a una rete di agenti sul territorio nazionale che promuovono corsi, con:

1. account e area riservata per ogni agente
2. tracciamento delle email inviate ai clienti finali (aperture/click)
3. collegamento tracciato agente → segnalazione → cliente finale
4. calcolo e liquidazione delle fee per agente
5. generazione automatica di tutti i documenti necessari (accordo, NDA, contratto, liquidazioni)

### Posizionamento

V6 Agenti è il **primo verticale vendibile di V6 Performance**, il catalogo commerciale dei verticali V6 (vetrina, prezzi, provisioning tenant). Architettura e roadmap del catalogo: `docs/V6_PERFORMANCE_PLAN.md`.

### Decisione architetturale: NUOVO VERTICALE, non software separato né modifiche all'app Impresa

Valutate tre opzioni:

| Opzione | Esito valutazione |
|---|---|
| A. Modificare l'app `impresa` esistente | Scartata: mescola consulenza d'impresa e rete agenti in un unico prodotto (Impresa resta un verticale a sé) |
| B. Estrarre un gestionale standalone | Scartata (per ora): i modelli utili sono troppo accoppiati (vedi sotto) |
| C. **Nuovo verticale sulla stessa piattaforma** | **Scelta**: è lo scenario per cui `erpv6_saas` è stato progettato |

Motivazione tecnica dell'accoppiamento (verificato sui manifest):

- `erpv6.referral` dipende da `aeosv6_relation` + `erpv6_blockchain` (ancoraggio accordi)
- `erpv6_attribution` dipende da `aeosv6_relation`, `erpv6_crediti`, `erpv6_referral`, `erpv6_winwin_renderdata`
- `erpv6_relation_documents` dipende da `aeosv6_relation`, `erpv6_typst`, `erpv6_contract`, `erpv6_sign`

L'infrastruttura verticale e il catalogo commerciale esistono già in `erpv6_saas` (dettagli in `V6_PERFORMANCE_PLAN.md`):

- `erpv6.vertical.catalog` (`verticale`, `module_names`, `parent_id`/`child_ids` per varianti, `get_modules_for_verticale()`)
- `erpv6.saas.tenant` (`verticale` + stato sottoscrizione)

Il gestionale agenti è quindi un nuovo verticale registrato nel catalogo, con i suoi moduli Odoo e la sua app frontend — si sviluppa solo il ~25-30% mancante.

## 2. COSA ESISTE GIA (RIUSO COSÌ COM'È)

| Esigenza | Modulo esistente | Note |
|---|---|---|
| Segnalazioni commerciali con commissione | `erpv6.referral` | `segnalante_partner_id`, `commissione_pct` (default 5%, lock + hash SHA-256), accordo PDF, firma via Documenso (`accordo_documenso_id`), stato `bozza → in_firma → attivo → chiuso_ok/chiuso_no` |
| Entrata agente esterno senza account | `erpv6_referral.consultant_magic_link` | token `secrets.token_urlsafe(32)`, monouso, scadenza 24h, legato a `partner_id`, URL `/c/<token>` |
| Split dei ricavi tra beneficiari | `erpv6.tracking.relation.x_v6_revenue_split` | JSON con base compenso + beneficiari + riserva V6; workflow `bozza → in_firma → approvato/rifiutato`; ancoraggio blockchain su approvazione |
| Attribuzione portatore + co-segnalatori | `erpv6_attribution` | 1 portatore + N consulenti operativi + co-segnalatori opzionali |
| Pricing con fee | `erpv6_product_pricing` | `x_setup_fee` (una tantum) + `x_commission_percentage` (su volumi/vendite) |
| Documenti professionali | `erpv6_typst` | motore Typst, template versionati in KB, generazione PDF asincrona |
| NDA / Contratto / NCND + firma | `erpv6_relation_documents` + `erpv6_sign` | già usati per i Progetti Partner |
| Funnel email verso lead | `fenice_lead_automation` | sequenza 5 step, report PDF Fenice Score, dashboard conversioni |
| Portale utente esterno | `fenice_aderenti_portal` | base per il portale aderente/cliente finale |
| Branding per ente | `erpv6_whitelabel` | logo, colori, multi-azienda |
| Tenant e verticali | `erpv6_saas` | provisioning e catalogo verticali |

## 3. COSA SI SVILUPPA (CODICE NUOVO)

### 3.1 Modulo `erpv6_agent_portal` (Odoo)

Modelli nuovi:

```
erpv6.agent.commercial          -- l'agente commerciale (distinto da erpv6.agent = agente AI)
    partner_id        M2o res.partner        (identità anagrafica, unica fonte)
    codice            Char unique            (es. AGE-0001)
    stato             Selection: candidato / attivo / sospeso / cessato
    zona              Char / M2o territorio  (ambito territoriale)
    commissione_pct   Float                  (default accordo, sovrascrivibile per referral)
    referral_ids      O2m erpv6.referral     (via segnalante_partner_id)
    liquidazione_ids  O2m erpv6.agent.liquidazione
    magic_link_ids    O2m erpv6.referral.consultant.magic.link (onboarding 1a fase)
    portal_user_id    M2o res.users          (utente portale, creato all'approvazione)

erpv6.agent.liquidazione        -- estratto fee periodico per agente
    agent_id          M2o erpv6.agent.commercial
    periodo           Char (es. 2026-12) / date_from / date_to
    stato             Selection: bozza / confermata / pagata
    righe             O2m erpv6.agent.liquidazione.riga
    importo_totale    Monetary (compute)
    documento_pdf     Binary (generato via erpv6.typst)
    base fattura      link a account.move (provvigioni) quando applicabile

erpv6.agent.liquidazione.riga
    referral_id / tracking_relation_id   (origine)
    base_imponibile   Monetary
    percentuale       Float
    importo           Monetary (compute)
    stato split       (da revenue_split_state del progetto di origine)
```

Logica:

- calcolo fee = riuso del JSON `x_v6_revenue_split` (solo split in stato `approvato`) + `commissione_pct` del referral; nessun nuovo motore di calcolo
- `action_conferma`: congela le righe del periodo (hash + snapshot importi)
- cron mensile: prepara bozza liquidazione per ogni agente attivo con fee maturate non liquidate
- su `erpv6.referral`: campo `agent_id` (M2o erpv6.agent.commercial, compute da `segnalante_partner_id`) per interrogare sempre "fee di un agente" senza join manuali

Sicurezza (record rules + gruppi):

- gruppo `erpv6_agent_portal.group_agente`: vede SOLO `erpv6.referral`/`erpv6.tracking.relation`/liquidazioni dove `agent_id.partner_id` = suo partner; nessuna visibilità su crediti, contabilità, altri agenti
- gruppo `erpv6_agent_portal.group_agent_admin`: gestione approvazioni, split, liquidazioni
- tutte le viste portale esposte via controller con check esplicito su `agent_id`

Controller portale (`/agente/*`):

- `GET /agente/dashboard`: KPI (lead attivi, conversioni, fee maturate YTD, ultima liquidazione)
- `GET /agente/segnalazioni`: lista + dettaglio con stato split e documenti
- `GET /agente/liquidazioni`: lista + download PDF
- `GET /agente/documenti`: accordo firmato, NDA, contratto (sola lettura, da `erpv6_relation_documents`)
- `POST /agente/segnalazione/nuova`: form guidato → crea `erpv6.referral` in `bozza` + magic link per il contatto segnalato

### 3.2 App frontend `apps/agenti` (Next.js)

Nuova app nel monorepo Turbo (stesso pattern di `apps/impresa`), agganciata al gateway esistente:

- `/` landing + login agente (sessione firmata, vedi §5)
- `/dashboard`, `/segnalazioni`, `/segnalazioni/nuova`, `/clienti`, `/fee`, `/documenti`, `/profilo`
- dati via API Odoo esistenti (controller §3.1) o `erpv6_api_gateway`, senza logica di business lato client
- whitelabel: se l'agente appartiene a un ente, branding da `erpv6_whitelabel`

Registrazione verticale:

- record `erpv6.vertical.catalog`: `verticale='agenti'`, `module_names='erpv6_agent_portal,erpv6_referral,erpv6_attribution,erpv6_typst,erpv6_relation_documents,erpv6_sign,fenice_lead_automation,erpv6_whitelabel'`
- eventuale variante figlia per enti (whitelabel per associazioni/enti promotori dei corsi)

### 3.3 Tracking email (estensione `fenice_lead_automation`)

- abilitare tracking aperture/click Odoo sulle email del funnel (già nativo in `mail.mail`, va collegato al lead)
- campi aggiuntivi su `crm.lead`: `x_email_open_count`, `x_email_click_count`, `x_last_open_at`
- ogni lead eredita l'agente di origine → KPI per agente: inviate → aperte → cliccate → qualificate → chiuse → fee generate

### 3.4 Documenti da generare (template typst nuovi)

1. Accordo di agenzia/retailer (mutuabile dall'accordo referral esistente)
2. NDA e NCND (esistono già in `erpv6_relation_documents`, riuso template)
3. Lettera di incarico con territorio e commissione
4. Liquidazione fee periodica (nuovo template)
5. Riepilogo annuale fee (per 770/dichiarazioni, se richiesto)

## 4. PREREQUISITI BLOCCANTI (Fase 0 — da fare PRIMA di aprire a esterni)

1. **Sessioni firmate**: in `packages/auth/src/auth.ts` la sessione è un cookie `pi_session` con JSON grezzo (ruoli inclusi) letto con `JSON.parse`. Passare a token firmato lato server (JWT HS256/RS256 o session store). Bloccante per utenti esterni.
2. **Igiene repository**: `apps/impresa/.env.integrations` è tracciato in git (vuoto ma rischioso) → rimuovere dalla tracciatura, aggiungere a `.gitignore`; valutare repo privato; spostare i file di documentazione operativa interna (ADDENDUM, session report) fuori dal repo pubblico.
3. **Verifica rate limit e abuse** sui controller pubblici (magic link, form segnalazione): throttling su IP/token.

## 5. FASI DI LAVORO

| Fase | Contenuto | Stima |
|---|---|---|
| 0 | Prerequisiti bloccanti (sessioni firmate, igiene repo, throttling) | ✅ Consegnata (PR #53) |
| 1 | `erpv6_agent_portal`: modelli, gruppi, record rules, workflow approvazione agente | ✅ Modulo base consegnato (PR #53); liquidazioni e controller in Fase 2 |
| 2 | Controller portale + liquidazioni (calcolo, congela, PDF typst, cron) | ✅ Consegnata (PR #53); PDF richiede template typst `agent_liquidazione` |
| 3 | App `apps/agenti` (dashboard, segnalazioni, fee, documenti) | ~2 settimane |
| 4 | Tracking email + KPI per agente | ~1 settimana |
| 5 | Whitelabel enti + provisioning verticale/tenant + onboarding self-service | ~1 settimana |

Stime indicative per 1 sviluppatore; Fasi 1-3 possono sovrapporsi in parte.

## 6. RISCHI APERTI

- **Noninstallato**: `erpv6_product_pricing` indica nel manifest di non essere installato (dipendenza `sale_s...` assente): verificare prima di usarlo per fee su volumi
- **Documenso**: la firma accordi passa da Documenso (campo `accordo_documenso_id`): confermare che l'account/chiave sia disponibile e copra il volume di firme della rete
- **Blockchain**: l'ancoraggio dipende da `erpv6.blockchain.config` attiva: se non configurata, il codice fa skip silenzioso (solo warning) — decidere se per il verticale agenti l'ancoraggio è obbligatorio
- **GDPR**: dati personali di agenti e clienti finali: informativa, base giuridica, retention da definire con il legale prima del go-live
