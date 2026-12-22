import { NextResponse } from 'next/server';
import { dbQueryStrict } from '@/lib/db';
import { verifyPullAuth } from '@/lib/reporting-hub';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    if (process.env.HUB_HEALTH_AUTH_REQUIRED === 'true' && !verifyPullAuth(request)) {
        return NextResponse.json(
            { ok: false, error: 'Unauthorized' },
            { status: 401, headers: { 'Cache-Control': 'no-store' } }
        );
    }

    try {
        await dbQueryStrict('SELECT 1 AS ok');
        return NextResponse.json(
            {
                ok: true,
                service: process.env.HUB_APP_ID?.trim() || 'cdc-signal-desk',
                timestamp: new Date().toISOString(),
            },
            { status: 200, headers: { 'Cache-Control': 'no-store' } }
        );
    } catch {
        return NextResponse.json(
            { ok: false, error: 'Database unhealthy' },
            { status: 503, headers: { 'Cache-Control': 'no-store' } }
        );
    }
}
