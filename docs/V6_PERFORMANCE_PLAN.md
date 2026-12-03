# Piano — V6 Performance: catalogo vendibile dei verticali V6

Creato: 2026-12-03. Stato: proposta. Branch: stesso della PR #53 (con il piano V6 Agenti).

## 1. POSIZIONAMENTO

V6 Performance è la **vetrina commerciale e il motore di provisioning** di tutti i verticali V6. Ogni verticale è un prodotto vendibile costruito sullo stesso motore gestionale (Odoo 18 + app Next.js del monorepo):

```
V6 PERFORMANCE (catalogo vendibile)
├── V6 Agenti        ← primo verticale in sviluppo (vedi AGENT_PORTAL_PLAN.md)
├── V6 Milking       ← caseificio e gestione stalla (gestionale agricolo, altro repo/chat)
├── V6 Agriweb       ← parte commerciale del gestionale agricolo
├── V6 Impresa       ← consulenza d'impresa (già esistente, apps/impresa)
└── [tassonomia settori PMI esistente in erpv6.vertical.catalog]
```

- **V6 Agenti** = il primo verticale vendibile della rete commerciale (portale agenti, fee, tracking, documenti)
- **V6 Milking** = caseificio e gestione stalla; **V6 Agriweb** = parte commerciale del gestionale agricolo (sviluppati in repo/chat separati, da collegare al catalogo)
- **V6 Performance** = dove i verticali si mostrano, si comprano e si provisionano

Nota: **Agrohub è la piattaforma commerciale** (l'attività/vetrina commerciale esistente, con la landing PAC in `apps/agrohub`), NON un'entrata del catalogo né un verticale V6. I verticali vendibili vivono solo in V6 Performance; Agrohub resta il canale commerciale esterno.

## 2. COSA ESISTE GIÀ (VERIFICATO NEL REPO)

| Pezzo | Dove | Stato |
|---|---|---|
| Catalogo verticali con moduli per verticale e varianti padre/figlio | `erpv6_saas.models.vertical_catalog` (`erpv6.vertical.catalog`, `get_modules_for_verticale()`) | ✅ Motore pronto |
| Tassonomia settori PMI (15 verticali seed) | `erpv6_saas/data/vertical_catalog_data.xml` (noupdate) | ✅ Ma è tassonomia **clienti** (dropdown intervista + vincolo KB), non catalogo **prodotti** |
| Tenant SaaS con sottoscrizione + trial + scadenze | `erpv6.saas.tenant` (`trial/active/expired/cancelled`, `api_key_id`, cron giornaliero che disattiva le API key scadute) | ✅ Lifecycle pronto |
| Landing vetrina "in costruzione" | `apps/performance` (hero, value props, VerticalSwitcher, RequestForm) | ✅ Shell pronta, verticali demo hardcoded |
| Pricing con quota setup + commissione | `erpv6_product_pricing` | 🟡 Non installato (vedi rischi in AGENT_PORTAL_PLAN.md) |
| Whitelabel per cliente | `erpv6_whitelabel` | ✅ |

## 3. IL GAP: DA TASSONOMIA A CATALOGO COMMERCIALE

Oggi il catalogo verticale serve solo a classificare i clienti. Per diventare un catalogo vendibile servono:

### 3.1 Estensione del modello prodotto (su `erpv6.vertical.catalog`)

Campi nuovi (sezione "scheda commerciale", opzionali → i 15 seed di settore restano validi):

```
is_sellable         Boolean  (visibile nella vetrina come prodotto)
publish_state       Selection: draft / preview / published
prezzo_setup        Monetary + currency_id
prezzo_canone       Monetary + periodicita (mensile/trimestrale/annuale)
feature_list        Text (elenco punti vendita, es. "Portale agente; Fee; Tracking")
demo_url            Char (link a istanza demo / landing del verticale)
ordine_vetrina      Integer
```

### 3.2 API pubblica vetrina (in `erpv6_saas/controllers/`)

```
GET /api/v1/performance/catalog     → verticali published (solo scheda commerciale, no dati interni)
POST /api/v1/performance/richiesta  → richiesta di accesso → crm.lead (origine: performance)
```

Le richieste di accesso alimentano il funnel commerciale esistente (`fenice_lead_automation` per la sequenza email).

### 3.3 Vetrina reale in `apps/performance`

- pagina `/catalogo`: legge `GET /api/v1/performance/catalog` (il VerticalSwitcher resta la sezione demo; il catalogo vero arriva dal backend)
- scheda verticale `/catalogo/[verticale]`: feature list, prezzi (se pubblicati), CTA richiesta accesso
- `RequestForm` esistente → proxy verso `POST /api/v1/performance/richiesta`

### 3.4 Provisioning (fase successiva, semi-automatico)

Flusso: richiesta accettata → crea `erpv6.saas.tenant` (verticale, partner, trial) → API key generata → moduli del verticale da `get_modules_for_verticale()` → whitelabel del cliente. Il cron esistente gestisce già scadenze e disattivazione. La creazione automatica delle istanze (nuovo DB) è fuori scope iniziale: prima mano manuale guidata dalla scheda tenant.

## 4. V6 AGENTI COME PRIMO PRODOTTO DEL CATALOGO

Al go-live di V6 Agenti (Fasi 1-5 in AGENT_PORTAL_PLAN.md):

1. record catalogo: `verticale='agenti'`, `is_sellable=True`, `publish_state='published'`, `module_names='erpv6_agent_portal,erpv6_referral,erpv6_attribution,erpv6_typst,erpv6_relation_documents,erpv6_sign,fenice_lead_automation,erpv6_whitelabel'`
2. il seed `noupdate=1` dei 15 settori NON si tocca (è tassonomia clienti usata dalla dropdown intervista: "agenti" lì sarebbe rumore) — il record prodotto si crea via XML dedicato o da UI
3. pricing: quota setup + canone per ente promoter (gli agenti singoli non pagano: paga chi possiede la rete — da validare col commerciale)

## 5. FASI

| Fase | Contenuto | Quando |
|---|---|---|
| P0 | Landing Performance aggiornata: V6 Agenti come primo verticale reale | **subito (questa PR)** |
| P1 | Campi commerciali su `erpv6.vertical.catalog` + API catalogo/richiesta → CRM | dopo Fasi 1-2 Agenti |
| P2 | Pagina `/catalogo` + schede verticale in `apps/performance` collegate al backend | con il go-live Agenti |
| P3 | Provisioning tenant semi-automatico + trial + whitelabel | post go-live |
| P4 | Self-service acquisto (checkout/pagamento ricorrente) | quando c'è volume |

## 6. RISCHI APERTI

- **Conflazione tassonomia/prodotto**: il modello unico `erpv6.vertical.catalog` copre due ruoli (settore cliente e prodotto vendibile) — i campi commerciali opzionali lo gestiscono, ma nelle viste di configurazione va filtrato `is_sellable`
- **erpv6_product_pricing non installato**: blocca il pricing commerciale automatico (già tracciato in AGENT_PORTAL_PLAN.md)
- **Pagamenti ricorrenti**: nessun modulo abbonamenti presente — per P4 serve una scelta (es. Stripe; i moduli subscription di Odoo Enterprise non sono disponibili in Community)
