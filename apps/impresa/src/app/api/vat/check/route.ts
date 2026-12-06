import { NextRequest, NextResponse } from 'next/server';

// Verifica Partite IVA di V6 (fase gratuita): il check digit italiano viene
// calcolato qui (offline, algoritmo ufficiale); l'esistenza e lo stato attivo
// arrivano da VIES, l'API ufficiale gratuita della Commissione Europea.
// Proxy same-origin perche' il browser non incappi nel CORS di VIES. Nessuna
// chiave, nessuna persistenza; se VIES non risponde la risposta lo dichiara
// onestamente (fail-open): il dato non blocca MAI il salvataggio in anagrafica.

const EU_MS = new Set([
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR',
  'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO',
  'SE', 'SI', 'SK', 'XI',
]);

const TIMEOUT_MS = 8000;

function itCheckDigitValid(number: string): boolean {
  if (/^0+$/.test(number)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const d = Number(number[i]);
    sum += i % 2 === 0 ? d : (d * 2 > 9 ? d * 2 - 9 : d * 2);
  }
  return (10 - (sum % 10)) % 10 === Number(number[10]);
}

function parseVat(raw: string): { country: string; number: string } | null {
  const clean = raw.toUpperCase().replace(/[\s.\-]/g, '');
  const itMatch = /^(IT)?(\d{11})$/.exec(clean);
  if (itMatch) return { country: 'IT', number: itMatch[2] };
  const euMatch = /^([A-Z]{2})([A-Z0-9]{2,12})$/.exec(clean);
  if (euMatch && euMatch[1] !== 'IT' && /\d/.test(euMatch[2])) return { country: euMatch[1], number: euMatch[2] };
  return null;
}

async function checkVies(country: string, number: string) {
  try {
    const res = await fetch('https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number', {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ countryCode: country, vatNumber: number }),
    });
    if (!res.ok) return { exists: null, note: `VIES ha risposto HTTP ${res.status}`, requestId: '' };
    const data = await res.json().catch(() => ({}));
    if (typeof data?.valid !== 'boolean') {
      return { exists: null, note: 'VIES non ha fornito un esito valido', requestId: '' };
    }
    return {
      exists: data.valid,
      name: typeof data.name === 'string' && data.name !== '---' ? data.name.trim() : '',
      address: typeof data.address === 'string' && data.address !== '---' ? data.address.trim() : '',
      requestId: typeof data.requestIdentifier === 'string' ? data.requestIdentifier : '',
    };
  } catch {
    return { exists: null, note: 'VIES non raggiungibile', requestId: '' };
  }
}

export async function POST(req: NextRequest) {
  let vat = '';
  try {
    const body = await req.json();
    vat = String(body?.vat ?? '').trim();
  } catch {
    return NextResponse.json({ ok: false, error: 'body JSON mancante' }, { status: 400 });
  }
  if (!vat || vat.length > 20) {
    return NextResponse.json({ ok: false, error: 'partita IVA non valida' }, { status: 400 });
  }

  const parsed = parseVat(vat);
  if (!parsed) {
    return NextResponse.json({
      ok: true, input: vat, format: 'invalid',
      reason: "formato non riconosciuto: per l'Italia 11 cifre (eventualmente con prefisso IT), per l'estero prefisso paese + numero",
      exists: null, checkedAt: new Date().toISOString(),
    });
  }

  // Il check digit italiano e' definitivo: se non torna, la P.IVA non esiste
  // in questo formato e non serve interrogare VIES.
  if (parsed.country === 'IT' && !itCheckDigitValid(parsed.number)) {
    return NextResponse.json({
      ok: true, input: vat, country: 'IT', vat: parsed.number, format: 'invalid',
      reason: 'cifra di controllo errata: le 11 cifre non tornano, ricontrolla',
      exists: null, checkedAt: new Date().toISOString(),
    });
  }

  if (!EU_MS.has(parsed.country)) {
    return NextResponse.json({
      ok: true, input: vat, country: parsed.country, vat: parsed.number,
      format: 'valid', exists: null,
      note: 'verifica VIES non disponibile per questo paese (fuori UE)',
      checkedAt: new Date().toISOString(),
    });
  }

  const vies = await checkVies(parsed.country, parsed.number);
  return NextResponse.json({
    ok: true, input: vat, country: parsed.country, vat: parsed.number,
    format: 'valid', exists: vies.exists, name: vies.name || undefined,
    address: vies.address || undefined, note: vies.note,
    requestId: vies.requestId || undefined,
    checkedAt: new Date().toISOString(),
  });
}
