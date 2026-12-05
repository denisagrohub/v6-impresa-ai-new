import { NextRequest, NextResponse } from 'next/server';

// V6 Sign: ancoraggio temporale OpenTimestamps, dentro V6 Sign e fuori da Odoo.
// Il client PWA invia l'hash SHA-256 del PDF firmato; questa route lo inoltra
// ai calendar OTS (gratuiti, aggregano su Bitcoin) e restituisce la prova .ots.
// Nessuna persistenza lato server: la prova vive nel certificato, nella cache
// IndexedDB del firmatario e come allegato email. Best-effort: se tutti i
// calendar falliscono il certificato esce comunque senza ancoraggio.

const CALENDARS = [
  'https://a.pool.opentimestamps.org',
  'https://b.pool.opentimestamps.org',
  'https://a.pool.eternitywall.com',
  'https://ots.btc.catallaxy.com',
];

const HEX_64 = /^[0-9a-f]{64}$/i;
const TIMEOUT_MS = 8000;

export async function POST(req: NextRequest) {
  let sha256 = '';
  try {
    const body = await req.json();
    sha256 = String(body?.sha256 ?? '').trim().toLowerCase();
  } catch {
    return NextResponse.json({ ok: false, error: 'body JSON mancante' }, { status: 400 });
  }
  if (!HEX_64.test(sha256)) {
    return NextResponse.json({ ok: false, error: 'sha256 non valido (attesi 64 caratteri esadecimali)' }, { status: 400 });
  }

  const digest = new Uint8Array(Buffer.from(sha256, 'hex'));
  const results = await Promise.allSettled(CALENDARS.map(async (calendar) => {
    const res = await fetch(calendar + '/digest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: digest,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`${calendar}: HTTP ${res.status}`);
    const proof = Buffer.from(await res.arrayBuffer());
    if (!proof.length) throw new Error(`${calendar}: prova vuota`);
    return { calendar, proof: proof.toString('base64') };
  }));

  const ok = results
    .filter((r): r is PromiseFulfilledResult<{ calendar: string; proof: string }> => r.status === 'fulfilled')
    .map((r) => r.value);
  if (!ok.length) {
    const errors = results
      .filter((r) => r.status === 'rejected')
      .map((r) => (r as PromiseRejectedResult).reason?.message || 'errore');
    return NextResponse.json({ ok: false, error: 'nessun calendar OpenTimestamps raggiungibile: ' + errors.join(' | ') }, { status: 502 });
  }

  return NextResponse.json({
    ok: true,
    type: 'OpenTimestamps (Bitcoin)',
    sha256,
    calendar: ok[0].calendar,
    calendars_ok: ok.length,
    proof: ok[0].proof,
    submitted_at: new Date().toISOString(),
    status: 'Inviato - in attesa di conferma nel blocco',
  });
}
