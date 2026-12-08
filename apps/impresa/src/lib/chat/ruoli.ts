/* Livelli V6 Chat (chat agenti) e account esterni.
 *
 * Il registro dei livelli vive sul server V6 (env V6CHAT_ADMIN_UTENTI /
 * V6CHAT_CHIEF_UTENTI): la PWA presenta il token di sessione Matrix e il
 * server chiede all'homeserver chi lo possiede (whoami) — il client non
 * dichiara mai il proprio nome. Chi non è in lista è un agente semplice:
 * partecipa ai tavoli dove è stato invitato e crea chat di lavoro, ma non
 * crea tavoli e non invita nessuno. Fail-open: se il server non risponde
 * tutti restano agenti (niente creazione tavoli, tutto il resto funziona).
 */

export type Ruolo = 'admin' | 'chief' | 'agente';

export interface Contatto {
  utente: string;
  ruolo: Ruolo;
}

export interface ChiSono {
  utente: string;
  ruolo: Ruolo;
  puoCreareTavolo: boolean;
  puoCreareEsterni: boolean;
  contatti?: Contatto[];
}

export function chatApiBase(): string {
  return process.env.NEXT_PUBLIC_V6CHAT_API || 'https://v6-document-api.onrender.com/api';
}

export async function chiSono(matrixToken: string): Promise<ChiSono | null> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/utente`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.ok) return null;
    return {
      utente: data.utente,
      ruolo: data.ruolo,
      puoCreareTavolo: !!data.puoCreareTavolo,
      puoCreareEsterni: !!data.puoCreareEsterni,
      contatti: Array.isArray(data.contatti) ? data.contatti : undefined,
    };
  } catch {
    return null;
  }
}

export interface EsternoCreato {
  ok: boolean;
  utente?: string;
  error?: string;
}

/* Crea l'account della controparte esterna (tavolo bianco): serve per
 * invitarla, dato che la registrazione pubblica dell'homeserver è chiusa. */
export async function creaUtenteEsterno(
  matrixToken: string,
  nome: string,
  password: string,
): Promise<EsternoCreato> {
  try {
    const res = await fetch(`${chatApiBase()}/chat/utente/crea`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: matrixToken, nome, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) return { ok: true, utente: data.utente };
    return { ok: false, error: (data && data.error) || `Errore ${res.status}` };
  } catch {
    return { ok: false, error: 'Server non raggiungibile: riprova tra poco.' };
  }
}

export function generaPassword(): string {
  const alfabeto = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = new Uint32Array(14);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => alfabeto[n % alfabeto.length]).join('');
}

export function etichettaRuolo(ruolo: Ruolo): string {
  if (ruolo === 'admin') return 'Amministrazione';
  if (ruolo === 'chief') return 'Chief agent';
  return 'Agente';
}
