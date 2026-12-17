import { NextResponse } from 'next/server';
import { dbQueryStrict, hasDatabaseUrl } from '@/lib/db';

export const dynamic = 'force-dynamic';

function toNum(val: unknown, fallback = 0): number {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
}

function toNullableNum(val: unknown): number | null {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
}

export async function GET() {
    if (!hasDatabaseUrl()) {
        return NextResponse.json(
            { error: 'DATABASE_URL is not configured' },
            { status: 503 },
        );
    }

    try {
        const runRes = await dbQueryStrict<{
            id: string;
            ran_at: Date | string;
            source: string;
            market_filter: string;
            warmup_bars: number;
            apply_blackout: boolean;
            set_commission_pct: string | null;
            us_commission_pct: string | null;
            crypto_commission_pct: string | null;
            slippage_bps_set: number | null;
            slippage_bps_us: number | null;
            slippage_bps_crypto: number | null;
            gold_commission_pct?: string | null;
            slippage_bps_gold?: number | null;
        }>(
            `
      SELECT id, ran_at, source, market_filter, warmup_bars, apply_blackout,
             set_commission_pct, us_commission_pct, crypto_commission_pct,
             slippage_bps_set, slippage_bps_us, slippage_bps_crypto,
             gold_commission_pct, slippage_bps_gold
      FROM backtest_runs
      ORDER BY ran_at DESC, id DESC
      LIMIT 1
      `,
        );

        if (runRes.rows.length === 0) {
            return NextResponse.json({
                source: 'postgres',
                latestRun: null,
                results: [],
            });
        }

        const r = runRes.rows[0];
        const runId = Number(r.id);

        const rowsRes = await dbQueryStrict<{
            id: string;
            market: 'SET' | 'US' | 'CRYPTO' | 'GOLD';
            currency: 'THB' | 'USD';
            variant: 'A' | 'B' | 'C' | 'D';
            label: string;
            symbols_count: number;
            trades: number;
            open_positions: number;
            win_rate_pct: string;
            profit_factor: string | null;
            expectancy_r: string;
            net_return_pct: string;
            max_drawdown_pct: string;
            blocked_stage: number;
            blocked_chop: number;
            blocked_history: number;
            blocked_blackout: number;
            short_study_count: number;
        }>(
            `
      SELECT id, market, currency, variant, label,
             symbols_count, trades, open_positions,
             win_rate_pct, profit_factor, expectancy_r,
             net_return_pct, max_drawdown_pct,
             blocked_stage, blocked_chop, blocked_history,
             blocked_blackout, short_study_count
      FROM backtest_results
      WHERE run_id = $1
      ORDER BY CASE market WHEN 'SET' THEN 1 WHEN 'US' THEN 2 WHEN 'CRYPTO' THEN 3 ELSE 4 END,
               variant ASC
      `,
            [runId],
        );

        return NextResponse.json({
            source: 'postgres',
            latestRun: {
                id: String(r.id),
                ranAt:
                    r.ran_at instanceof Date
                        ? r.ran_at.toISOString()
                        : String(r.ran_at),
                source: r.source,
                marketFilter: r.market_filter,
                warmupBars: Number(r.warmup_bars),
                applyBlackout: Boolean(r.apply_blackout),
                setCommissionPct: toNullableNum(r.set_commission_pct),
                usCommissionPct: toNullableNum(r.us_commission_pct),
                cryptoCommissionPct: toNullableNum(r.crypto_commission_pct),
                slippageBpsSet: r.slippage_bps_set ?? null,
                slippageBpsUs: r.slippage_bps_us ?? null,
                slippageBpsCrypto: r.slippage_bps_crypto ?? null,
                goldCommissionPct: toNullableNum(r.gold_commission_pct),
                slippageBpsGold: r.slippage_bps_gold ?? null,
            },
            results: rowsRes.rows.map((x) => ({
                id: String(x.id),
                market: x.market,
                currency: x.currency,
                variant: x.variant,
                label: x.label,
                symbolsCount: Number(x.symbols_count),
                trades: Number(x.trades),
                openPositions: Number(x.open_positions),
                winRatePct: toNum(x.win_rate_pct),
                profitFactor: toNullableNum(x.profit_factor),
                expectancyR: toNum(x.expectancy_r),
                netReturnPct: toNum(x.net_return_pct),
                maxDrawdownPct: toNum(x.max_drawdown_pct),
                blockedStage: Number(x.blocked_stage),
                blockedChop: Number(x.blocked_chop),
                blockedHistory: Number(x.blocked_history),
                blockedBlackout: Number(x.blocked_blackout),
                shortStudyCount: Number(x.short_study_count),
            })),
        });
    } catch (err) {
        return NextResponse.json(
            { error: err instanceof Error ? err.message : 'Failed to load backtest results' },
            { status: 500 },
        );
    }
}