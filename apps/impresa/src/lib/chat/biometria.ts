/* Sblocco con impronta (WebAuthn, autenticatore di piattaforma).
 *
 * E' una serratura locale, non un'autenticazione: la sessione resta nel
 * localStorage del dispositivo e il vero controllo dell'identita' resta
 * lato server. Serve a non lasciare la chat aperta a chi prende in mano
 * il telefono: al rientro l'app chiede il dito (o il volto, secondo cio'
 * che il dispositivo offre) e senza risposta si riparte dal login.
 * Tutto vive sul dispositivo: nessun server, nessun costo, funziona anche
 * offline, fail-open (se la credenziale non e' piu' valida si rientra con
 * la password).
 */

const CHIAVE = 'v6chat.biometrico';

export interface ImprontaSalvata {
  /* Id della credenziale in base64url, come restituito dall'autenticatore. */
  credId: string;
  /* Origine a cui la credenziale e' legata (il browser la richiede a ogni uso). */
  rpId: string;
}

function inBase64url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binario = '';
  for (let i = 0; i < bytes.length; i++) binario += String.fromCharCode(bytes[i]);
  return btoa(binario).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function daBase64url(testo: string): Uint8Array<ArrayBuffer> {
  const standard = testo.replace(/-/g, '+').replace(/_/g, '/');
  const riempita = standard + '='.repeat((4 - (standard.length % 4)) % 4);
  const binario = atob(riempita);
  const bytes = new Uint8Array(new ArrayBuffer(binario.length));
  for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
  return bytes;
}

export function improntaSalvata(): ImprontaSalvata | null {
  if (typeof window === 'undefined') return null;
  try {
    const grezzo = window.localStorage.getItem(CHIAVE);
    return grezzo ? (JSON.parse(grezzo) as ImprontaSalvata) : null;
  } catch {
    return null;
  }
}

/* Serve https (o localhost) e un autenticatore di piattaforma con sensore. */
export async function improntaDisponibile(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.isSecureContext || !window.PublicKeyCredential) return false;
  try {
    return await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

/* Registra la credenziale: va chiamata dentro un gesto dell'utente (il
 * pulsante nelle Impostazioni), il browser chiede il dito una sola volta. */
export async function registraImpronta(): Promise<ImprontaSalvata> {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'V6 Chat' },
      user: {
        id: crypto.getRandomValues(new Uint8Array(16)),
        name: 'v6chat',
        displayName: 'V6 Chat',
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { userVerification: 'required' },
      timeout: 60000,
      attestation: 'none',
    },
  });
  if (!cred) throw new Error('Impronta non registrata');
  const publicKey = cred as PublicKeyCredential;
  const salvata = { credId: inBase64url(publicKey.rawId), rpId: window.location.hostname };
  try {
    window.localStorage.setItem(CHIAVE, JSON.stringify(salvata));
  } catch {
    throw new Error('Memoria del dispositivo piena: impronta non salvata');
  }
  return salvata;
}

export function rimuoviImpronta(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(CHIAVE);
}

/* Chiede il dito: true se l'autenticatore riconosce l'utente, false se
 * rifiuta, non risponde o la credenziale non esiste piu' sul dispositivo. */
export async function chiediImpronta(): Promise<boolean> {
  const salvata = improntaSalvata();
  if (!salvata) return false;
  try {
    const cred = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        allowCredentials: [{ type: 'public-key', id: daBase64url(salvata.credId) }],
        userVerification: 'required',
        timeout: 60000,
        rpId: salvata.rpId,
      },
    });
    return !!cred;
  } catch {
    return false;
  }
}
