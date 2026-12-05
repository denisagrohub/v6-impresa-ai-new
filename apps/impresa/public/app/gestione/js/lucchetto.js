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
const REMEMBER_DAYS = 30;
const LOGIN_TIMEOUT_MS = 8000;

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
async function serverLogin(normalized) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LOGIN_TIMEOUT_MS);
  try {
    const res = await fetch(appApiUrl('/app/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: normalized }),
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
    if (res.status === 503) return null;              // auth non configurata su Render
    if (res.status === 429) return { ok: false, mode: 'rate' };
    return { ok: false, mode: 'server' };             // 401: il server fa da autorita'
  } catch (_) {
    return null;                                       // offline / timeout / cold start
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
  const server = await serverLogin(normalized);
  if (server) return server;
  const local = await sha256Hex(normalized);
  return { ok: CODE_HASHES.includes(local), mode: 'locale' };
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
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.classList.add('hidden');
    if (btn) { btn.disabled = true; btn.textContent = 'Verifica\u2026'; }
    let esito;
    try {
      esito = await verifyCode(input.value);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Sblocca'; }
    }
    if (!esito || !esito.ok) {
      msg.textContent = esito && esito.mode === 'rate'
        ? '\u23f3 Troppi tentativi falliti. Riprova tra qualche minuto.'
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
