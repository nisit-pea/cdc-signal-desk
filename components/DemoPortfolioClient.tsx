'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Download, FileSpreadsheet, RefreshCw, RotateCcw, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import { downloadCsv, downloadXlsx, todayStamp, type ExportSheet } from '@/lib/export-utils';

type AccountId = 'SET' | 'US' | 'CRYPTO' | 'GOLD';
type TabKey = 'ALL' | AccountId;

interface DemoAccount {
    accountId: AccountId;
    market: AccountId;
    currency: 'THB' | 'USD';
    initialCapital: number;
    cashBalance: number;
    marketValue: number;
    totalEquity: number;
    realizedPnl: number;
    unrealizedPnl: number;
    totalReturnPct: number;
    openPositions: number;
    closedTradesCount: number;
    winRate: number;
    profitFactor: number;
    avgR: number;
    maxDrawdownPct: number;
    startedAt: string;
}

interface OpenTrade {
    id: string;
    accountId: AccountId;
    symbol: string;
    market: AccountId;
    currency: 'THB' | 'USD';
    signalTag: string;
    entryDate: string;
    entryPrice: number;
    lastPrice: number;
    lastTradeDate: string | null;
    initialStopLoss: number;
    currentStopLoss: number;
    qty: number;
    initialRiskAmount: number;
    entryFee: number;
    marketValue: number;
    unrealizedPnl: number;
    unrealizedPct: number;
    stageSizeMult: number | null;
    weeklySubstage: string | null;
    regimeLabel: string | null;
}

interface ClosedTrade {
    id: string;
    accountId: AccountId;
    symbol: string;
    market: AccountId;
    currency: 'THB' | 'USD';
    signalTag: string;
    entryDate: string;
    entryPrice: number;
    exitDate: string;
    exitPrice: number;
    exitReason: string;
    qty: number;
    initialRiskAmount: number;
    entryFee: number;
    exitFee: number;
    stageSizeMult: number | null;
    weeklySubstage: string | null;
    regimeLabel: string | null;
    realizedPnl: number;
    rMultiple: number;
}

interface BreakdownRow {
    key: string;
    label: string;
    closedCount: number;
    openCount: number;
    winRatePct: number;
    avgR: number;
    realizedPnl: number;
}

interface DemoTx {
    id: string;
    accountId: AccountId;
    tradeId: string | null;
    symbol: string;
    txDate: string;
    side: 'BUY' | 'SELL';
    qty: number;
    rawPrice: number;
    execPrice: number;
    slippageBps: number;
    fee: number;
    grossAmount: number;
    netAmount: number;
    signalType: string;
    notes: string;
}

interface EquitySnapshot {
    accountId: AccountId;
    snapshotDate: string;
    cashBalance: number;
    marketValue: number;
    totalEquity: number;
    realizedPnlCum: number;
    unrealizedPnl: number;
    openPositions: number;
}

interface OverviewResponse {
    source: string;
    usdThbRate: number;
    accounts: DemoAccount[];
    openTrades: OpenTrade[];
    closedTrades: ClosedTrade[];
    transactions: DemoTx[];
    snapshots: EquitySnapshot[];
}

