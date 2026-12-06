import { NextRequest, NextResponse } from 'next/server';

// Fase pratiche (1) di V6 Sign: risolutore puro di placeholder {{...}}.
// Dato un template (testo con segnaposto tipo {{azienda.ragioneSociale}}) e il
// dataset della pratica, restituisce il testo risolto, i placeholder usati e
// quelli rimasti senza valore. Nessuna persistenza, nessun segreto: la stessa
// logica vive anche lato PWA (js/pratiche.js) per il precompilato; questa
// route serve per la risoluzione server-side futura (render documenti).

const MAX_TEMPLATE = 100000;

export async function POST(req: NextRequest) {
  let template = '';
  let dataset: Record<string, unknown> = {};
  try {
    const body = await req.json();
    template = String(body?.template ?? '');
    if (body?.dataset && typeof body.dataset === 'object' && !Array.isArray(body.dataset)) {
      dataset = body.dataset;
    }
  } catch {
    return NextResponse.json({ ok: false, error: 'body JSON mancante' }, { status: 400 });
  }
  if (!template || template.length > MAX_TEMPLATE) {
    return NextResponse.json({ ok: false, error: 'template mancante o troppo grande (max 100.000 caratteri)' }, { status: 400 });
  }

  const get = (path: string): unknown =>
    path.split('.').reduce<unknown>((acc, k) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[k] : undefined), dataset);

  const used = new Set<string>();
  const missing = new Set<string>();
  const resolved = template.replace(/\{\{\s*([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)*)\s*\}\}/g, (_m, path: string) => {
    used.add(path);
    const v = get(path);
    if (v === undefined || v === null || v === '') {
      missing.add(path);
      return '';
    }
    return String(v);
  });

  return NextResponse.json({
    ok: true,
    resolved,
    used: Array.from(used).sort(),
    missing: Array.from(missing).sort(),
    resolvedAt: new Date().toISOString(),
  });
}
