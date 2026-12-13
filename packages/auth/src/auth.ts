import { NextRequest, NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'crypto';

export interface VerifiedSession {
    id: number;
    clientId: string;
    role: string;
    roles: string[];
}

interface TokenPayload {
    user_id?: unknown;
    role?: unknown;
    roles?: unknown;
    exp?: unknown;
}

function getJwtSecret(): Buffer | null {
    const secret = process.env.ODOO_JWT_SECRET || process.env.JWT_SECRET;
    return secret ? Buffer.from(secret, 'utf8') : null;
}

function base64UrlDecode(segment: string): Buffer {
    return Buffer.from(segment.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

export function verifySessionToken(token: string): VerifiedSession | null {
    const secret = getJwtSecret();
    if (!secret) return null;
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some(part => !part)) return null;
    const [header, payload, signature] = parts;
    const expected = createHmac('sha256', secret).update(`${header}.${payload}`).digest();
    const given = base64UrlDecode(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
        const data = JSON.parse(base64UrlDecode(payload).toString('utf8')) as TokenPayload;
        if (typeof data.user_id !== 'number' || typeof data.role !== 'string') return null;
        if (typeof data.exp === 'number' && Date.now() / 1000 > data.exp) return null;
        const roles = Array.isArray(data.roles)
            ? data.roles.filter((r): r is string => typeof r === 'string')
            : [data.role];
        return { id: data.user_id, clientId: String(data.user_id), role: data.role, roles };
    } catch {
        return null;
    }
}

function extractSessionToken(req: NextRequest): string | null {
    const tokenCookie = req.cookies.get('token')?.value;
    if (tokenCookie) return tokenCookie;
    const authHeader = req.headers.get('authorization') || '';
    if (authHeader.startsWith('JWT ')) return authHeader.substring(4).trim();
    if (authHeader.startsWith('Bearer ')) return authHeader.substring(7).trim();
    const sessionCookie = req.cookies.get('pi_session')?.value;
    if (!sessionCookie) return null;
    try {
        const parsed = JSON.parse(decodeURIComponent(sessionCookie));
        return typeof parsed?.token === 'string' ? parsed.token : null;
    } catch {
        return null;
    }
}

export function getSession(req: NextRequest): VerifiedSession | null {
    const token = extractSessionToken(req);
    return token ? verifySessionToken(token) : null;
}

export function requirePermission(req: NextRequest, allowedRoles: string[]) {
    const session = getSession(req);
    if (!session) {
        return NextResponse.json({ error: 'Non autorizzato. Effettua il login.' }, { status: 401 });
    }
    const hasAccess = session.roles.some(r => allowedRoles.includes(r));
    if (!hasAccess) {
        return NextResponse.json({ error: 'Permesso negato. Ruolo non sufficiente.' }, { status: 403 });
    }
    return session;
}

export function requireAnyPermission(req: NextRequest, allowedRoles: string[]) {
    return requirePermission(req, allowedRoles);
}

export function handleAuthError(error: unknown) {
    console.error('Auth error:', error);
    return NextResponse.json({ error: 'Errore interno di autenticazione' }, { status: 500 });
}
