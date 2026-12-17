import { revalidatePath } from 'next/cache';
import { NextRequest, NextResponse } from 'next/server';
import { getSettings } from '@/lib/data-service';
import { dbQueryStrict, hasDatabaseUrl } from '@/lib/db';

export const dynamic = 'force-dynamic';

type TargetAccount = 'ALL' | 'SET' | 'US' | 'CRYPTO' | 'GOLD';

export async function POST(request: NextRequest) {
    if (!hasDatabaseUrl()) {
        return NextResponse.json(
            { error: 'DATABASE_URL is not configured' },
            { status: 503 },
        );
    }

    try {
        const body = (await request.json().catch(() => ({}))) as {
            accountId?: string;
        };
        const raw = (body.accountId ?? 'ALL').trim().toUpperCase();
        if (
            raw !== 'ALL' &&
            raw !== 'SET' &&
            raw !== 'US' &&
            raw !== 'CRYPTO' &&
            raw !== 'GOLD'
        ) {
            return NextResponse.json(
                { error: 'accountId must be ALL, SET, US, CRYPTO, or GOLD' },
                { status: 400 },
            );
        }
        const target: TargetAccount = raw;
        const targets: Array<'SET' | 'US' | 'CRYPTO' | 'GOLD'> =
            target === 'ALL' ? ['SET', 'US', 'CRYPTO', 'GOLD'] : [target];

        const { settings } = await getSettings();
        const capMap: Record<'SET' | 'US' | 'CRYPTO' | 'GOLD', number> = {
            SET: settings.setCapitalThb,
            US: settings.usCapitalUsd,
            CRYPTO: settings.cryptoCapitalUsd ?? 10000,
            GOLD: settings.goldCapitalUsd ?? 10000,
        };

        for (const acc of targets) {
            const cap = capMap[acc];
            await dbQueryStrict('DELETE FROM demo_transactions WHERE account_id = $1', [acc]);
            await dbQueryStrict('DELETE FROM demo_trades WHERE account_id = $1', [acc]);
            await dbQueryStrict('DELETE FROM demo_equity_snapshots WHERE account_id = $1', [acc]);
            await dbQueryStrict(
                `
        UPDATE demo_accounts
        SET initial_capital = $2,
            cash_balance = $2,
            started_at = CURRENT_DATE,
            updated_at = NOW()
        WHERE account_id = $1
        `,
                [acc, cap],
            );
        }

        revalidatePath('/demo-portfolio');
        return NextResponse.json({ reset: targets, status: 'ok' });
    } catch (err) {
        return NextResponse.json(
            { error: err instanceof Error ? err.message : 'Failed to reset demo portfolio' },
            { status: 500 },
        );
    }
}