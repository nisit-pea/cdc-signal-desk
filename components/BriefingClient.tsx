'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, FileSpreadsheet, Printer } from 'lucide-react';
import { downloadXlsx, todayStamp, type ExportSheet } from '@/lib/export-utils';
import {
    formatIndexPoints,
    formatNumber,
    formatPrice,
    formatSignedPct,
} from '@/lib/format';
import type { DashboardPayload, MarketCode, WatchlistMarket } from '@/lib/types';
import { CDC_ZONES } from '@/lib/zones';

interface DemoAccountBrief {
    accountId: MarketCode;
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
}

interface OpenTradeBrief {
    id: string;
    accountId: MarketCode;
    symbol: string;
    currency: 'THB' | 'USD';
    signalTag: string;
    entryDate: string;
    entryPrice: number;
    lastPrice: number;
    currentStopLoss: number;
    qty: number;
    unrealizedPnl: number;
    unrealizedPct: number;
}

interface DemoOverviewBrief {
    usdThbRate: number;
    accounts: DemoAccountBrief[];
    openTrades: OpenTradeBrief[];
}

interface BacktestRunBrief {
    id: string;
    ranAt: string;
    warmupBars: number;
    applyBlackout: boolean;
}

interface BacktestRowBrief {
    id: string;
    market: MarketCode;
    currency: 'THB' | 'USD';
    variant: 'A' | 'B' | 'C' | 'D';
    label: string;
    symbolsCount: number;
    trades: number;
    winRatePct: number;
    profitFactor: number | null;
    expectancyR: number;
    netReturnPct: number;
    maxDrawdownPct: number;
}

interface BacktestApiBrief {
    latestRun: BacktestRunBrief | null;
    results: BacktestRowBrief[];
}

function formatAssetPrice(value: number, currency: 'THB' | 'USD', market: WatchlistMarket): string {
    if (market !== 'CRYPTO') return formatPrice(value, currency);
    if (!Number.isFinite(value) || value === 0) return '$0.00';
    const maxDigits = value >= 100 ? 2 : value >= 1 ? 4 : 8;
    return `$${value.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: maxDigits,
    })}`;
}

