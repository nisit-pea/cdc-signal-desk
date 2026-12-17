import { NextResponse } from 'next/server';
import { getSettings } from '@/lib/data-service';
import { dbQueryStrict, hasDatabaseUrl } from '@/lib/db';

export const dynamic = 'force-dynamic';

function toIsoDate(val: unknown): string {
    if (val instanceof Date) return val.toISOString().slice(0, 10);
    if (typeof val === 'string') return val.slice(0, 10);
    return '';
}

function toNum(val: unknown, fallback = 0): number {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
}

export async function GET() {
    if (!hasDatabaseUrl()) {
        return NextResponse.json(
            { error: 'DATABASE_URL is not configured' },
            { status: 503 },
        );
    }

    try {
        const { settings } = await getSettings();
        const usdThbRate = settings.usdThbRate || 34.5;

        const [accRes, openRes, closedRes, txRes, snapRes] = await Promise.all([
            dbQueryStrict<{
                account_id: 'SET' | 'US' | 'CRYPTO' | 'GOLD';
                market: 'SET' | 'US' | 'CRYPTO' | 'GOLD';
                currency: 'THB' | 'USD';
                initial_capital: string;
                cash_balance: string;
                started_at: Date | string;
                updated_at: Date | string;
            }>(
                `
        SELECT account_id, market, currency, initial_capital, cash_balance, started_at, updated_at
        FROM demo_accounts
        ORDER BY CASE account_id WHEN 'SET' THEN 1 WHEN 'US' THEN 2 WHEN 'CRYPTO' THEN 3 ELSE 4 END
        `,
            ),
            dbQueryStrict<{
                id: string;
                account_id: 'SET' | 'US' | 'CRYPTO' | 'GOLD';
                symbol: string;
                market: 'SET' | 'US' | 'CRYPTO' | 'GOLD';
                currency: 'THB' | 'USD';
                signal_tag: string;
                entry_date: Date | string;
                entry_price: string;
                initial_stop_loss: string;
                current_stop_loss: string;
                qty: string;
                initial_risk_amount: string;
                entry_fee: string;
                stage_size_mult: string | null;
                weekly_substage: string | null;
                regime_label: string | null;
                last_raw_close: string | null;
                last_trade_date: Date | string | null;
            }>(
                `
        SELECT t.id, t.account_id, t.symbol, t.market, t.currency, t.signal_tag,
               t.entry_date, t.entry_price, t.initial_stop_loss, t.current_stop_loss,
               t.qty, t.initial_risk_amount, t.entry_fee, t.stage_size_mult,
               t.weekly_substage, t.regime_label,
               s.last_raw_close, s.last_trade_date
        FROM demo_trades t
        LEFT JOIN indicator_states s ON s.symbol = t.symbol
        WHERE t.status = 'OPEN'
        ORDER BY t.entry_date DESC, t.id DESC
        `,
            ),
            dbQueryStrict<{
                id: string;
                account_id: 'SET' | 'US' | 'CRYPTO' | 'GOLD';
                symbol: string;
                market: 'SET' | 'US' | 'CRYPTO' | 'GOLD';
                currency: 'THB' | 'USD';
                signal_tag: string;
                entry_date: Date | string;
                entry_price: string;
                exit_date: Date | string;
                exit_price: string;
                exit_reason: string | null;
                qty: string;
                initial_risk_amount: string;
                entry_fee: string;
                exit_fee: string;
                stage_size_mult: string | null;
                weekly_substage: string | null;
                regime_label: string | null;
                realized_pnl: string;
                r_multiple: string;
            }>(
                `
        SELECT id, account_id, symbol, market, currency, signal_tag,
               entry_date, entry_price, exit_date, exit_price, exit_reason,
               qty, initial_risk_amount, entry_fee, exit_fee,
               stage_size_mult, weekly_substage, regime_label,
               realized_pnl, r_multiple
        FROM demo_trades
        WHERE status = 'CLOSED'
        ORDER BY exit_date DESC, id DESC
        LIMIT 200
        `,
            ),
            dbQueryStrict<{
                id: string;
                account_id: 'SET' | 'US' | 'CRYPTO' | 'GOLD';
                trade_id: string | null;
                symbol: string;
                tx_date: Date | string;
                side: 'BUY' | 'SELL';
                qty: string;
                raw_price: string;
                exec_price: string;
                slippage_bps: number;
                fee: string;
                gross_amount: string;
                net_amount: string;
                signal_type: string;
                notes: string | null;
            }>(
                `
        SELECT id, account_id, trade_id, symbol, tx_date, side, qty,
               raw_price, exec_price, slippage_bps, fee, gross_amount, net_amount,
               signal_type, notes
        FROM demo_transactions
        ORDER BY tx_date DESC, id DESC
        LIMIT 100
        `,
            ),
            dbQueryStrict<{
                account_id: 'SET' | 'US' | 'CRYPTO' | 'GOLD';
                snapshot_date: Date | string;
                cash_balance: string;
                market_value: string;
                total_equity: string;
                realized_pnl_cum: string;
                unrealized_pnl: string;
                open_positions: number;
            }>(
                `
        SELECT account_id, snapshot_date, cash_balance, market_value,
               total_equity, realized_pnl_cum, unrealized_pnl, open_positions
        FROM demo_equity_snapshots
        ORDER BY snapshot_date ASC
        `,
            ),
        ]);

        const openTrades = openRes.rows.map((r) => {
            const entryPrice = toNum(r.entry_price);
            const qty = toNum(r.qty);
            const entryFee = toNum(r.entry_fee);
            const lastPrice = r.last_raw_close !== null ? toNum(r.last_raw_close) : entryPrice;
            const marketValue = lastPrice * qty;
            const unrealizedPnl = (lastPrice - entryPrice) * qty - entryFee;
            const costBasis = entryPrice * qty + entryFee;
            const unrealizedPct = costBasis > 0 ? (unrealizedPnl / costBasis) * 100 : 0;

            return {
                id: String(r.id),
                accountId: r.account_id,
                symbol: r.symbol,
                market: r.market,
                currency: r.currency,
                signalTag: r.signal_tag,
                entryDate: toIsoDate(r.entry_date),
                entryPrice,
                lastPrice,
                lastTradeDate: r.last_trade_date ? toIsoDate(r.last_trade_date) : null,
                initialStopLoss: toNum(r.initial_stop_loss),
                currentStopLoss: toNum(r.current_stop_loss),
                qty,
                initialRiskAmount: toNum(r.initial_risk_amount),
                entryFee,
                marketValue,
                unrealizedPnl,
                unrealizedPct,
                stageSizeMult: r.stage_size_mult !== null ? toNum(r.stage_size_mult) : null,
                weeklySubstage: r.weekly_substage,
                regimeLabel: r.regime_label,
            };
        });

        const closedTrades = closedRes.rows.map((r) => ({
            id: String(r.id),
            accountId: r.account_id,
            symbol: r.symbol,
            market: r.market,
            currency: r.currency,
            signalTag: r.signal_tag,
            entryDate: toIsoDate(r.entry_date),
            entryPrice: toNum(r.entry_price),
            exitDate: toIsoDate(r.exit_date),
            exitPrice: toNum(r.exit_price),
            exitReason: r.exit_reason ?? '',
            qty: toNum(r.qty),
            initialRiskAmount: toNum(r.initial_risk_amount),
            entryFee: toNum(r.entry_fee),
            exitFee: toNum(r.exit_fee),
            stageSizeMult: r.stage_size_mult !== null ? toNum(r.stage_size_mult) : null,
            weeklySubstage: r.weekly_substage,
            regimeLabel: r.regime_label,
            realizedPnl: toNum(r.realized_pnl),
            rMultiple: toNum(r.r_multiple),
        }));

        const snapshots = snapRes.rows.map((r) => ({
            accountId: r.account_id,
            snapshotDate: toIsoDate(r.snapshot_date),
            cashBalance: toNum(r.cash_balance),
            marketValue: toNum(r.market_value),
            totalEquity: toNum(r.total_equity),
            realizedPnlCum: toNum(r.realized_pnl_cum),
            unrealizedPnl: toNum(r.unrealized_pnl),
            openPositions: Number(r.open_positions ?? 0),
        }));

        const accounts = accRes.rows.map((a) => {
            const initialCapital = toNum(a.initial_capital);
            const cashBalance = toNum(a.cash_balance);
            const acctOpen = openTrades.filter((t) => t.accountId === a.account_id);
            const acctClosed = closedTrades.filter((t) => t.accountId === a.account_id);
            const acctSnaps = snapshots.filter((s) => s.accountId === a.account_id);

            const marketValue = acctOpen.reduce((sum, t) => sum + t.marketValue, 0);
            const unrealizedPnl = acctOpen.reduce((sum, t) => sum + t.unrealizedPnl, 0);
            const realizedPnl = acctClosed.reduce((sum, t) => sum + t.realizedPnl, 0);
            const totalEquity = cashBalance + marketValue;
            const totalReturnPct =
                initialCapital > 0 ? ((totalEquity - initialCapital) / initialCapital) * 100 : 0;

            const wins = acctClosed.filter((t) => t.realizedPnl > 0);
            const losses = acctClosed.filter((t) => t.realizedPnl <= 0);
            const winRate = acctClosed.length > 0 ? (wins.length / acctClosed.length) * 100 : 0;
            const grossProfit = wins.reduce((sum, t) => sum + t.realizedPnl, 0);
            const grossLoss = Math.abs(losses.reduce((sum, t) => sum + t.realizedPnl, 0));
            const profitFactor =
                grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 99.99 : 0;
            const avgR =
                acctClosed.length > 0
                    ? acctClosed.reduce((sum, t) => sum + t.rMultiple, 0) / acctClosed.length
                    : 0;

            let peak = initialCapital;
            let maxDrawdownPct = 0;
            for (const s of acctSnaps) {
                if (s.totalEquity > peak) peak = s.totalEquity;
                if (peak > 0) {
                    const dd = ((peak - s.totalEquity) / peak) * 100;
                    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
                }
            }

            return {
                accountId: a.account_id,
                market: a.market,
                currency: a.currency,
                initialCapital,
                cashBalance,
                marketValue,
                totalEquity,
                realizedPnl,
                unrealizedPnl,
                totalReturnPct,
                openPositions: acctOpen.length,
                closedTradesCount: acctClosed.length,
                winRate,
                profitFactor,
                avgR,
                maxDrawdownPct,
                startedAt: toIsoDate(a.started_at),
            };
        });

        const transactions = txRes.rows.map((r) => ({
            id: String(r.id),
            accountId: r.account_id,
            tradeId: r.trade_id ? String(r.trade_id) : null,
            symbol: r.symbol,
            txDate: toIsoDate(r.tx_date),
            side: r.side,
            qty: toNum(r.qty),
            rawPrice: toNum(r.raw_price),
            execPrice: toNum(r.exec_price),
            slippageBps: Number(r.slippage_bps ?? 0),
            fee: toNum(r.fee),
            grossAmount: toNum(r.gross_amount),
            netAmount: toNum(r.net_amount),
            signalType: r.signal_type,
            notes: r.notes ?? '',
        }));

        return NextResponse.json({
            source: 'postgres',
            usdThbRate,
            accounts,
            openTrades,
            closedTrades,
            transactions,
            snapshots,
        });
    } catch (err) {
        return NextResponse.json(
            { error: err instanceof Error ? err.message : 'Failed to load demo portfolio' },
            { status: 500 },
        );
    }
}