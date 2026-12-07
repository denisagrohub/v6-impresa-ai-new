/* PWA V6 — Lucchetto di accesso all'app
 * Fase 3: la verifica del codice passa PRIMA dal server Render
 * (POST /api/app/login: hash SHA-256 + confronto a tempo costante +
 * token firmato HMAC salvato per le deleghe future), con fallback
 * automatico sul controllo locale (hash SHA-256 del codice) quando
 * il server non e' configurato (503) o irraggiungibile (offline/cold start).
 * Il codice d'accesso non e' mai nel repo: l'hash qui sotto e' solo il
 * fallback client-side, il codice vero vive nelle env vars di Render
 * (APP_ACCESS_CODE o meglio APP_ACCESS_CODE_HASH).
 */

import { $, apiBase } from './core.js';

const LOCK_KEY = 'v6-lucchetto';
const TOKEN_KEY = 'v6-lucchetto-token';
const METHOD_KEY = 'v6-lucchetto-metodo';
const REMEMBER_DAYS = 30;
const LOGIN_TIMEOUT_MS = 8000;
const MAX_TENTATIVI_HEALTH = 3;

/* Metodi di accesso (fase 4): 'code' e' il codice statico storico (con
 * fallback locale), 'totp' e' l'app authenticator, 'email' il codice
 * monouso inviato all'indirizzo di amministrazione. I due nuovi metodi
 * esistono SOLO se il server li espone (GET /api/health: flags totp /
 * emaillogin): senza server non hanno fallback, quindi il codice resta
 * sempre disponibile come rete di sicurezza. */
const METODI = ['code', 'totp', 'email'];

/* SHA-256 del codice d'accesso corrente, normalizzato in maiuscolo.
 * Usato SOLO come fallback quando il server non e' raggiungibile/configurato:
 * finche' resta un controllo client-side e' un deterrente (il guscio e'
 * vuoto e inerte: i dati stanno sul dispositivo e i moduli riservati
 * arriveranno solo da API autenticata). */
const CODE_HASHES = [
  '7266565831d3f695074b3636373c1ea4f8f307dadb27b566976f0964f88ac754'
];

export function sha256Hex(text) {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    .then((buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''));
}

function remembered() {
  try {
    const rec = JSON.parse(localStorage.getItem(LOCK_KEY) || 'null');
    return !!(rec && rec.until && Date.now() < rec.until);
  } catch (_) { return false; }
}

function rememberMe(days) {
  try {
    localStorage.setItem(LOCK_KEY, JSON.stringify({ until: Date.now() + days * 86400000 }));
  } catch (_) { /* storage pieno o bloccato: si riinserisce il codice */ }
}

/* URL dell'endpoint auth sull'API: la base configurata di default include
 * gia' /api (https://v6-document-api.onrender.com/api); se qualcuno la salva
 * senza suffisso la normalizziamo, per non puntare a una rotta inesistente. */
function appApiUrl(path) {
  const base = String(apiBase() || '').trim().replace(/\/+$/, '');
  return base.endsWith('/api') ? base + path : base + '/api' + path;
}

function saveToken(token, days) {
  try {
    const d = Number(days) > 0 ? Number(days) : REMEMBER_DAYS;
    localStorage.setItem(TOKEN_KEY, JSON.stringify({ token, exp: Date.now() + d * 86400000 }));
  } catch (_) { /* senza storage si rifara' il login alla prossima apertura */ }
}

/* Token firmato dal server (tip v6-app, scadenza 30 gg): sara' la credenziale
 * per le funzionalita' server-side successive (deleghe di firma, registro). */
export function lucchettoToken() {
  try {
    const rec = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
    return rec && rec.token && (!rec.exp || Date.now() < rec.exp) ? rec.token : null;
  } catch (_) { return null; }
}

/* Login server-side. Ritorna:
 *  - { ok, mode }  esito definitivo (200 ok, 401 codice errato, 429 rate limit)
 *  - null          server non configurato (503) o irraggiungibile -> fallback */
async function serverLogin(body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LOGIN_TIMEOUT_MS);
  try {
    const res = await fetch(appApiUrl('/app/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    if (res.status === 200) {
      const data = await res.json().catch(() => null);
      if (data && data.ok && data.token) {
        saveToken(data.token, data.expiresInDays);
        return { ok: true, mode: 'server' };
      }
      return { ok: false, mode: 'server' };
    }
    if (res.status === 503) return null;              // metodo non configurato su Render
    if (res.status === 429) return { ok: false, mode: 'rate' };
    return { ok: false, mode: 'server' };             // 401: il server fa da autorita'
  } catch (_) {
    return null;                                       // offline / timeout / cold start
  } finally {
    clearTimeout(timer);
  }
}

/* Richiesta del codice di accesso via email (POST /api/app/login/email):
 * il codice NON torna nella risposta, parte via SMTP all'indirizzo admin.
 * Ritorna { status, data } oppure null se il server e' irraggiungibile. */