function fmtMoney(val: number, currency: 'THB' | 'USD'): string {
    const prefix = currency === 'THB' ? '฿' : '$';
    const sign = val < 0 ? '-' : '';
    return `${sign}${prefix}${Math.abs(val).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;
}

export function BriefingClient({
    initialDashboard,
}: {
    initialDashboard: DashboardPayload;
}) {
    const [demo, setDemo] = useState<DemoOverviewBrief | null>(null);
    const [backtest, setBacktest] = useState<BacktestApiBrief | null>(null);
    const [loadingExtra, setLoadingExtra] = useState(true);

    useEffect(() => {
        let cancelled = false;
        Promise.all([
            fetch('/api/demo/overview', { cache: 'no-store' })
                .then((r) => (r.ok ? r.json() : null))
                .catch(() => null),
            fetch('/api/backtest', { cache: 'no-store' })
                .then((r) => (r.ok ? r.json() : null))
                .catch(() => null),
        ]).then(([demoJson, btJson]) => {
            if (cancelled) return;
            if (demoJson && Array.isArray(demoJson.accounts)) {
                setDemo(demoJson as DemoOverviewBrief);
            }
            if (btJson && Array.isArray(btJson.results)) {
                setBacktest(btJson as BacktestApiBrief);
            }
            setLoadingExtra(false);
        });
        return () => {
            cancelled = true;
        };
    }, []);

    const topRs = useMemo(() => {
        return [...initialDashboard.actionableFeed]
            .filter((s) => s.mansfieldRs != null)
            .sort((a, b) => (b.mansfieldRs ?? -9999) - (a.mansfieldRs ?? -9999))
            .slice(0, 10);
    }, [initialDashboard.actionableFeed]);

    const handleExportWorkbook = () => {
        const { setIndex, sp500 } = initialDashboard.indices;
        const sheets: ExportSheet[] = [
            {
                name: 'Market & KPI',
                headers: ['หมวดหมู่', 'รายการ', 'ค่าล่าสุด', 'รายละเอียดเพิ่มเติม'],
                rows: [
                    ['Metadata', 'As of Date', initialDashboard.lastUpdated, initialDashboard.source],
                    ['Index', setIndex.label, setIndex.lastRawClose, `${setIndex.cdcZone} | ${formatSignedPct(setIndex.pctChange)} | RSI ${setIndex.rsi14.toFixed(1)}`],
                    ['Index', sp500.label, sp500.lastRawClose, `${sp500.cdcZone} | ${formatSignedPct(sp500.pctChange)} | RSI ${sp500.rsi14.toFixed(1)}`],
                    ['KPI', 'Buy Signal', initialDashboard.kpis.buySignalCount, 'First Green / Bull Div / Re-Entry'],
                    ['KPI', 'Watching Bull Div', initialDashboard.kpis.watchingBullDivCount, 'Bull Div Memory Active'],
                    ['KPI', 'Bear Caution', initialDashboard.kpis.bearCautionCount, 'Tighten Trailing Stop'],
                    ['KPI', 'Exit Signal', initialDashboard.kpis.exitSignalCount, 'First Red / Red Zone'],
                    ['KPI', 'Total Tracked', initialDashboard.totalSymbols, 'Active Watchlist Symbols'],
                ],
            },
            {
                name: 'Watchlist Signals',
                headers: [
                    'Symbol', 'Name', 'Market', 'Sector', 'Currency', 'Trade Date',
                    'Raw Close', 'Change %', 'CDC Zone', 'Stage', 'Regime', 'Gate',
                    'Mansfield RS', 'Active Signal', 'RSI(14)', 'ATR(14)', 'Suggested Stop',
                ],
                rows: initialDashboard.actionableFeed.map((s) => [
                    s.symbol,
                    s.thaiName,
                    s.market,
                    s.sector,
                    s.currency,
                    s.lastTradeDate,
                    s.lastRawClose,
                    s.pctChange,
                    s.cdcZone,
                    s.weeklySubstage ? `S${s.weeklySubstage}` : '',
                    s.regimeLabel ?? '',
                    s.gateStatus ?? '',
                    s.mansfieldRs ?? '',
                    s.activeSignal,
                    s.rsi14,
                    s.atr14,
                    s.suggestedStopLoss,
                ]),
            },
        ];

        if (demo) {
            sheets.push({
                name: 'Demo Portfolio',
                headers: [
                    'Wallet', 'Currency', 'Initial Capital', 'Cash', 'Market Value',
                    'Total Equity', 'Return %', 'Realized PnL', 'Unrealized PnL',
                    'Open', 'Closed', 'Win Rate %', 'PF', 'Avg R', 'Max DD %',
                ],
                rows: demo.accounts.map((a) => [
                    a.accountId,
                    a.currency,
                    a.initialCapital,
                    a.cashBalance,
                    a.marketValue,
                    a.totalEquity,
                    a.totalReturnPct,
                    a.realizedPnl,
                    a.unrealizedPnl,
                    a.openPositions,
                    a.closedTradesCount,
                    a.winRate,
                    a.profitFactor,
                    a.avgR,
                    a.maxDrawdownPct,
                ]),
            });

            if (demo.openTrades.length > 0) {
                sheets.push({
                    name: 'Open Positions',
                    headers: [
                        'Wallet', 'Symbol', 'Signal', 'Entry Date', 'Qty',
                        'Entry Price', 'Last Price', 'Stop Loss', 'Unrealized PnL', 'Unrealized %',
                    ],
                    rows: demo.openTrades.map((t) => [
                        t.accountId,
                        t.symbol,
                        t.signalTag,
                        t.entryDate,
                        t.qty,
                        t.entryPrice,
                        t.lastPrice,
                        t.currentStopLoss,
                        t.unrealizedPnl,
                        t.unrealizedPct,
                    ]),
                });
            }
        }

        if (backtest && backtest.results.length > 0) {
            sheets.push({
                name: 'Backtest A-D',
                headers: [
                    'Market', 'Currency', 'Variant', 'Label', 'Symbols', 'Trades',
                    'Win Rate %', 'Profit Factor', 'Expectancy (R)', 'Net Return %', 'Max DD %',
                ],
                rows: backtest.results.map((r) => [
                    r.market,
                    r.currency,
                    r.variant,
                    r.label,
                    r.symbolsCount,
                    r.trades,
                    r.winRatePct,
                    r.profitFactor ?? 'INF',
                    r.expectancyR,
                    r.netReturnPct,
                    r.maxDrawdownPct,
                ]),
            });
        }

        downloadXlsx(`cdc-briefing-${todayStamp()}.xlsx`, sheets);
    };

    const { setIndex, sp500 } = initialDashboard.indices;

    return (
        <div className="space-y-6 briefing-root">
            <style>{`
        @media print {
          @page { size: A4 portrait; margin: 12mm; }
          html, body {
            background: #ffffff !important;
            color: #0a1317 !important;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .briefing-root {
            color: #0a1317 !important;
          }
          .briefing-card {
            background: #ffffff !important;
            border: 1px solid #cbd5e1 !important;
            border-radius: 12px !important;
            break-inside: avoid;
            page-break-inside: avoid;
          }
          .briefing-table th {
            background: #f1f5f9 !important;
            color: #334155 !important;
          }
          .briefing-table td, .briefing-table th {
            border-bottom: 1px solid #e2e8f0 !important;
            padding: 5px 8px !important;
            font-size: 11px !important;
          }
        }
      `}</style>

            {/* Screen-Only Action Bar */}
            <div className="print:hidden flex flex-wrap items-center justify-between gap-3">
                <Link
                    href="/"
                    className="inline-flex h-10 items-center gap-2 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-4 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] ui-transition"
                >
                    <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
                    <span>กลับหน้าภาพรวม</span>
                </Link>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={handleExportWorkbook}
                        className="inline-flex h-10 items-center gap-2 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-4 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] cursor-pointer ui-transition"
                    >
                        <FileSpreadsheet className="h-4 w-4" strokeWidth={1.5} />
                        <span>ส่งออก Excel รวมทั้งระบบ (.xlsx)</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => window.print()}
                        className="inline-flex h-10 items-center gap-2 rounded-full bg-[var(--color-primary)] px-5 type-label-lg text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] cursor-pointer ui-transition"
                    >
                        <Printer className="h-4 w-4" strokeWidth={1.5} />
                        <span>พิมพ์ / บันทึกเป็น PDF</span>
                    </button>
                </div>
            </div>

            {/* Report Masthead */}
            <header className="briefing-card card-primary flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                <div>
                    <p className="type-label-md text-[var(--color-primary)]">
                        CDC SIGNAL DESK · EOD / WEEKLY EXECUTIVE BRIEFING
                    </p>
                    <h1 className="type-headline-lg text-[var(--color-ink)] mt-0.5">
                        รายงานสรุปสัญญาณตลาด พอร์ตจำลอง และผล Backtest
                    </h1>
                    <p className="type-body-sm text-[var(--color-muted)] mt-0.5">
                        CDC ActionZone V3 · Wilder&apos;s RSI Divergence · Weekly Stage (EMA 30W) · Mansfield RS (52W)
                    </p>
                </div>
                <div className="sm:text-right type-mono-sm text-[var(--color-muted)]">
                    <div>ข้อมูลล่าสุด: {initialDashboard.lastUpdated}</div>
                    <div>
                        ติดตามทั้งหมด {initialDashboard.totalSymbols} รายการ ({initialDashboard.source})
                    </div>
                </div>
            </header>

            {/* Section 1: Market Regime & KPI Summary */}
            <section className="briefing-card card-primary space-y-4">
                <h2 className="type-headline-md text-[var(--color-ink)]">
                    1. สภาวะตลาดหลัก (Market Regime) &amp; สรุปสัญญาณ
                </h2>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {[setIndex, sp500].map((idx) => (
                        <div
                            key={idx.symbol}
                            className="rounded-2xl border border-[var(--color-hairline)] bg-[var(--color-surface-subtle)] p-4 flex items-center justify-between gap-3"
                        >
                            <div>
                                <p className="type-label-md text-[var(--color-muted)]">{idx.marketLabel}</p>
                                <p className="type-title-md text-[var(--color-ink)]">{idx.label}</p>
                                <p className="type-mono-sm text-[var(--color-muted)] mt-1">
                                    โซน {CDC_ZONES[idx.cdcZone].nameEn} · {idx.regimeState} · RSI {formatNumber(idx.rsi14, 1)}
                                </p>
                            </div>
                            <div className="text-right">
                                <p className="type-headline-md type-mono-md text-[var(--color-ink)]">
                                    {formatIndexPoints(idx.lastRawClose)}
                                </p>
                                <p
                                    className="type-mono-sm"
                                    style={{
                                        color: idx.pctChange >= 0 ? 'var(--color-positive)' : 'var(--color-negative)',
                                    }}
                                >
                                    {formatSignedPct(idx.pctChange)}
                                </p>
                            </div>
                        </div>
                    ))}
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {[
                        { label: 'Buy Signal', value: initialDashboard.kpis.buySignalCount },
                        { label: 'Watching Bull Div', value: initialDashboard.kpis.watchingBullDivCount },
                        { label: 'Bear Caution', value: initialDashboard.kpis.bearCautionCount },
                        { label: 'Exit Signal', value: initialDashboard.kpis.exitSignalCount },
                    ].map((k) => (
                        <div
                            key={k.label}
                            className="rounded-2xl border border-[var(--color-hairline)] bg-[var(--color-surface)] p-3 text-center"
                        >
                            <p className="type-label-md text-[var(--color-muted)]">{k.label}</p>
                            <p className="type-headline-lg type-mono-md text-[var(--color-ink)] mt-1">
                                {k.value}
                            </p>
                        </div>
                    ))}
                </div>
            </section>

            {/* Section 2: Actionable Watchlist & RS Table */}
            <section className="briefing-card card-primary space-y-3">
                <div className="flex items-center justify-between gap-2">
                    <h2 className="type-headline-md text-[var(--color-ink)]">
                        2. รายการสัญญาณเด่น &amp; ค่า Mansfield RS ({initialDashboard.actionableFeed.length} รายการ)
                    </h2>
                    {topRs.length > 0 && (
                        <span className="type-mono-sm text-[var(--color-muted)]">
                            RS สูงสุด: {topRs[0].symbol} ({(topRs[0].mansfieldRs ?? 0) >= 0 ? '+' : ''}
                            {topRs[0].mansfieldRs?.toFixed(1)})
                        </span>
                    )}
                </div>

                <div className="overflow-x-auto">
                    <table className="briefing-table w-full border-collapse">
                        <thead>
                            <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                                <th className="py-2 px-3 text-left font-medium">สินทรัพย์</th>
                                <th className="py-2 px-3 text-left font-medium">ตลาด / กลุ่ม</th>
                                <th className="py-2 px-3 text-right font-medium">ราคาปิด</th>
                                <th className="py-2 px-3 text-right font-medium">% วันนี้</th>
                                <th className="py-2 px-3 text-left font-medium">โซน CDC</th>
                                <th className="py-2 px-3 text-left font-medium">Stage / Gate</th>
                                <th className="py-2 px-3 text-right font-medium">RS (52W)</th>
                                <th className="py-2 px-3 text-left font-medium">สัญญาณ</th>
                                <th className="py-2 px-3 text-right font-medium">Stop Loss</th>
                            </tr>
                        </thead>
                        <tbody>
                            {initialDashboard.actionableFeed.map((s) => (
                                <tr key={s.symbol} className="border-b border-[var(--color-hairline)]">
                                    <td className="py-2 px-3 type-mono-sm font-medium text-[var(--color-ink)]">
                                        {s.symbol}
                                    </td>
                                    <td className="py-2 px-3 type-body-sm text-[var(--color-muted)]">
                                        {s.market} · {s.sector}
                                    </td>
                                    <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-ink)]">
                                        {formatAssetPrice(s.lastRawClose, s.currency, s.market)}
                                    </td>
                                    <td
                                        className="py-2 px-3 text-right type-mono-sm"
                                        style={{
                                            color: s.pctChange >= 0 ? 'var(--color-positive)' : 'var(--color-negative)',
                                        }}
                                    >
                                        {formatSignedPct(s.pctChange)}
                                    </td>
                                    <td className="py-2 px-3 type-mono-sm text-[var(--color-ink)]">
                                        {CDC_ZONES[s.cdcZone].nameEn}
                                    </td>
                                    <td className="py-2 px-3 type-mono-sm text-[var(--color-muted)]">
                                        {s.weeklySubstage ? `S${s.weeklySubstage}` : '—'} · {s.gateStatus ?? '—'}
                                    </td>
                                    <td
                                        className="py-2 px-3 text-right type-mono-sm"
                                        style={{
                                            color:
                                                s.mansfieldRs == null
                                                    ? 'var(--color-muted)'
                                                    : s.mansfieldRs >= 0
                                                        ? 'var(--color-positive)'
                                                        : 'var(--color-negative)',
                                        }}
                                    >
                                        {s.mansfieldRs != null
                                            ? `${s.mansfieldRs >= 0 ? '+' : ''}${s.mansfieldRs.toFixed(1)}`
                                            : '—'}
                                    </td>
                                    <td className="py-2 px-3 type-mono-sm text-[var(--color-ink)]">
                                        {s.activeSignal}
                                    </td>
                                    <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-danger)]">
                                        {formatAssetPrice(s.suggestedStopLoss, s.currency, s.market)}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>

            {/* Section 3: Auto Paper-Trading Portfolio Summary */}
            <section className="briefing-card card-primary space-y-3">
                <div className="flex items-center justify-between gap-2">
                    <h2 className="type-headline-md text-[var(--color-ink)]">
                        3. สรุปพอร์ตจำลองอัตโนมัติ (Auto Paper-Trading)
                    </h2>
                    {demo && (
                        <span className="type-mono-sm text-[var(--color-muted)]">
                            FX: 1 USD = {demo.usdThbRate.toFixed(2)} THB
                        </span>
                    )}
                </div>

                {loadingExtra ? (
                    <p className="type-body-sm text-[var(--color-muted)]">กำลังโหลดข้อมูลพอร์ตจำลอง...</p>
                ) : !demo || demo.accounts.length === 0 ? (
                    <p className="type-body-sm text-[var(--color-muted)]">ยังไม่มีข้อมูลกระเป๋าพอร์ตจำลอง</p>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="briefing-table w-full border-collapse">
                            <thead>
                                <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                                    <th className="py-2 px-3 text-left font-medium">กระเป๋า</th>
                                    <th className="py-2 px-3 text-right font-medium">ทุนเริ่มต้น</th>
                                    <th className="py-2 px-3 text-right font-medium">มูลค่ารวม (Equity)</th>
                                    <th className="py-2 px-3 text-right font-medium">ผลตอบแทน</th>
                                    <th className="py-2 px-3 text-right font-medium">เปิด / ปิด</th>
                                    <th className="py-2 px-3 text-right font-medium">Win% / Avg R</th>
                                    <th className="py-2 px-3 text-right font-medium">Max DD</th>
                                </tr>
                            </thead>
                            <tbody>
                                {demo.accounts.map((a) => (
                                    <tr key={a.accountId} className="border-b border-[var(--color-hairline)]">
                                        <td className="py-2 px-3 type-mono-sm font-medium text-[var(--color-ink)]">
                                            {a.accountId} ({a.currency})
                                        </td>
                                        <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-muted)]">
                                            {fmtMoney(a.initialCapital, a.currency)}
                                        </td>
                                        <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-ink)]">
                                            {fmtMoney(a.totalEquity, a.currency)}
                                        </td>
                                        <td
                                            className="py-2 px-3 text-right type-mono-sm"
                                            style={{
                                                color:
                                                    a.totalReturnPct >= 0 ? 'var(--color-positive)' : 'var(--color-negative)',
                                            }}
                                        >
                                            {formatSignedPct(a.totalReturnPct)}
                                        </td>
                                        <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-ink)]">
                                            {a.openPositions} / {a.closedTradesCount}
                                        </td>
                                        <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-ink)]">
                                            {a.winRate.toFixed(1)}% · {a.avgR >= 0 ? '+' : ''}
                                            {a.avgR.toFixed(2)}R
                                        </td>
                                        <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-danger)]">
                                            -{a.maxDrawdownPct.toFixed(2)}%
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            {/* Section 4: Weekly Backtest A/B/C/D Summary */}
            <section className="briefing-card card-primary space-y-3">
                <div className="flex items-center justify-between gap-2">
                    <h2 className="type-headline-md text-[var(--color-ink)]">
                        4. ผลเปรียบเทียบกลยุทธ์ Backtest A/B/C/D ล่าสุด
                    </h2>
                    {backtest?.latestRun && (
                        <span className="type-mono-sm text-[var(--color-muted)]">
                            Run #{backtest.latestRun.id} · Warmup {backtest.latestRun.warmupBars}d
                        </span>
                    )}
                </div>

                {loadingExtra ? (
                    <p className="type-body-sm text-[var(--color-muted)]">กำลังโหลดผล Backtest...</p>
                ) : !backtest || backtest.results.length === 0 ? (
                    <p className="type-body-sm text-[var(--color-muted)]">ยังไม่มีผล Backtest ในฐานข้อมูล</p>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="briefing-table w-full border-collapse">
                            <thead>
                                <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                                    <th className="py-2 px-3 text-left font-medium">ตลาด</th>
                                    <th className="py-2 px-3 text-left font-medium">กลยุทธ์</th>
                                    <th className="py-2 px-3 text-right font-medium">Trades</th>
                                    <th className="py-2 px-3 text-right font-medium">Win%</th>
                                    <th className="py-2 px-3 text-right font-medium">PF</th>
                                    <th className="py-2 px-3 text-right font-medium">Exp(R)</th>
                                    <th className="py-2 px-3 text-right font-medium">Net Return</th>
                                    <th className="py-2 px-3 text-right font-medium">Max DD</th>
                                </tr>
                            </thead>
                            <tbody>
                                {backtest.results.map((r) => (
                                    <tr key={r.id} className="border-b border-[var(--color-hairline)]">
                                        <td className="py-2 px-3 type-mono-sm text-[var(--color-ink)]">{r.market}</td>
                                        <td className="py-2 px-3 type-body-sm text-[var(--color-ink)]">
                                            {r.variant}: {r.label}
                                        </td>
                                        <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-ink)]">
                                            {r.trades}
                                        </td>
                                        <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-ink)]">
                                            {r.winRatePct.toFixed(1)}%
                                        </td>
                                        <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-ink)]">
                                            {r.profitFactor === null ? '∞' : r.profitFactor.toFixed(2)}
                                        </td>
                                        <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-ink)]">
                                            {r.expectancyR >= 0 ? '+' : ''}
                                            {r.expectancyR.toFixed(3)}R
                                        </td>
                                        <td
                                            className="py-2 px-3 text-right type-mono-sm"
                                            style={{
                                                color:
                                                    r.netReturnPct >= 0 ? 'var(--color-positive)' : 'var(--color-negative)',
                                            }}
                                        >
                                            {formatSignedPct(r.netReturnPct)}
                                        </td>
                                        <td className="py-2 px-3 text-right type-mono-sm text-[var(--color-danger)]">
                                            -{r.maxDrawdownPct.toFixed(2)}%
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </div>
    );
}
