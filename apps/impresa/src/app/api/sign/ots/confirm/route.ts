import { NextRequest, NextResponse } from 'next/server';

// V6 Sign: conferma dell'ancoraggio OpenTimestamps. I calendar firmano dentro
// il blocco Bitcoin piu' recente; questa route recupera dal calendar la prova
// aggiornata (con l'attestazione Bitcoin) per un hash gia' ancorato. Se non
// c'e' ancora conferma risponde confirmed=false senza errori: si puo'
// richiamare piu' volte finche' non arriva la conferma.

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

  for (const calendar of CALENDARS) {
    try {
      const res = await fetch(`${calendar}/timestamp/${sha256}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) continue;
      const proof = Buffer.from(await res.arrayBuffer());
      if (!proof.length) continue;
      return NextResponse.json({
        ok: true,
        sha256,
        calendar,
        proof: proof.toString('base64'),
        confirmed: true,
        confirmed_at: new Date().toISOString(),
      });
    } catch {
      continue;
    }
  }

  return NextResponse.json({ ok: true, sha256, confirmed: false });
}