export async function requestEmailCode(email) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LOGIN_TIMEOUT_MS);
  try {
    const res = await fetch(appApiUrl('/app/login/email'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: String(email || '').trim() }),
      signal: ctrl.signal
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* Verifica del codice: prima il server, poi l'hash locale come fallback.
 * Ritorna { ok: boolean, mode: 'server'|'locale'|'rate' }.
 * Nota: il "ricordami" NON richiama il server all'avvio (eviterebbe di
 * svegliare Render con cold start ~90s ad ogni apertura): la validita'
 * resta vincolata alla scadenza salvata e il token firmato copre il resto. */
export async function verifyCode(code) {
  const normalized = String(code || '').trim().toUpperCase();
  if (!normalized) return { ok: false, mode: 'vuoto' };
  const server = await serverLogin({ code: normalized, method: 'code' });
  if (server) return server;
  const local = await sha256Hex(normalized);
  return { ok: CODE_HASHES.includes(local), mode: 'locale' };
}

/* Verifica con uno dei metodi alternativi (totp/email): qui NON c'e'
 * fallback locale (il segreto vive sul server), quindi se il server non
 * risponde si segnala esplicitamente di usare il codice d'accesso. */
export async function verifyMethod(method, code) {
  const value = String(code || '').trim();
  if (!value) return { ok: false, mode: 'vuoto' };
  const server = await serverLogin({ code: value, method });
  if (server) return server;
  return { ok: false, mode: 'servergiu' };
}

/* Ultimo metodo usato (solo la SCELTA, mai credenziali): resta selezionato
 * alla prossima apertura se il server lo espone ancora. */
export function ultimoMetodo() {
  try {
    const m = localStorage.getItem(METHOD_KEY);
    return METODI.includes(m) ? m : 'code';
  } catch (_) { return 'code'; }
}

export function setUltimoMetodo(m) {
  if (!METODI.includes(m)) return;
  try { localStorage.setItem(METHOD_KEY, m); } catch (_) {}
}

export function unlockRemember() {
  rememberMe(REMEMBER_DAYS);
}

export function isUnlocked() {
  return remembered();
}

export function lockNow() {
  try {
    localStorage.removeItem(LOCK_KEY);
    localStorage.removeItem(TOKEN_KEY);
  } catch (_) {}
}

/* Nasconde/mostra davvero il contenuto dell'app: oltre alla classe CSS
 * (mise nel markup, attiva dal primo rendering) imposta l'attributo hidden
 * su topbar e main, cosi' il contenuto resta fuori pagina anche nel caso
 * improbabile in cui il foglio di stile non si carichi. */
function setLockedUI(locked) {
  try {
    document.body.classList.toggle('lucchetto-locked', locked);
    for (const el of document.querySelectorAll('body > header.topbar, body > main')) {
      el.hidden = locked;
    }
  } catch (_) { /* documento non pronto: la classe nel markup copre comunque */ }
}

