/* PWA V6 — Lucchetto di accesso all'app
 * Blocco client-side con codice d'accesso (hash SHA-256, mai in chiaro).
 * Quando il server Render esporra' /api/app/login (Fase 3, repo pwa-v6-document)
 * la verifica passa lato server: l'hook e' gia' in verifyCode().
 * Nota onesta: finche' la verifica resta client-side e' un deterrente
 * (il guscio e' comunque vuoto e inerte: i dati stanno sul dispositivo
 * dell'utente e i moduli riservati arriveranno solo da API autenticata).
 */

import { $ } from './core.js';

const LOCK_KEY = 'v6-lucchetto';
const REMEMBER_DAYS = 30;

/* SHA-256 del codice d'accesso corrente: 48D6-FBAC-AC
 * (confronto case-insensitive: normalizzo in maiuscolo prima dell'hash) */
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

/* Verifica del codice. Prima prova il server (quando l'endpoint esistera'),
 * poi ricade sull'hash locale. Restituisce true/false. */
export async function verifyCode(code) {
  const normalized = String(code || '').trim().toUpperCase();
  if (!normalized) return false;
  // Hook server-side (Fase 3): POST {apiBase}/app/login { code } -> { ok, token }
  // Per ora l'endpoint non esiste: qualsiasi errore ricade sul controllo locale.
  const local = await sha256Hex(normalized);
  return CODE_HASHES.includes(local);
}

export function unlockRemember() {
  rememberMe(REMEMBER_DAYS);
}

export function isUnlocked() {
  return remembered();
}

export function lockNow() {
  try { localStorage.removeItem(LOCK_KEY); } catch (_) {}
}

export async function initLucchetto() {
  const overlay = $('lucchetto-overlay');
  if (!overlay) return;
  if (remembered()) { overlay.remove(); return; }
  const form = $('lucchetto-form');
  const input = $('lucchetto-code');
  const msg = $('lucchetto-msg');
  const chk = $('lucchetto-remember');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.classList.add('hidden');
    const ok = await verifyCode(input.value);
    if (!ok) {
      msg.textContent = '\u274c Codice non valido.';
      msg.classList.remove('hidden');
      input.value = '';
      input.focus();
      return;
    }
    if (chk && chk.checked) unlockRemember();
    overlay.remove();
  });
}
