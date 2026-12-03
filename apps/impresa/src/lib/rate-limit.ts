import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

interface Bucket {
    count: number;
    resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10000;

function prune(now: number) {
    if (buckets.size < MAX_BUCKETS) return;
    for (const [key, bucket] of buckets) {
        if (bucket.resetAt <= now) buckets.delete(key);
    }
}

export function rateLimit(
    key: string,
    limit: number,
    windowMs: number,
): { ok: boolean; retryAfterSeconds: number } {
    const now = Date.now();
    prune(now);
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return { ok: true, retryAfterSeconds: 0 };
    }
    bucket.count += 1;
    if (bucket.count > limit) {
        return {
            ok: false,
            retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
        };
    }
    return { ok: true, retryAfterSeconds: 0 };
}

export function getClientIp(req: NextRequest): string {
    const forwarded = req.headers.get('x-forwarded-for');
    if (forwarded) return forwarded.split(',')[0].trim();
    return req.headers.get('x-real-ip') || 'unknown';
}

export function applyRateLimit(
    req: NextRequest,
    scope: string,
    limit: number,
    windowMs: number,
): { ok: true } | { ok: false; response: Response } {
    const result = rateLimit(`${scope}:${getClientIp(req)}`, limit, windowMs);
    if (result.ok) return { ok: true };
    return {
        ok: false,
        response: NextResponse.json(
            { error: 'Troppe richieste. Riprova più tardi.' },
            { status: 429, headers: { 'Retry-After': String(result.retryAfterSeconds) } },
        ),
    };
}