export async function initLucchetto() {
  const overlay = $('lucchetto-overlay');
  if (!overlay) return;
  if (remembered()) { setLockedUI(false); overlay.remove(); return; }
  setLockedUI(true);
  const form = $('lucchetto-form');
  const input = $('lucchetto-code');
  const msg = $('lucchetto-msg');
  const chk = $('lucchetto-remember');
  const btn = form ? form.querySelector('button[type="submit"]') : null;

  /* Scelta del metodo: tab visibili solo se il server espone il flag
   * corrispondente (health in background, fail-open: se non risponde
   * restano tutti i tab, il server dira' 503 e l'utente usa il codice). */
  const tabs = Array.from(document.querySelectorAll('.luc-tab'));
  const emailRow = $('lucchetto-email-row');
  const emailInput = $('lucchetto-email');
  const btnEmail = $('btn-lucchetto-email');
  const PLACEHOLDER = { code: "Codice d'accesso", totp: 'Codice a 6 cifre dell\'app', email: 'Codice ricevuto via email' };
  let metodo = 'code';

  function mostraMetodo(m) {
    metodo = m;
    setUltimoMetodo(m);
    for (const tb of tabs) tb.classList.toggle('attiva', tb.dataset.metodo === m);
    if (emailRow) emailRow.classList.toggle('hidden', m !== 'email');
    input.placeholder = PLACEHOLDER[m] || PLACEHOLDER.code;
    msg.classList.add('hidden');
  }
  for (const tb of tabs) {
    tb.addEventListener('click', () => mostraMetodo(tb.dataset.metodo));
  }

  /* Health in background: non blocca il lucchetto (il cold start di Render
   * puo' durare ~90s), aggiusta solo i tab quando arriva. Col server che si
   * addormenta (Render free) il primo tentativo spesso va in timeout: si
   * riprova con attesa crescente finche' la schermata di login e' aperta, e
   * l'esito si riflette nella nota di accesso per vederlo anche da telefono. */
  const statoServer = $('lucchetto-server');
  const statoServerText = $('lucchetto-server-text');
  const statoServerSpin = $('lucchetto-server-spin');
  let tentativiHealth = 0;
  function mostraStatoServer(testo, spin) {
    if (!statoServer) return;
    statoServer.classList.toggle('hidden', !testo && !spin);
    if (statoServerText) statoServerText.textContent = testo ? ' \u00b7 ' + testo : '';
    if (statoServerSpin) statoServerSpin.classList.toggle('hidden', !spin);
  }
  function applicaHealth(h) {
    for (const tb of tabs) {
      if (tb.dataset.metodo === 'totp') tb.hidden = h.totp !== true;
      if (tb.dataset.metodo === 'email') tb.hidden = h.emaillogin !== true;
    }
    if ((metodo === 'totp' && !h.totp) || (metodo === 'email' && !h.emaillogin)) mostraMetodo('code');
    mostraStatoServer('server ok', false);
  }
  function riprovaHealth() {
    if (!overlay.isConnected) return;
    if (tentativiHealth >= MAX_TENTATIVI_HEALTH) {
      mostraStatoServer('server non raggiungibile: usa il codice', false);
      return;
    }
    mostraStatoServer('server lento: riprovo\u2026', true);
    setTimeout(controllaHealth, 45000 * tentativiHealth);
  }
  function controllaHealth() {
    if (!overlay.isConnected) return;
    tentativiHealth += 1;
    if (tentativiHealth === 1) mostraStatoServer('controllo del server\u2026', true);
    fetch(appApiUrl('/health'), { signal: AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined })
      .then((r) => (r.ok ? r.json() : null))
      .then((h) => { if (h) applicaHealth(h); else riprovaHealth(); })
      .catch(() => riprovaHealth());
  }
  controllaHealth();

  /* Riprende l'ultimo metodo usato, se il suo tab e' visibile. */
  const ultimo = ultimoMetodo();
  const tabUltimo = tabs.find((tb) => tb.dataset.metodo === ultimo && !tb.hidden);
  mostraMetodo(tabUltimo ? ultimo : 'code');

  if (btnEmail && emailInput) {
    btnEmail.addEventListener('click', async () => {
      const email = emailInput.value;
      msg.classList.add('hidden');
      if (!email.trim()) {
        msg.textContent = '\u2709️ Inserisci prima la tua email.';
        msg.classList.remove('hidden');
        emailInput.focus();
        return;
      }
      btnEmail.disabled = true;
      btnEmail.textContent = 'Invio\u2026';
      const esito = await requestEmailCode(email);
      btnEmail.disabled = false;
      btnEmail.textContent = '\u2709️ Ricevi il codice';
      if (!esito) {
        msg.textContent = '\u26a0\ufe0f Server non raggiungibile: riprova o usa il codice d\'accesso.';
      } else if (esito.status === 200) {
        msg.textContent = '\u2705 Codice inviato: controlla la posta' +
          (esito.data && esito.data.expiresInMinutes ? ' (vale ' + esito.data.expiresInMinutes + ' minuti)' : '') + '.';
        input.value = '';
        input.focus();
      } else if (esito.status === 403) {
        msg.textContent = '\u274c Email non autorizzata.';
      } else if (esito.status === 429) {
        msg.textContent = '\u23f3 Troppe richieste: riprova piu\u2019 tardi.';
      } else if (esito.status === 503) {
        msg.textContent = '\u26a0\ufe0f Metodo email non attivo sul server.';
      } else {
        msg.textContent = '\u26a0\ufe0f Invio non riuscito: riprova.';
      }
      msg.classList.remove('hidden');
    });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.classList.add('hidden');
    const btnSpin = $('lucchetto-btn-spin');
    const btnText = $('lucchetto-btn-text');
    if (btn) {
      btn.disabled = true;
      if (btnSpin) btnSpin.classList.remove('hidden');
      if (btnText) btnText.textContent = 'Verifica\u2026';
    }
    let esito;
    try {
      esito = metodo === 'code' ? await verifyCode(input.value) : await verifyMethod(metodo, input.value);
    } finally {
      if (btn) {
        btn.disabled = false;
        if (btnSpin) btnSpin.classList.add('hidden');
        if (btnText) btnText.textContent = 'Sblocca';
      }
    }
    if (!esito || !esito.ok) {
      msg.textContent = esito && esito.mode === 'rate'
        ? '\u23f3 Troppi tentativi falliti. Riprova tra qualche minuto.'
        : esito && esito.mode === 'servergiu'
          ? '\u26a0\ufe0f Server non raggiungibile: i metodi Authenticator ed Email richiedono il server. Usa il codice d\'accesso.'
          : '\u274c Codice non valido.';
      msg.classList.remove('hidden');
      input.value = '';
      input.focus();
      return;
    }
    if (chk && chk.checked) unlockRemember();
    setLockedUI(false);
    overlay.remove();
  });
}