function fmtMoney(val: number, currency: 'THB' | 'USD'): string {
    const prefix = currency === 'THB' ? '฿' : '$';
    const sign = val < 0 ? '-' : '';
    return `${sign}${prefix}${Math.abs(val).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;
}

function fmtSignedMoney(val: number, currency: 'THB' | 'USD'): string {
    const prefix = currency === 'THB' ? '฿' : '$';
    const sign = val > 0 ? '+' : val < 0 ? '-' : '';
    return `${sign}${prefix}${Math.abs(val).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;
}

function fmtQty(val: number, market: AccountId): string {
    if (market === 'SET') {
        return val.toLocaleString('en-US', { maximumFractionDigits: 0 });
    }
    if (market === 'CRYPTO') {
        return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
    }
    if (market === 'GOLD') {
        return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

function fmtPrice(val: number, currency: 'THB' | 'USD', market: AccountId): string {
    const prefix = currency === 'THB' ? '฿' : '$';
    const maxDigits = market === 'CRYPTO' ? (val >= 100 ? 2 : 6) : 2;
    return `${prefix}${val.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: maxDigits,
    })}`;
}

function buildBreakdown(
    closedTrades: ClosedTrade[],
    openTrades: OpenTrade[],
    keyFn: (t: { signalTag: string; weeklySubstage: string | null }) => string,
    labelFn: (k: string) => string,
    toViewCurrency: (val: number, curr: 'THB' | 'USD') => number,
): BreakdownRow[] {
    const map = new Map<
        string,
        { closedCount: number; wins: number; rSum: number; pnlSum: number; openCount: number }
    >();

    const ensure = (k: string) => {
        let entry = map.get(k);
        if (!entry) {
            entry = { closedCount: 0, wins: 0, rSum: 0, pnlSum: 0, openCount: 0 };
            map.set(k, entry);
        }
        return entry;
    };

    for (const t of closedTrades) {
        const k = keyFn(t);
        const e = ensure(k);
        e.closedCount += 1;
        if (t.realizedPnl > 0) e.wins += 1;
        e.rSum += t.rMultiple;
        e.pnlSum += toViewCurrency(t.realizedPnl, t.currency);
    }

    for (const t of openTrades) {
        const k = keyFn(t);
        const e = ensure(k);
        e.openCount += 1;
    }

    return Array.from(map.entries())
        .map(([key, v]) => ({
            key,
            label: labelFn(key),
            closedCount: v.closedCount,
            openCount: v.openCount,
            winRatePct: v.closedCount > 0 ? (v.wins / v.closedCount) * 100 : 0,
            avgR: v.closedCount > 0 ? v.rSum / v.closedCount : 0,
            realizedPnl: v.pnlSum,
        }))
        .sort((a, b) => b.realizedPnl - a.realizedPnl || b.closedCount - a.closedCount || b.openCount - a.openCount);
}

function BreakdownTableCard({
    title,
    subtitle,
    rows,
    currency,
}: {
    title: string;
    subtitle: string;
    rows: BreakdownRow[];
    currency: 'THB' | 'USD';
}) {
    return (
        <div className="card-primary space-y-3">
            <div>
                <h2 className="type-title-md text-[var(--color-ink)]">{title}</h2>
                <p className="type-body-sm text-[var(--color-muted)]">{subtitle}</p>
            </div>
            <div className="overflow-x-auto -mx-6 px-6">
                <table className="w-full min-w-[420px] border-collapse">
                    <thead>
                        <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                            <th className="rounded-l-2xl py-2.5 px-3 text-left font-medium">กลุ่ม</th>
                            <th className="py-2.5 px-3 text-right font-medium">ปิด (เปิด)</th>
                            <th className="py-2.5 px-3 text-right font-medium">Win%</th>
                            <th className="py-2.5 px-3 text-right font-medium">Avg R</th>
                            <th className="rounded-r-2xl py-2.5 px-3 text-right font-medium">Realized PnL</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.length === 0 ? (
                            <tr>
                                <td colSpan={5} className="py-7 text-center type-body-sm text-[var(--color-muted)]">
                                    ยังไม่มีข้อมูลสถิติไม้เทรดในหมวดนี้
                                </td>
                            </tr>
                        ) : (
                            rows.map((r) => (
                                <tr key={r.key} className="border-b border-[var(--color-hairline)]">
                                    <td className="py-2.5 px-3 type-mono-sm text-[var(--color-ink)]">{r.label}</td>
                                    <td className="py-2.5 px-3 text-right type-mono-sm text-[var(--color-ink)]">
                                        {r.closedCount}{' '}
                                        <span className="text-[var(--color-muted)]">({r.openCount})</span>
                                    </td>
                                    <td className="py-2.5 px-3 text-right type-mono-sm text-[var(--color-ink)]">
                                        {r.closedCount > 0 ? `${r.winRatePct.toFixed(1)}%` : '—'}
                                    </td>
                                    <td
                                        className="py-2.5 px-3 text-right type-mono-sm"
                                        style={{
                                            color:
                                                r.closedCount === 0
                                                    ? 'var(--color-muted)'
                                                    : r.avgR >= 0
                                                        ? 'var(--color-positive)'
                                                        : 'var(--color-negative)',
                                        }}
                                    >
                                        {r.closedCount > 0 ? `${r.avgR >= 0 ? '+' : ''}${r.avgR.toFixed(2)}R` : '—'}
                                    </td>
                                    <td
                                        className="py-2.5 px-3 text-right type-mono-sm"
                                        style={{
                                            color:
                                                r.closedCount === 0
                                                    ? 'var(--color-muted)'
                                                    : r.realizedPnl >= 0
                                                        ? 'var(--color-positive)'
                                                        : 'var(--color-negative)',
                                        }}
                                    >
                                        {r.closedCount > 0 ? fmtSignedMoney(r.realizedPnl, currency) : '—'}
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}

function EquityCurveSvg({
    points,
    currency,
}: {
    points: Array<{ date: string; equity: number }>;
    currency: 'THB' | 'USD';
}) {
    if (points.length === 0) {
        return (
            <div className="flex h-44 items-center justify-center rounded-2xl bg-[var(--color-surface-subtle)] type-body-sm text-[var(--color-muted)]">
                ยังไม่มีข้อมูล Snapshot รายวัน — ระบบจะบันทึกอัตโนมัติหลังจบรอบซิงก์รายวัน
            </div>
        );
    }

    const width = 760;
    const height = 180;
    const padX = 16;
    const padY = 18;
    const values = points.map((p) => p.equity);
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const range = maxVal - minVal || 1;

    const coords = points.map((p, idx) => {
        const x =
            points.length === 1
                ? width / 2
                : padX + (idx / (points.length - 1)) * (width - padX * 2);
        const y = height - padY - ((p.equity - minVal) / range) * (height - padY * 2);
        return { x, y, ...p };
    });

    const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
    const first = coords[0];
    const last = coords[coords.length - 1];
    const isUp = last.equity >= first.equity;
    const strokeColor = isUp ? 'var(--color-positive)' : 'var(--color-negative)';

    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between type-mono-sm text-[var(--color-muted)]">
                <span>เริ่มต้น: {first.date} ({fmtMoney(first.equity, currency)})</span>
                <span>ล่าสุด: {last.date} ({fmtMoney(last.equity, currency)})</span>
            </div>
            <div className="w-full overflow-hidden rounded-2xl border border-[var(--color-hairline)] bg-[var(--color-surface-subtle)] p-2">
                <svg viewBox={`0 0 ${width} ${height}`} className="h-44 w-full" preserveAspectRatio="none">
                    <path
                        d={linePath}
                        fill="none"
                        stroke={strokeColor}
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                    {coords.map((c) => (
                        <circle key={c.date} cx={c.x} cy={c.y} r="3.5" fill={strokeColor}>
                            <title>{`${c.date}: ${fmtMoney(c.equity, currency)}`}</title>
                        </circle>
                    ))}
                </svg>
            </div>
        </div>
    );
}

export function DemoPortfolioClient() {
    const [data, setData] = useState<OverviewResponse | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<TabKey>('ALL');
    const [resetting, setResetting] = useState(false);

    const loadData = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const res = await fetch('/api/demo/overview', { cache: 'no-store' });
            const json = await res.json();
            if (!res.ok) {
                setError(json.error || 'ไม่สามารถโหลดข้อมูลพอร์ตจำลองได้');
            } else {
                setData(json as OverviewResponse);
            }
        } catch {
            setError('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void loadData();
    }, [loadData]);

    const handleReset = async () => {
        const label = activeTab === 'ALL' ? 'ทั้ง 4 กระเป๋า (SET, US, CRYPTO, GOLD)' : `กระเป๋า ${activeTab}`;
        const confirmed = window.confirm(
            `ยืนยันรีเซ็ตพอร์ตจำลอง ${label}?
ประวัติไม้เทรด ธุรกรรม และกราฟ Equity จะถูกล้างและเริ่มนับใหม่ตั้งแต่วันนี้`,
        );
        if (!confirmed) return;

        setResetting(true);
        setError(null);
        try {
            const res = await fetch('/api/demo/reset', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ accountId: activeTab }),
            });
            const json = await res.json();
            if (!res.ok) {
                setError(json.error || 'ไม่สามารถรีเซ็ตพอร์ตได้');
            } else {
                await loadData();
            }
        } catch {
            setError('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
        } finally {
            setResetting(false);
        }
    };

    const view = useMemo(() => {
        if (!data) return null;
        const fx = data.usdThbRate || 34.5;

        if (activeTab !== 'ALL') {
            const acc = data.accounts.find((a) => a.accountId === activeTab);
            if (!acc) return null;
            const points = data.snapshots
                .filter((s) => s.accountId === activeTab)
                .map((s) => ({ date: s.snapshotDate, equity: s.totalEquity }));
            return {
                currency: acc.currency,
                initialCapital: acc.initialCapital,
                cashBalance: acc.cashBalance,
                marketValue: acc.marketValue,
                totalEquity: acc.totalEquity,
                realizedPnl: acc.realizedPnl,
                unrealizedPnl: acc.unrealizedPnl,
                totalReturnPct: acc.totalReturnPct,
                winRate: acc.winRate,
                profitFactor: acc.profitFactor,
                avgR: acc.avgR,
                maxDrawdownPct: acc.maxDrawdownPct,
                closedCount: acc.closedTradesCount,
                startedAt: acc.startedAt,
                openTrades: data.openTrades.filter((t) => t.accountId === activeTab),
                closedTrades: data.closedTrades.filter((t) => t.accountId === activeTab),
                transactions: data.transactions.filter((t) => t.accountId === activeTab),
                bySignal: buildBreakdown(
                    data.closedTrades.filter((t) => t.accountId === activeTab),
                    data.openTrades.filter((t) => t.accountId === activeTab),
                    (t) => t.signalTag || 'UNKNOWN',
                    (k) => k,
                    (v) => v,
                ),
                byStage: buildBreakdown(
                    data.closedTrades.filter((t) => t.accountId === activeTab),
                    data.openTrades.filter((t) => t.accountId === activeTab),
                    (t) => t.weeklySubstage || 'N/A',
                    (k) => (k === 'N/A' ? 'ไม่ระบุ Stage' : `Stage ${k}`),
                    (v) => v,
                ),
                points,
            };
        }

        // Combined THB view
        const toThb = (val: number, curr: 'THB' | 'USD') => (curr === 'USD' ? val * fx : val);
        const initialCapital = data.accounts.reduce((s, a) => s + toThb(a.initialCapital, a.currency), 0);
        const cashBalance = data.accounts.reduce((s, a) => s + toThb(a.cashBalance, a.currency), 0);
        const marketValue = data.accounts.reduce((s, a) => s + toThb(a.marketValue, a.currency), 0);
        const totalEquity = cashBalance + marketValue;
        const realizedPnl = data.accounts.reduce((s, a) => s + toThb(a.realizedPnl, a.currency), 0);
        const unrealizedPnl = data.accounts.reduce((s, a) => s + toThb(a.unrealizedPnl, a.currency), 0);
        const totalReturnPct = initialCapital > 0 ? ((totalEquity - initialCapital) / initialCapital) * 100 : 0;

        const allClosed = data.closedTrades;
        const wins = allClosed.filter((t) => t.realizedPnl > 0);
        const losses = allClosed.filter((t) => t.realizedPnl <= 0);
        const winRate = allClosed.length > 0 ? (wins.length / allClosed.length) * 100 : 0;
        const grossProfit = wins.reduce((s, t) => s + toThb(t.realizedPnl, t.currency), 0);
        const grossLoss = Math.abs(losses.reduce((s, t) => s + toThb(t.realizedPnl, t.currency), 0));
        const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 99.99 : 0;
        const avgR =
            allClosed.length > 0
                ? allClosed.reduce((s, t) => s + t.rMultiple, 0) / allClosed.length
                : 0;

        // Aggregate equity snapshots by date in THB
        const byDate = new Map<string, number>();
        const currMap = new Map<AccountId, 'THB' | 'USD'>(data.accounts.map((a) => [a.accountId, a.currency]));
        for (const s of data.snapshots) {
            const c = currMap.get(s.accountId) ?? 'USD';
            byDate.set(s.snapshotDate, (byDate.get(s.snapshotDate) ?? 0) + toThb(s.totalEquity, c));
        }
        const points = Array.from(byDate.entries())
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([date, equity]) => ({ date, equity }));

        let peak = initialCapital;
        let maxDrawdownPct = 0;
        for (const p of points) {
            if (p.equity > peak) peak = p.equity;
            if (peak > 0) {
                const dd = ((peak - p.equity) / peak) * 100;
                if (dd > maxDrawdownPct) maxDrawdownPct = dd;
            }
        }

        return {
            currency: 'THB' as const,
            initialCapital,
            cashBalance,
            marketValue,
            totalEquity,
            realizedPnl,
            unrealizedPnl,
            totalReturnPct,
            winRate,
            profitFactor,
            avgR,
            maxDrawdownPct,
            closedCount: allClosed.length,
            startedAt: data.accounts[0]?.startedAt ?? '',
            openTrades: data.openTrades,
            closedTrades: data.closedTrades,
            transactions: data.transactions,
            bySignal: buildBreakdown(
                data.closedTrades,
                data.openTrades,
                (t) => t.signalTag || 'UNKNOWN',
                (k) => k,
                toThb,
            ),
            byStage: buildBreakdown(
                data.closedTrades,
                data.openTrades,
                (t) => t.weeklySubstage || 'N/A',
                (k) => (k === 'N/A' ? 'ไม่ระบุ Stage' : `Stage ${k}`),
                toThb,
            ),
            points,
        };
    }, [data, activeTab]);

    const handleExportCsv = () => {
        if (!view) return;
        const headers = [
            'Status', 'Wallet', 'Symbol', 'Currency', 'Signal Tag', 'Weekly Stage',
            'Entry Date', 'Entry Price', 'Exit/Last Date', 'Exit/Last Price',
            'Qty', 'PnL', 'R-Multiple', 'Exit Reason',
        ];
        const rows = [
            ...view.openTrades.map((t) => [
                'OPEN', t.accountId, t.symbol, t.currency, t.signalTag, t.weeklySubstage ?? '',
                t.entryDate, t.entryPrice, t.lastTradeDate ?? '', t.lastPrice,
                t.qty, t.unrealizedPnl, '', 'OPEN',
            ]),
            ...view.closedTrades.map((t) => [
                'CLOSED', t.accountId, t.symbol, t.currency, t.signalTag, t.weeklySubstage ?? '',
                t.entryDate, t.entryPrice, t.exitDate, t.exitPrice,
                t.qty, t.realizedPnl, t.rMultiple, t.exitReason,
            ]),
        ];
        downloadCsv(`cdc-demo-portfolio-${activeTab.toLowerCase()}-${todayStamp()}.csv`, headers, rows);
    };

    const handleExportXlsx = () => {
        if (!data || !view) return;
        const scopedAccounts =
            activeTab === 'ALL'
                ? data.accounts
                : data.accounts.filter((a) => a.accountId === activeTab);

        const sheets: ExportSheet[] = [
            {
                name: 'Summary',
                headers: [
                    'Wallet', 'Currency', 'Initial Capital', 'Cash Balance', 'Market Value',
                    'Total Equity', 'Return %', 'Realized PnL', 'Unrealized PnL',
                    'Open Positions', 'Closed Trades', 'Win Rate %', 'Profit Factor', 'Avg R', 'Max DD %',
                ],
                rows: scopedAccounts.map((a) => [
                    a.accountId, a.currency, a.initialCapital, a.cashBalance, a.marketValue,
                    a.totalEquity, a.totalReturnPct, a.realizedPnl, a.unrealizedPnl,
                    a.openPositions, a.closedTradesCount, a.winRate, a.profitFactor, a.avgR, a.maxDrawdownPct,
                ]),
            },
            {
                name: 'Open Positions',
                headers: [
                    'Wallet', 'Symbol', 'Signal Tag', 'Stage', 'Regime', 'Entry Date',
                    'Qty', 'Entry Price', 'Last Price', 'Trailing Stop', 'Market Value',
                    'Unrealized PnL', 'Unrealized %',
                ],
                rows: view.openTrades.map((t) => [
                    t.accountId, t.symbol, t.signalTag, t.weeklySubstage ?? '', t.regimeLabel ?? '',
                    t.entryDate, t.qty, t.entryPrice, t.lastPrice, t.currentStopLoss,
                    t.marketValue, t.unrealizedPnl, t.unrealizedPct,
                ]),
            },
            {
                name: 'Closed Trades',
                headers: [
                    'Wallet', 'Symbol', 'Signal Tag', 'Stage', 'Regime', 'Entry Date',
                    'Exit Date', 'Qty', 'Entry Price', 'Exit Price', 'Entry Fee', 'Exit Fee',
                    'Realized PnL', 'R-Multiple', 'Exit Reason',
                ],
                rows: view.closedTrades.map((t) => [
                    t.accountId, t.symbol, t.signalTag, t.weeklySubstage ?? '', t.regimeLabel ?? '',
                    t.entryDate, t.exitDate, t.qty, t.entryPrice, t.exitPrice, t.entryFee, t.exitFee,
                    t.realizedPnl, t.rMultiple, t.exitReason,
                ]),
            },
            {
                name: 'Transactions',
                headers: [
                    'Date', 'Wallet', 'Side', 'Symbol', 'Qty', 'Raw Price', 'Exec Price',
                    'Slippage (bps)', 'Fee', 'Gross Amount', 'Net Amount', 'Signal', 'Notes',
                ],
                rows: view.transactions.map((tx) => [
                    tx.txDate, tx.accountId, tx.side, tx.symbol, tx.qty, tx.rawPrice, tx.execPrice,
                    tx.slippageBps, tx.fee, tx.grossAmount, tx.netAmount, tx.signalType, tx.notes,
                ]),
            },
            {
                name: 'By Signal & Stage',
                headers: ['Category', 'Group', 'Closed', 'Open', 'Win Rate %', 'Avg R', `Realized PnL (${view.currency})`],
                rows: [
                    ...view.bySignal.map((r) => ['signal_tag', r.label, r.closedCount, r.openCount, r.winRatePct, r.avgR, r.realizedPnl]),
                    ...view.byStage.map((r) => ['weekly_substage', r.label, r.closedCount, r.openCount, r.winRatePct, r.avgR, r.realizedPnl]),
                ],
            },
        ];
        downloadXlsx(`cdc-demo-portfolio-${activeTab.toLowerCase()}-${todayStamp()}.xlsx`, sheets);
    };

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                <div>
                    <div className="flex items-center gap-2.5">
                        <h1 className="type-headline-lg text-[var(--color-ink)]">
                            Auto Paper-Trading Portfolio
                        </h1>
                        <span className="rounded-full bg-[var(--color-surface-subtle)] px-3 py-0.5 type-label-md text-[var(--color-muted)]">
                            Forward Test · EOD Auto
                        </span>
                    </div>
                    <p className="type-body-sm text-[var(--color-muted)] mt-1">
                        พอร์ตจำลองจับคู่อัตโนมัติจากสัญญาณ Phase 1 (`is_executable = TRUE`) แยก 4 กระเป๋า SET (THB), US (USD), CRYPTO (USD) และ GOLD (USD)
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
                    <button
                        type="button"
                        onClick={handleExportCsv}
                        disabled={!view}
                        className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-4 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50 cursor-pointer ui-transition"
                    >
                        <Download className="h-4 w-4" strokeWidth={1.5} />
                        <span>CSV</span>
                    </button>
                    <button
                        type="button"
                        onClick={handleExportXlsx}
                        disabled={!view}
                        className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-4 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50 cursor-pointer ui-transition"
                    >
                        <FileSpreadsheet className="h-4 w-4" strokeWidth={1.5} />
                        <span>Excel</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => void loadData()}
                        disabled={loading}
                        className="inline-flex h-10 items-center gap-2 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-4 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50 cursor-pointer ui-transition"
                    >
                        <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.5} />
                        <span>รีเฟรช</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => void handleReset()}
                        disabled={resetting || loading}
                        className="inline-flex h-10 items-center gap-2 rounded-full border border-[var(--color-danger)] bg-[var(--color-surface)] px-4 type-label-md text-[var(--color-danger)] hover:bg-[var(--zone-red-tint)] disabled:opacity-50 cursor-pointer ui-transition"
                    >
                        <RotateCcw className="h-4 w-4" strokeWidth={1.5} />
                        <span>{resetting ? 'กำลังรีเซ็ต...' : 'รีเซ็ตพอร์ต'}</span>
                    </button>
                </div>
            </div>

            {/* Wallet Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex flex-wrap items-center rounded-full bg-[var(--color-surface-subtle)] p-1">
                    {(
                        [
                            { key: 'ALL', label: 'รวมทุกพอร์ต (THB)' },
                            { key: 'SET', label: 'SET (THB)' },
                            { key: 'US', label: 'US (USD)' },
                            { key: 'CRYPTO', label: 'CRYPTO (USD)' },
                            { key: 'GOLD', label: 'GOLD (USD)' },
                        ] as const
                    ).map((tab) => (
                        <button
                            key={tab.key}
                            type="button"
                            onClick={() => setActiveTab(tab.key)}
                            className={`rounded-full px-4 py-1.5 type-label-md cursor-pointer ui-transition ${activeTab === tab.key
                                ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                                : 'text-[var(--color-ink)] hover:text-[var(--color-primary)]'
                                }`}
                        >
                            {tab.label}
                        </button>
                    ))}
                </div>

                {data && (
                    <span className="type-mono-sm text-[var(--color-muted)]">
                        FX อ้างอิง: 1 USD = {data.usdThbRate.toFixed(2)} THB
                    </span>
                )}
            </div>

            {error && (
                <div className="rounded-2xl bg-[var(--zone-red-tint)] px-4 py-3 type-body-sm text-[var(--zone-red-on-tint)]">
                    {error}
                </div>
            )}

            {loading && !view ? (
                <div className="card-primary py-16 text-center type-body-md text-[var(--color-muted)]">
                    กำลังโหลดข้อมูลพอร์ตจำลอง...
                </div>
            ) : view ? (
                <>
                    {/* KPI Summary Cards */}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                        <div className="card-primary space-y-1.5">
                            <div className="flex items-center justify-between text-[var(--color-muted)]">
                                <span className="type-label-md">มูลค่าพอร์ตรวม (Equity)</span>
                                <Wallet className="h-4 w-4" strokeWidth={1.5} />
                            </div>
                            <div className="type-headline-md type-mono-md text-[var(--color-ink)]">
                                {fmtMoney(view.totalEquity, view.currency)}
                            </div>
                            <div
                                className="type-mono-sm"
                                style={{
                                    color: view.totalReturnPct >= 0 ? 'var(--color-positive)' : 'var(--color-negative)',
                                }}
                            >
                                {view.totalReturnPct >= 0 ? '+' : ''}
                                {view.totalReturnPct.toFixed(2)}% จากทุน {fmtMoney(view.initialCapital, view.currency)}
                            </div>
                        </div>

                        <div className="card-primary space-y-1.5">
                            <div className="type-label-md text-[var(--color-muted)]">เงินสดคงเหลือ / มูลค่าหุ้นถือ</div>
                            <div className="type-headline-md type-mono-md text-[var(--color-ink)]">
                                {fmtMoney(view.cashBalance, view.currency)}
                            </div>
                            <div className="type-mono-sm text-[var(--color-muted)]">
                                ถือครอง: {fmtMoney(view.marketValue, view.currency)} ({view.openTrades.length} ไม้)
                            </div>
                        </div>

                        <div className="card-primary space-y-1.5">
                            <div className="flex items-center justify-between text-[var(--color-muted)]">
                                <span className="type-label-md">กำไร/ขาดทุน (Realized / Unrealized)</span>
                                {view.realizedPnl + view.unrealizedPnl >= 0 ? (
                                    <TrendingUp className="h-4 w-4 text-[var(--color-positive)]" strokeWidth={1.5} />
                                ) : (
                                    <TrendingDown className="h-4 w-4 text-[var(--color-negative)]" strokeWidth={1.5} />
                                )}
                            </div>
                            <div
                                className="type-headline-md type-mono-md"
                                style={{
                                    color:
                                        view.realizedPnl >= 0 ? 'var(--color-positive)' : 'var(--color-negative)',
                                }}
                            >
                                {fmtSignedMoney(view.realizedPnl, view.currency)}
                            </div>
                            <div className="type-mono-sm text-[var(--color-muted)]">
                                Unrealized: {fmtSignedMoney(view.unrealizedPnl, view.currency)}
                            </div>
                        </div>

                        <div className="card-primary space-y-1.5">
                            <div className="type-label-md text-[var(--color-muted)]">สถิติระบบ (Win Rate / R / DD)</div>
                            <div className="type-headline-md type-mono-md text-[var(--color-ink)]">
                                {view.winRate.toFixed(1)}% · {view.avgR >= 0 ? '+' : ''}{view.avgR.toFixed(2)}R
                            </div>
                            <div className="type-mono-sm text-[var(--color-muted)]">
                                PF {view.profitFactor.toFixed(2)} · Max DD -{view.maxDrawdownPct.toFixed(2)}% ({view.closedCount} ปิดแล้ว)
                            </div>
                        </div>
                    </div>

                    {/* Equity Curve */}
                    <div className="card-primary space-y-3">
                        <div className="flex items-center justify-between">
                            <h2 className="type-title-md text-[var(--color-ink)]">Equity Curve ({view.currency})</h2>
                            {view.startedAt && (
                                <span className="type-mono-sm text-[var(--color-muted)]">
                                    เริ่ม Forward Test: {view.startedAt}
                                </span>
                            )}
                        </div>
                        <EquityCurveSvg points={view.points} currency={view.currency} />
                    </div>

                    {/* Portfolio Performance Breakdown by signal_tag & weekly_substage */}
                    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                        <BreakdownTableCard
                            title="วิเคราะห์ผลตามสัญญาณเข้า (signal_tag)"
                            subtitle="เปรียบเทียบอัตราชนะ, Avg R และ Realized PnL แยกตามประเภทสัญญาณซื้อ"
                            rows={view.bySignal}
                            currency={view.currency}
                        />
                        <BreakdownTableCard
                            title="วิเคราะห์ผลตาม Weekly Stage (weekly_substage)"
                            subtitle="ตรวจสอบว่าเข้าเทรดใน Stage ใดให้ผลตอบแทนและความคุ้มค่า (R-Multiple) ดีที่สุด"
                            rows={view.byStage}
                            currency={view.currency}
                        />
                    </div>

                    {/* Open Positions */}
                    <div className="card-primary space-y-4">
                        <h2 className="type-title-md text-[var(--color-ink)]">
                            สถานะที่ถือครองอยู่ (Open Positions · {view.openTrades.length})
                        </h2>
                        <div className="overflow-x-auto -mx-6 px-6">
                            <table className="w-full min-w-[820px] border-collapse">
                                <thead>
                                    <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                                        <th className="rounded-l-2xl py-2.5 px-4 text-left font-medium">สินทรัพย์</th>
                                        <th className="py-2.5 px-4 text-left font-medium">สัญญาณเข้า</th>
                                        <th className="py-2.5 px-4 text-left font-medium">วันเข้า</th>
                                        <th className="py-2.5 px-4 text-right font-medium">จำนวน</th>
                                        <th className="py-2.5 px-4 text-right font-medium">ทุนเข้า</th>
                                        <th className="py-2.5 px-4 text-right font-medium">ราคาล่าสุด</th>
                                        <th className="py-2.5 px-4 text-right font-medium">Trailing Stop</th>
                                        <th className="rounded-r-2xl py-2.5 px-4 text-right font-medium">Unrealized PnL</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {view.openTrades.length === 0 ? (
                                        <tr>
                                            <td colSpan={8} className="py-8 text-center type-body-sm text-[var(--color-muted)]">
                                                ยังไม่มีไม้ที่เปิดอยู่ — ระบบจะเปิดไม้อัตโนมัติเมื่อเกิดสัญญาณ LONG (`is_executable = TRUE`)
                                            </td>
                                        </tr>
                                    ) : (
                                        view.openTrades.map((t) => (
                                            <tr key={t.id} className="border-b border-[var(--color-hairline)]">
                                                <td className="py-3 px-4">
                                                    <Link
                                                        href={`/stock/${encodeURIComponent(t.symbol)}`}
                                                        className="type-title-md text-[var(--color-ink)] hover:text-[var(--color-primary)]"
                                                    >
                                                        {t.symbol}
                                                    </Link>
                                                    <span className="ml-2 type-mono-sm text-[var(--color-muted)]">{t.market}</span>
                                                </td>
                                                <td className="py-3 px-4 type-mono-sm text-[var(--color-ink)]">{t.signalTag}</td>
                                                <td className="py-3 px-4 type-mono-sm text-[var(--color-muted)]">{t.entryDate}</td>
                                                <td className="py-3 px-4 text-right type-mono-md text-[var(--color-ink)]">
                                                    {fmtQty(t.qty, t.market)}
                                                </td>
                                                <td className="py-3 px-4 text-right type-mono-md text-[var(--color-ink)]">
                                                    {fmtPrice(t.entryPrice, t.currency, t.market)}
                                                </td>
                                                <td className="py-3 px-4 text-right type-mono-md text-[var(--color-ink)]">
                                                    {fmtPrice(t.lastPrice, t.currency, t.market)}
                                                </td>
                                                <td className="py-3 px-4 text-right type-mono-md text-[var(--color-danger)]">
                                                    {fmtPrice(t.currentStopLoss, t.currency, t.market)}
                                                </td>
                                                <td
                                                    className="py-3 px-4 text-right type-mono-md"
                                                    style={{
                                                        color: t.unrealizedPnl >= 0 ? 'var(--color-positive)' : 'var(--color-negative)',
                                                    }}
                                                >
                                                    {fmtSignedMoney(t.unrealizedPnl, t.currency)} ({t.unrealizedPct >= 0 ? '+' : ''}
                                                    {t.unrealizedPct.toFixed(2)}%)
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    {/* Closed Trades */}
                    <div className="card-primary space-y-4">
                        <h2 className="type-title-md text-[var(--color-ink)]">
                            ประวัติไม้ที่ปิดแล้ว (Closed Trades · {view.closedTrades.length})
                        </h2>
                        <div className="overflow-x-auto -mx-6 px-6">
                            <table className="w-full min-w-[820px] border-collapse">
                                <thead>
                                    <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                                        <th className="rounded-l-2xl py-2.5 px-4 text-left font-medium">สินทรัพย์</th>
                                        <th className="py-2.5 px-4 text-left font-medium">สัญญาณเข้า / เหตุผลออก</th>
                                        <th className="py-2.5 px-4 text-left font-medium">ช่วงเวลา</th>
                                        <th className="py-2.5 px-4 text-right font-medium">ราคาเข้า → ออก</th>
                                        <th className="py-2.5 px-4 text-right font-medium">Realized PnL</th>
                                        <th className="rounded-r-2xl py-2.5 px-4 text-right font-medium">R-Multiple</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {view.closedTrades.length === 0 ? (
                                        <tr>
                                            <td colSpan={6} className="py-8 text-center type-body-sm text-[var(--color-muted)]">
                                                ยังไม่มีประวัติไม้ที่ปิดแล้ว
                                            </td>
                                        </tr>
                                    ) : (
                                        view.closedTrades.map((t) => (
                                            <tr key={t.id} className="border-b border-[var(--color-hairline)]">
                                                <td className="py-3 px-4 type-title-md text-[var(--color-ink)]">
                                                    {t.symbol}
                                                    <span className="ml-2 type-mono-sm text-[var(--color-muted)]">{t.market}</span>
                                                </td>
                                                <td className="py-3 px-4 type-mono-sm text-[var(--color-muted)]">
                                                    {t.signalTag} → {t.exitReason}
                                                </td>
                                                <td className="py-3 px-4 type-mono-sm text-[var(--color-muted)]">
                                                    {t.entryDate} → {t.exitDate}
                                                </td>
                                                <td className="py-3 px-4 text-right type-mono-sm text-[var(--color-ink)]">
                                                    {fmtPrice(t.entryPrice, t.currency, t.market)} → {fmtPrice(t.exitPrice, t.currency, t.market)}
                                                </td>
                                                <td
                                                    className="py-3 px-4 text-right type-mono-md"
                                                    style={{
                                                        color: t.realizedPnl >= 0 ? 'var(--color-positive)' : 'var(--color-negative)',
                                                    }}
                                                >
                                                    {fmtSignedMoney(t.realizedPnl, t.currency)}
                                                </td>
                                                <td
                                                    className="py-3 px-4 text-right type-mono-md"
                                                    style={{
                                                        color: t.rMultiple >= 0 ? 'var(--color-positive)' : 'var(--color-negative)',
                                                    }}
                                                >
                                                    {t.rMultiple >= 0 ? '+' : ''}{t.rMultiple.toFixed(2)}R
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    {/* Recent Transactions */}
                    <div className="card-primary space-y-4">
                        <h2 className="type-title-md text-[var(--color-ink)]">
                            ธุรกรรมล่าสุด (Transactions · {view.transactions.length})
                        </h2>
                        <div className="overflow-x-auto -mx-6 px-6">
                            <table className="w-full min-w-[820px] border-collapse">
                                <thead>
                                    <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                                        <th className="rounded-l-2xl py-2.5 px-4 text-left font-medium">วันที่</th>
                                        <th className="py-2.5 px-4 text-left font-medium">ฝั่ง</th>
                                        <th className="py-2.5 px-4 text-left font-medium">สินทรัพย์</th>
                                        <th className="py-2.5 px-4 text-right font-medium">จำนวน</th>
                                        <th className="py-2.5 px-4 text-right font-medium">ราคาจับคู่</th>
                                        <th className="py-2.5 px-4 text-right font-medium">ค่าธรรมเนียม</th>
                                        <th className="rounded-r-2xl py-2.5 px-4 text-left font-medium">สัญญาณ</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {view.transactions.length === 0 ? (
                                        <tr>
                                            <td colSpan={7} className="py-8 text-center type-body-sm text-[var(--color-muted)]">
                                                ยังไม่มีรายการซื้อ-ขาย
                                            </td>
                                        </tr>
                                    ) : (
                                        view.transactions.map((tx) => {
                                            const curr = tx.accountId === 'SET' ? 'THB' : 'USD';
                                            return (
                                                <tr key={tx.id} className="border-b border-[var(--color-hairline)]">
                                                    <td className="py-3 px-4 type-mono-sm text-[var(--color-muted)]">{tx.txDate}</td>
                                                    <td className="py-3 px-4">
                                                        <span
                                                            className="rounded-full px-2.5 py-0.5 type-mono-sm"
                                                            style={{
                                                                backgroundColor:
                                                                    tx.side === 'BUY' ? 'var(--color-primary-tint)' : 'var(--zone-red-tint)',
                                                                color:
                                                                    tx.side === 'BUY' ? 'var(--color-on-primary-tint)' : 'var(--zone-red-on-tint)',
                                                            }}
                                                        >
                                                            {tx.side}
                                                        </span>
                                                    </td>
                                                    <td className="py-3 px-4 type-title-md text-[var(--color-ink)]">{tx.symbol}</td>
                                                    <td className="py-3 px-4 text-right type-mono-sm text-[var(--color-ink)]">
                                                        {fmtQty(tx.qty, tx.accountId)}
                                                    </td>
                                                    <td className="py-3 px-4 text-right type-mono-sm text-[var(--color-ink)]">
                                                        {fmtPrice(tx.execPrice, curr, tx.accountId)}
                                                    </td>
                                                    <td className="py-3 px-4 text-right type-mono-sm text-[var(--color-muted)]">
                                                        {fmtMoney(tx.fee, curr)}
                                                    </td>
                                                    <td className="py-3 px-4 type-mono-sm text-[var(--color-muted)]">{tx.signalType}</td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </>
            ) : null}
        </div>
    );
}