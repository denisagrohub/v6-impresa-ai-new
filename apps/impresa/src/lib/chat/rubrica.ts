/* Rubrica del telefono (Contact Picker API): permette di scegliere un
 * contatto dal dispositivo per compilare i dati della controparte esterna
 * e inviarle le credenziali con il canale giusto (email o WhatsApp).
 * L'API esiste su Chrome/Android (anche come PWA installata); su iOS Safari
 * non c'è, quindi l'interfaccia la nasconde e si inserisce a mano. */

export interface ContattoTelefono {
  nome: string;
  email?: string;
  tel?: string;
}

interface ContattoSelezionato {
  name?: string[];
  email?: string[];
  tel?: string[];
}

interface ContactsManager {
  select(props: string[], options?: { multiple?: boolean }): Promise<ContattoSelezionato[]>;
}

declare global {
  interface Navigator {
    contacts?: ContactsManager;
  }
}

export function rubricaDisponibile(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.contacts?.select === 'function';
}

export async function scegliContattoTelefono(): Promise<ContattoTelefono | null> {
  if (!rubricaDisponibile()) return null;
  try {
    const scelti = await navigator.contacts!.select(['name', 'email', 'tel'], { multiple: false });
    const c = scelti && scelti[0];
    if (!c) return null;
    return {
      nome: (c.name && c.name[0]) || '',
      email: c.email && c.email[0],
      tel: c.tel && c.tel[0],
    };
  } catch {
    return null;
  }
}

/* Nome utente per l'account esterno (regole del server: a-z0-9._-, 2-40
 * caratteri). Preferisce la parte locale dell'email, altrimenti il nome. */
export function nomeUtenteDaContatto(nome: string, email?: string): string {
  const base = (email && email.split('@')[0]) || nome || '';
  const pulito = base
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._-]+/g, '.')
    .replace(/\.+/g, '.')
    .replace(/^\.|\.$/g, '')
    .slice(0, 40);
  return pulito.length >= 2 ? pulito : '';
}

/* Messaggio pronto per email o WhatsApp con le credenziali d'accesso. */
export function testoCredenziali(utente: string, password: string): string {
  return [
    'Ciao!',
    'Ti ho dato accesso alla trattativa su V6 Chat.',
    '',
    'Indirizzo: https://www.v6impresa.it/chat',
    `Utente: ${utente}`,
    `Password: ${password}`,
    '',
    'Ti consiglio di cambiare la password al primo accesso.',
  ].join('\n');
}
