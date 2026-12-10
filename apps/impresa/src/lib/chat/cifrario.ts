/* Cifratura degli allegati riservati, tutta nel browser (Web Crypto nativo,
 * nessuna dipendenza): AES-256-GCM con chiave derivata dalla passphrase del
 * tavolo via PBKDF2 (100.000 iterazioni, sale = id della stanza). Sul server
 * arriva solo un blob illeggibile: nemmeno chi accede al database può aprire
 * il documento. La passphrase la condividono i membri del tavolo. */

const ITERAZIONI = 100000;

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function daBase64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* TextEncoder/TextDecoder e crypto.subtle esistono solo nel browser: qui
 * giriamo sempre in un gestore click (client-side). */
function contesto(): { enc: SubtleCrypto; testo: (s: string) => Uint8Array<ArrayBuffer> } {
  if (typeof window === 'undefined' || !window.crypto?.subtle) {
    throw new Error('Cifratura disponibile solo nel browser');
  }
  return {
    enc: window.crypto.subtle,
    testo: (s: string) => new TextEncoder().encode(s),
  };
}

async function chiaveDa(passphrase: string, sale: string, enc: SubtleCrypto): Promise<CryptoKey> {
  const base = await enc.importKey('raw', contesto().testo(passphrase), 'PBKDF2', false, ['deriveKey']);
  return enc.deriveKey(
    { name: 'PBKDF2', salt: contesto().testo(sale), iterations: ITERAZIONI, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/* Cifra un file: ritorna il blob cifrato e l'iv in base64 (viaggia nel
 * messaggio, non e' segreto: il segreto e' la passphrase). */
export async function cifraBlob(
  file: Blob,
  passphrase: string,
  sale: string,
): Promise<{ blob: Blob; iv: string }> {
  const enc = contesto().enc;
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const chiave = await chiaveDa(passphrase, sale, enc);
  const chiaro = new Uint8Array(await file.arrayBuffer());
  const cifrato = new Uint8Array(await enc.encrypt({ name: 'AES-GCM', iv }, chiave, chiaro));
  return { blob: new Blob([new Uint8Array(cifrato)]), iv: base64(iv) };
}

/* Inverso: decifra il blob scaricato con la passphrase del tavolo. */
export async function decifraBlob(
  blob: Blob,
  passphrase: string,
  sale: string,
  ivBase64: string,
): Promise<Blob> {
  const enc = contesto().enc;
  const chiave = await chiaveDa(passphrase, sale, enc);
  const cifrato = new Uint8Array(await blob.arrayBuffer());
  const chiaro = await enc.decrypt({ name: 'AES-GCM', iv: daBase64(ivBase64) }, chiave, cifrato);
  return new Blob([new Uint8Array(chiaro)]);
}
