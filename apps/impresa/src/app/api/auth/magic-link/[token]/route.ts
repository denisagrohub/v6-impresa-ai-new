import { NextRequest, NextResponse } from 'next/server';
import { callOdooAPI } from '@/lib/odoo-adapter';
import { isOdooEnabled } from '@/config/system';
import { applyRateLimit } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { token: string } }) {
    const limited = applyRateLimit(req, 'magic-link', 20, 5 * 60 * 1000);
    if (!limited.ok) return limited.response;
    const tokenLimited = applyRateLimit(req, `magic-link-token:${params.token}`, 10, 5 * 60 * 1000);
    if (!tokenLimited.ok) return tokenLimited.response;
    if (!isOdooEnabled()) return NextResponse.json({ error: 'Odoo non configurato' }, { status: 503 });
    try {
        const r = await callOdooAPI(`/api/v1/auth/magic-link/${params.token}`, { method: 'GET' });
        return NextResponse.json(r.data, { headers: { 'Cache-Control': 'no-store' } });
    } catch (e: any) {
        return NextResponse.json({ error: e.message || 'Link non valido' }, { status: 404 });
    }
}
