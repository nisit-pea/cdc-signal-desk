'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  BarChart3,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  History,
  RefreshCw,
  ShieldCheck,
  Trophy,
} from 'lucide-react';
import {
  MarketTag,
  StateSignalPill,
  ToggleSwitch,
  ZoneBadge,
} from '@/components/Badges';
import { downloadCsv, downloadXlsx, todayStamp, type ExportCell } from '@/lib/export-utils';
import { formatNumber, formatPrice } from '@/lib/format';
import type { BuyTriggerMode, GateMode, MarketCode, SignalLogRow, UserSettings } from '@/lib/types';

type HistoryTab = 'logs' | 'backtest';

interface BacktestRunMeta {
  id: string;
  ranAt: string;
  source: string;
  marketFilter: string;
  warmupBars: number;
  applyBlackout: boolean;
  setCommissionPct: number | null;
  usCommissionPct: number | null;
  cryptoCommissionPct: number | null;
  slippageBpsSet: number | null;
  slippageBpsUs: number | null;
  slippageBpsCrypto: number | null;
  goldCommissionPct?: number | null;
  slippageBpsGold?: number | null;
}

interface BacktestVariantRow {
  id: string;
  market: MarketCode;
  currency: 'THB' | 'USD';
  variant: 'A' | 'B' | 'C' | 'D';
  label: string;
  symbolsCount: number;
  trades: number;
  openPositions: number;
  winRatePct: number;
  profitFactor: number | null;
  expectancyR: number;
  netReturnPct: number;
  maxDrawdownPct: number;
  blockedStage: number;
  blockedChop: number;
  blockedHistory: number;
  blockedBlackout: number;
  shortStudyCount: number;
}

interface BacktestApiResponse {
  source: string;
  latestRun: BacktestRunMeta | null;
  results: BacktestVariantRow[];
}

const LOG_SIGNAL_FILTERS = [
  { value: 'ALL', label: 'ทุกสัญญาณ' },
  { value: 'BUY_SIGNAL', label: 'Buy Signal' },
  { value: 'FIRST_GREEN_BUY', label: 'First Green' },
  { value: 'RE_ENTRY', label: 'Re-Entry' },
  { value: 'BEAR_CAUTION', label: 'Bear Caution' },
  { value: 'EXIT_SIGNAL', label: 'Exit Signal' },
];

const VARIANT_DESC: Record<GateMode, string> = {
  A: 'CDC ActionZone V3 + Wilder RSI Divergence (ฐานอ้างอิง)',
  B: 'เพิ่มตัวกรอง Weekly Stage (EMA 30W) + ตัวคูณขนาดไม้',
  C: 'เพิ่มตัวกรอง Regime Gate (CHOP 14 / ER 20)',
  D: 'ใช้ทั้ง Weekly Stage + Regime Gate ร่วมกัน',
};

const GATE_MODE_SHORT: Record<GateMode, string> = {
  A: 'CDC Baseline',
  B: '+Weekly Stage',
  C: '+Regime Gate',
  D: '+Stage +Regime',
};

function fmtRanAt(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('th-TH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function fmtSignedPct(val: number): string {
  return `${val > 0 ? '+' : ''}${val.toFixed(2)}%`;
}

function fmtSignedR(val: number): string {
  return `${val > 0 ? '+' : ''}${val.toFixed(3)}R`;
}

export function HistoryClient({
  initialLogs,
  initialSettings,
  dataSource,
}: {
  initialLogs: SignalLogRow[];
  initialSettings: UserSettings;
  dataSource: 'postgres' | 'fallback';
}) {
  const [activeTab, setActiveTab] = useState<HistoryTab>('logs');
  const [marketFilter, setMarketFilter] = useState<'ALL' | MarketCode>('ALL');
  const [signalFilter, setSignalFilter] = useState<string>('ALL');

  // Strategy Rules Form State (user_settings)
  const [buyTriggerMode, setBuyTriggerMode] = useState<BuyTriggerMode>(
    initialSettings.buyTriggerMode,
  );
  const [pivotLbL, setPivotLbL] = useState<number>(initialSettings.pivotLbL);
  const [pivotLbR, setPivotLbR] = useState<number>(initialSettings.pivotLbR);
  const [bullMemoryBars, setBullMemoryBars] = useState<number>(
    initialSettings.bullMemoryBars,
  );
  const [useRsiZoneFilter, setUseRsiZoneFilter] = useState<boolean>(
    initialSettings.useRsiZoneFilter,
  );
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);

  // Per-Market Entry Gate Policy State (user_settings)
  const [setGateMode, setSetGateMode] = useState<GateMode>(initialSettings.setGateMode ?? 'B');
  const [usGateMode, setUsGateMode] = useState<GateMode>(initialSettings.usGateMode ?? 'C');
  const [cryptoGateMode, setCryptoGateMode] = useState<GateMode>(initialSettings.cryptoGateMode ?? 'A');
  const [goldGateMode, setGoldGateMode] = useState<GateMode>(initialSettings.goldGateMode ?? 'B');
  const [savingGate, setSavingGate] = useState(false);
  const [savedGateOk, setSavedGateOk] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);

  const activeGateModeFor = (mkt: MarketCode): GateMode => {
    switch (mkt) {
      case 'SET':
        return setGateMode;
      case 'US':
        return usGateMode;
      case 'CRYPTO':
        return cryptoGateMode;
      case 'GOLD':
        return goldGateMode;
    }
  };

  // Backtest Tab State
  const [btData, setBtData] = useState<BacktestApiResponse | null>(null);
  const [btLoading, setBtLoading] = useState(false);
  const [btLoadedOnce, setBtLoadedOnce] = useState(false);
  const [btError, setBtError] = useState<string | null>(null);
  const [btMarketFilter, setBtMarketFilter] = useState<'ALL' | MarketCode>('ALL');

  const loadBacktest = useCallback(async () => {
    setBtLoading(true);
    setBtError(null);
    try {
      const res = await fetch('/api/backtest', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) {
        setBtError(json.error || 'ไม่สามารถโหลดผล Backtest ได้');
      } else {
        setBtData(json as BacktestApiResponse);
      }
    } catch {
      setBtError('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
    } finally {
      setBtLoading(false);
      setBtLoadedOnce(true);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'backtest' && !btLoadedOnce && !btLoading) {
      void loadBacktest();
    }
  }, [activeTab, btLoadedOnce, btLoading, loadBacktest]);

  const filteredLogs = useMemo(() => {
    return initialLogs.filter((l) => {
      if (marketFilter !== 'ALL' && l.market !== marketFilter) return false;
      if (signalFilter !== 'ALL' && l.signalType !== signalFilter) return false;
      return true;
    });
  }, [initialLogs, marketFilter, signalFilter]);

  const groupedBacktest = useMemo(() => {
    if (!btData) return [];
    const order: MarketCode[] = ['SET', 'US', 'CRYPTO', 'GOLD'];
    return order
      .filter((mkt) => btMarketFilter === 'ALL' || btMarketFilter === mkt)
      .map((mkt) => {
        const rows = btData.results.filter((r) => r.market === mkt);
        if (rows.length === 0) return null;
        const bestByReturn = [...rows].sort(
          (a, b) => b.netReturnPct - a.netReturnPct,
        )[0];
        const baseline = rows.find((r) => r.variant === 'A') ?? rows[0];
        return {
          market: mkt,
          currency: rows[0].currency,
          symbolsCount: rows[0].symbolsCount,
          shortStudyCount: rows[0].shortStudyCount,
          rows,
          bestVariant: bestByReturn?.variant ?? null,
          baseline,
        };
      })
      .filter((g): g is NonNullable<typeof g> => g !== null);
  }, [btData, btMarketFilter]);

  const buildLogsExport = (): { headers: string[]; rows: ExportCell[][] } => ({
    headers: [
      'Trade Date', 'Symbol', 'Market', 'Currency', 'CDC Zone', 'Signal Type',
      'Trigger Price', 'Suggested Stop', 'RSI(14)', 'ATR(14)', 'Stage', 'Regime',
      'Executable', 'Block Reason', 'Notes',
    ],
    rows: filteredLogs.map((l) => [
      l.tradeDate, l.symbol, l.market, l.currency, l.cdcZone, l.signalType,
      l.triggerPrice, l.suggestedStopLoss ?? '', l.rsi14, l.atr14,
      l.weeklySubstage ? `S${l.weeklySubstage}` : '', l.regimeLabel ?? '',
      l.isExecutable ?? false, l.blockReason ?? '', l.notes,
    ]),
  });

  const handleExportLogsCsv = () => {
    const { headers, rows } = buildLogsExport();
    downloadCsv(`cdc-signals-log-${todayStamp()}.csv`, headers, rows);
  };

  const handleExportLogsXlsx = () => {
    const { headers, rows } = buildLogsExport();
    downloadXlsx(`cdc-signals-log-${todayStamp()}.xlsx`, [
      { name: 'Signal Audit Log', headers, rows },
    ]);
  };

  const buildBacktestRows = (): { headers: string[]; rows: ExportCell[][] } => {
    const flat = groupedBacktest.flatMap((g) => g.rows);
    return {
      headers: [
        'Market', 'Currency', 'Variant', 'Label', 'Symbols', 'Trades', 'Open Positions',
        'Win Rate %', 'Profit Factor', 'Expectancy (R)', 'Net Return %', 'Max Drawdown %',
        'Blocked Stage', 'Blocked Chop', 'Blocked History', 'Blocked Blackout', 'Short Study Bars',
      ],
      rows: flat.map((r) => [
        r.market, r.currency, r.variant, r.label, r.symbolsCount, r.trades, r.openPositions,
        r.winRatePct, r.profitFactor ?? 'INF', r.expectancyR, r.netReturnPct, r.maxDrawdownPct,
        r.blockedStage, r.blockedChop, r.blockedHistory, r.blockedBlackout, r.shortStudyCount,
      ]),
    };
  };

  const handleExportBacktestCsv = () => {
    const { headers, rows } = buildBacktestRows();
    downloadCsv(`cdc-backtest-abcd-${todayStamp()}.csv`, headers, rows);
  };

  const handleExportBacktestXlsx = () => {
    const { headers, rows } = buildBacktestRows();
    const metaRows: ExportCell[][] = btData?.latestRun
      ? [
        ['Run ID', btData.latestRun.id],
        ['Ran At', btData.latestRun.ranAt],
        ['Source', btData.latestRun.source],
        ['Market Filter', btData.latestRun.marketFilter],
        ['Warmup Bars', btData.latestRun.warmupBars],
        ['Apply Blackout', btData.latestRun.applyBlackout],
        ['SET Comm % (1-way)', btData.latestRun.setCommissionPct ?? ''],
        ['US Comm % (1-way)', btData.latestRun.usCommissionPct ?? ''],
        ['CRYPTO Comm % (1-way)', btData.latestRun.cryptoCommissionPct ?? ''],
        ['GOLD Comm % (1-way)', btData.latestRun.goldCommissionPct ?? ''],
      ]
      : [];
    downloadXlsx(`cdc-backtest-abcd-${todayStamp()}.xlsx`, [
      { name: 'Backtest A-D', headers, rows },
      ...(metaRows.length > 0 ? [{ name: 'Run Metadata', headers: ['Parameter', 'Value'], rows: metaRows }] : []),
    ]);
  };

  const handleSaveStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedOk(false);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          buyTriggerMode,
          pivotLbL,
          pivotLbR,
          bullMemoryBars,
          useRsiZoneFilter,
        }),
      });
      if (res.ok) {
        setSavedOk(true);
        router.refresh();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSaveGatePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingGate(true);
    setSavedGateOk(false);
    setGateError(null);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setGateMode,
          usGateMode,
          cryptoGateMode,
          goldGateMode,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setGateError(json.error || 'ไม่สามารถบันทึกโหมด Gate รายตลาดได้');
      } else {
        setSavedGateOk(true);
        router.refresh();
      }
    } catch {
      setGateError('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
    } finally {
      setSavingGate(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Top-Level View Tabs */}
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="type-headline-lg text-[var(--color-ink)]">
              History, Strategy Rules &amp; Backtest
            </h1>
            <span className="rounded-full bg-[var(--color-surface-subtle)] px-3 py-0.5 type-label-md text-[var(--color-muted)]">
              {dataSource === 'postgres' ? 'PostgreSQL' : 'Fallback Preview'}
            </span>
          </div>
          <p className="type-body-sm text-[var(--color-muted)] mt-1">
            ตรวจสอบบันทึกสัญญาณย้อนหลัง ปรับพารามิเตอร์กลยุทธ์ และเปรียบเทียบผล Backtest A/B/C/D รายตลาด
          </p>
        </div>

        <div className="inline-flex flex-wrap items-center rounded-full bg-[var(--color-surface-subtle)] p-1 self-start md:self-auto">
          <button
            type="button"
            onClick={() => setActiveTab('logs')}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 type-label-md cursor-pointer ui-transition ${activeTab === 'logs'
              ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
              : 'text-[var(--color-ink)] hover:text-[var(--color-primary)]'
              }`}
          >
            <History className="h-4 w-4" strokeWidth={1.5} />
            <span>ประวัติสัญญาณ &amp; กฎ</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('backtest')}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 type-label-md cursor-pointer ui-transition ${activeTab === 'backtest'
              ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
              : 'text-[var(--color-ink)] hover:text-[var(--color-primary)]'
              }`}
          >
            <BarChart3 className="h-4 w-4" strokeWidth={1.5} />
            <span>Backtest A/B/C/D</span>
          </button>
        </div>
      </div>

      {activeTab === 'logs' ? (
        /* 2-Column Split (8 / 4) */
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left 8 cols: Signal Audit Log */}
          <section className="card-primary lg:col-span-8 space-y-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="type-headline-md text-[var(--color-ink)]">
                  Signal Audit Log (Paper Tracking)
                </h2>
                <p className="type-body-sm text-[var(--color-muted)]">
                  บันทึกทุก State Transition แบบ Non-Repainting ({filteredLogs.length} รายการ)
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                <button
                  type="button"
                  onClick={handleExportLogsCsv}
                  disabled={filteredLogs.length === 0}
                  className="inline-flex h-8 items-center gap-1 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-3 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50 cursor-pointer ui-transition"
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportLogsXlsx}
                  disabled={filteredLogs.length === 0}
                  className="inline-flex h-8 items-center gap-1 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-3 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50 cursor-pointer ui-transition"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>Excel</span>
                </button>
                <div className="inline-flex flex-wrap rounded-full bg-[var(--color-surface-subtle)] p-1">
                  {(['ALL', 'SET', 'US', 'CRYPTO', 'GOLD'] as const).map((mkt) => (
                    <button
                      key={mkt}
                      type="button"
                      onClick={() => setMarketFilter(mkt)}
                      className={`rounded-full px-3.5 py-1 type-label-md cursor-pointer ui-transition ${marketFilter === mkt
                        ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                        : 'text-[var(--color-ink)]'
                        }`}
                    >
                      {mkt === 'ALL' ? 'ทั้งหมด' : mkt}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {LOG_SIGNAL_FILTERS.map((f) => {
                const active = signalFilter === f.value;
                return (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => setSignalFilter(active ? 'ALL' : f.value)}
                    className={`rounded-full px-3.5 py-1.5 type-label-md cursor-pointer ui-transition ${active
                      ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                      : 'bg-[var(--color-surface-subtle)] text-[var(--color-ink)] hover:bg-[var(--color-surface-hover)]'
                      }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>

            <div className="overflow-x-auto -mx-6 px-6">
              <table className="w-full min-w-[760px] border-collapse">
                <thead>
                  <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                    <th className="rounded-l-2xl py-3 px-4 text-left font-medium">วันที่</th>
                    <th className="py-3 px-4 text-left font-medium">สินทรัพย์</th>
                    <th className="py-3 px-4 text-left font-medium">โซน CDC</th>
                    <th className="py-3 px-4 text-left font-medium">สัญญาณ</th>
                    <th className="py-3 px-4 text-right font-medium">ราคา Trigger</th>
                    <th className="py-3 px-4 text-right font-medium">Suggested Stop</th>
                    <th className="py-3 px-4 text-right font-medium">RSI(14)</th>
                    <th className="rounded-r-2xl py-3 px-4 text-left font-medium">หมายเหตุ</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredLogs.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="py-10 text-center type-body-md text-[var(--color-muted)]"
                      >
                        ไม่พบประวัติสัญญาณที่ตรงกับตัวกรอง
                      </td>
                    </tr>
                  ) : (
                    filteredLogs.map((log) => (
                      <tr
                        key={log.id}
                        className="border-b border-[var(--color-hairline)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] ui-transition"
                      >
                        <td className="py-3.5 px-4 type-mono-sm text-[var(--color-muted)] whitespace-nowrap">
                          {log.tradeDate}
                        </td>
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-2">
                            <Link
                              href={`/stock/${encodeURIComponent(log.symbol)}`}
                              className="type-title-md text-[var(--color-ink)] hover:text-[var(--color-primary)] ui-transition"
                            >
                              {log.symbol}
                            </Link>
                            <MarketTag market={log.market} />
                          </div>
                        </td>
                        <td className="py-3.5 px-4">
                          <ZoneBadge zone={log.cdcZone} compact />
                        </td>
                        <td className="py-3.5 px-4">
                          <StateSignalPill signal={log.signalType} />
                        </td>
                        <td className="py-3.5 px-4 text-right type-mono-md text-[var(--color-ink)]">
                          {formatPrice(log.triggerPrice, log.currency)}
                        </td>
                        <td className="py-3.5 px-4 text-right type-mono-md text-[var(--color-danger)]">
                          {log.suggestedStopLoss !== null
                            ? formatPrice(log.suggestedStopLoss, log.currency)
                            : '—'}
                        </td>
                        <td className="py-3.5 px-4 text-right type-mono-sm text-[var(--color-ink)]">
                          {formatNumber(log.rsi14, 1)}
                        </td>
                        <td className="py-3.5 px-4 type-body-sm text-[var(--color-muted)] max-w-[220px] truncate">
                          {log.notes}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Right 4 cols: Strategy Rules + Per-Market Gate Policy (user_settings) */}
          <div className="lg:col-span-4 space-y-6 self-start">
            <section className="card-primary space-y-5">
              <div className="flex items-start justify-between gap-2 pb-4 border-b border-[var(--color-hairline)]">
                <div>
                  <h2 className="type-headline-md text-[var(--color-ink)]">
                    พารามิเตอร์กลยุทธ์
                  </h2>
                  <p className="type-body-sm text-[var(--color-muted)]">
                    อัปเดตตาราง <code className="type-mono-sm">user_settings</code>
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-primary-tint)] px-3 py-1 type-label-md text-[var(--color-on-primary-tint)]">
                  <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.5} />
                  Zero-Drift
                </span>
              </div>

              <form onSubmit={handleSaveStrategy} className="space-y-4">
                {/* Buy Trigger Mode */}
                <div>
                  <label className="block type-label-md text-[var(--color-muted)] mb-2">
                    โหมดยืนยันสัญญาณซื้อ (Buy Trigger Mode)
                  </label>
                  <div className="grid grid-cols-1 gap-2">
                    {(
                      [
                        {
                          value: 'CONSERVATIVE',
                          title: 'Conservative — First Green',
                          desc: 'รอแท่งเขียวแรกยืนยันแนวโน้มขาขึ้นก่อนเข้าซื้อ',
                        },
                        {
                          value: 'AGGRESSIVE',
                          title: 'Aggressive — Blue Pre-Buy',
                          desc: 'อนุญาตให้ Trigger เร็วในโซนน้ำเงินเมื่อมี Bull Div Memory',
                        },
                      ] as const
                    ).map((opt) => {
                      const active = buyTriggerMode === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            setBuyTriggerMode(opt.value);
                            setSavedOk(false);
                          }}
                          className={`rounded-[20px] border p-3.5 text-left cursor-pointer ui-transition ${active
                            ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)]'
                            : 'border-[var(--color-hairline)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-subtle)]'
                            }`}
                        >
                          <div className="type-label-lg text-[var(--color-ink)]">{opt.title}</div>
                          <p className="type-body-sm text-[var(--color-muted)] mt-0.5">{opt.desc}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* lbL / lbR */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                      Pivot Left (lbL)
                    </label>
                    <input
                      type="number"
                      min={2}
                      max={12}
                      value={pivotLbL}
                      onChange={(e) => {
                        setPivotLbL(Number(e.target.value) || 5);
                        setSavedOk(false);
                      }}
                      className="cobalt-input h-11 w-full px-4 type-mono-md"
                    />
                  </div>
                  <div>
                    <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                      Pivot Right (lbR)
                    </label>
                    <input
                      type="number"
                      min={2}
                      max={10}
                      value={pivotLbR}
                      onChange={(e) => {
                        setPivotLbR(Number(e.target.value) || 5);
                        setSavedOk(false);
                      }}
                      className="cobalt-input h-11 w-full px-4 type-mono-md"
                    />
                  </div>
                </div>

                {/* bull_memory_bars */}
                <div>
                  <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                    อายุหน่วยความจำ Bull Div Memory (แท่งวัน)
                  </label>
                  <input
                    type="number"
                    min={3}
                    max={60}
                    value={bullMemoryBars}
                    onChange={(e) => {
                      setBullMemoryBars(Number(e.target.value) || 15);
                      setSavedOk(false);
                    }}
                    className="cobalt-input h-11 w-full px-4 type-mono-md"
                  />
                  <p className="type-body-sm text-[var(--color-muted)] mt-1">
                    ล้างหน่วยความจำทันทีเมื่อหมดอายุหรือราคาหลุด{' '}
                    <code className="type-mono-sm">pivot_low_price</code>
                  </p>
                </div>

                {/* RSI Zone Filter */}
                <div className="rounded-[20px] bg-[var(--color-surface-subtle)] p-4 flex items-center justify-between gap-3">
                  <div>
                    <p className="type-label-lg text-[var(--color-ink)]">
                      RSI Zone Filter (&lt;50 / &gt;50)
                    </p>
                    <p className="type-body-sm text-[var(--color-muted)]">
                      รับ Bull Div เฉพาะ RSI &lt; 50 และ Bear Div เฉพาะ RSI &gt; 50
                    </p>
                  </div>
                  <ToggleSwitch
                    checked={useRsiZoneFilter}
                    onChange={(v) => {
                      setUseRsiZoneFilter(v);
                      setSavedOk(false);
                    }}
                    ariaLabel="เปิดใช้งาน RSI Zone Filter"
                  />
                </div>

                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[var(--color-primary)] px-5 type-label-lg text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 cursor-pointer ui-transition"
                >
                  {savedOk ? (
                    <>
                      <CheckCircle2 className="h-4 w-4" strokeWidth={1.5} />
                      <span>บันทึกพารามิเตอร์เรียบร้อย</span>
                    </>
                  ) : saving ? (
                    <span>กำลังบันทึก...</span>
                  ) : (
                    <span>บันทึกกฎกลยุทธ์</span>
                  )}
                </button>
              </form>
            </section>

            {/* Per-Market Entry Gate Policy (A / B / C / D) */}
            <section className="card-primary space-y-5">
              <div className="flex items-start justify-between gap-2 pb-4 border-b border-[var(--color-hairline)]">
                <div>
                  <h2 className="type-headline-md text-[var(--color-ink)]">
                    โหมดด่านกรองรายตลาด (Gate Policy)
                  </h2>
                  <p className="type-body-sm text-[var(--color-muted)]">
                    คุมด่านอนุมัติเข้าซื้อและขนาดไม้แยกแต่ละตลาด มีผลในรอบซิงก์ถัดไป
                  </p>
                </div>
                <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--color-primary-tint)] px-3 py-1 type-mono-sm text-[var(--color-on-primary-tint)] whitespace-nowrap">
                  A / B / C / D
                </span>
              </div>

              <form onSubmit={handleSaveGatePolicy} className="space-y-3.5">
                {(
                  [
                    {
                      market: 'SET' as const,
                      value: setGateMode,
                      setter: setSetGateMode,
                    },
                    {
                      market: 'US' as const,
                      value: usGateMode,
                      setter: setUsGateMode,
                    },
                    {
                      market: 'CRYPTO' as const,
                      value: cryptoGateMode,
                      setter: setCryptoGateMode,
                    },
                    {
                      market: 'GOLD' as const,
                      value: goldGateMode,
                      setter: setGoldGateMode,
                    },
                  ]
                ).map((row) => (
                  <div
                    key={row.market}
                    className="rounded-[20px] border border-[var(--color-hairline)] bg-[var(--color-surface-subtle)] p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <MarketTag market={row.market} />
                        <span className="type-mono-sm text-[var(--color-ink)] font-medium">
                          Mode {row.value}
                        </span>
                      </div>
                      <p className="type-body-sm text-[var(--color-muted)] mt-0.5 truncate">
                        {GATE_MODE_SHORT[row.value]}
                      </p>
                    </div>

                    <div className="inline-flex shrink-0 items-center rounded-full bg-[var(--color-surface)] p-1 border border-[var(--color-hairline)]">
                      {(['A', 'B', 'C', 'D'] as const).map((modeOpt) => {
                        const active = row.value === modeOpt;
                        return (
                          <button
                            key={modeOpt}
                            type="button"
                            onClick={() => {
                              row.setter(modeOpt);
                              setSavedGateOk(false);
                              setGateError(null);
                            }}
                            title={`${modeOpt}: ${VARIANT_DESC[modeOpt]}`}
                            className={`h-8 w-8 rounded-full type-mono-sm cursor-pointer ui-transition ${active
                              ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                              : 'text-[var(--color-ink)] hover:text-[var(--color-primary)]'
                              }`}
                          >
                            {modeOpt}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}

                <p className="type-body-sm text-[var(--color-muted)]">
                  A: Baseline · B: +Weekly Stage · C: +Regime Gate · D: +Stage+Regime
                  <br />
                  (Blackout XD/Split ยังคงทำงานตามปกติในตลาด SET และ US ทุกโหมด)
                </p>

                {gateError && (
                  <div className="rounded-[16px] bg-[var(--zone-red-tint)] px-4 py-2.5 type-body-sm text-[var(--zone-red-on-tint)]">
                    {gateError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={savingGate}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[var(--color-primary)] px-5 type-label-lg text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 cursor-pointer ui-transition"
                >
                  {savedGateOk ? (
                    <>
                      <CheckCircle2 className="h-4 w-4" strokeWidth={1.5} />
                      <span>บันทึกโหมด Gate เรียบร้อย</span>
                    </>
                  ) : savingGate ? (
                    <span>กำลังบันทึก...</span>
                  ) : (
                    <span>บันทึกโหมด Gate รายตลาด</span>
                  )}
                </button>
              </form>
            </section>
          </div>
        </div>
      ) : (
        /* Backtest A/B/C/D Comparison Tab */
        <div className="space-y-6">
          {/* Controls & Run Metadata Card */}
          <div className="card-primary space-y-4">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div>
                <h2 className="type-headline-md text-[var(--color-ink)]">
                  Phase 1 Strategy Comparison (A / B / C / D)
                </h2>
                <p className="type-body-sm text-[var(--color-muted)]">
                  Long-Only · จับคู่ราคาเปิดวันถัดไป (T+1 Open) · Adjusted Total-Return Basis · อัปเดตอัตโนมัติทุกวันอาทิตย์
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex flex-wrap rounded-full bg-[var(--color-surface-subtle)] p-1">
                  {(['ALL', 'SET', 'US', 'CRYPTO', 'GOLD'] as const).map((mkt) => (
                    <button
                      key={mkt}
                      type="button"
                      onClick={() => setBtMarketFilter(mkt)}
                      className={`rounded-full px-3.5 py-1 type-label-md cursor-pointer ui-transition ${btMarketFilter === mkt
                        ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                        : 'text-[var(--color-ink)]'
                        }`}
                    >
                      {mkt === 'ALL' ? 'ทุกตลาด' : mkt}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={handleExportBacktestCsv}
                  disabled={groupedBacktest.length === 0}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-3.5 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50 cursor-pointer ui-transition"
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportBacktestXlsx}
                  disabled={groupedBacktest.length === 0}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-3.5 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50 cursor-pointer ui-transition"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>Excel</span>
                </button>
                <button
                  type="button"
                  onClick={() => void loadBacktest()}
                  disabled={btLoading}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-3.5 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50 cursor-pointer ui-transition"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${btLoading ? 'animate-spin' : ''}`} strokeWidth={1.5} />
                  <span>รีเฟรช</span>
                </button>
              </div>
            </div>

            {btData?.latestRun && (
              <div className="grid grid-cols-1 gap-3 rounded-[20px] bg-[var(--color-surface-subtle)] p-4 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <p className="type-label-md text-[var(--color-muted)]">รันล่าสุด (Run #{btData.latestRun.id})</p>
                  <p className="type-mono-sm text-[var(--color-ink)] mt-0.5">
                    {fmtRanAt(btData.latestRun.ranAt)}
                  </p>
                </div>
                <div>
                  <p className="type-label-md text-[var(--color-muted)]">Warmup &amp; Blackout</p>
                  <p className="type-mono-sm text-[var(--color-ink)] mt-0.5">
                    {btData.latestRun.warmupBars} แท่ง · XD/Split{' '}
                    {btData.latestRun.applyBlackout ? 'เปิดใช้' : 'ปิด'}
                  </p>
                </div>
                <div>
                  <p className="type-label-md text-[var(--color-muted)]">ค่าคอมฝั่งเดียว (SET / US / CRYPTO / GOLD)</p>
                  <p className="type-mono-sm text-[var(--color-ink)] mt-0.5">
                    {btData.latestRun.setCommissionPct?.toFixed(3) ?? '—'}% /{' '}
                    {btData.latestRun.usCommissionPct?.toFixed(3) ?? '—'}% /{' '}
                    {btData.latestRun.cryptoCommissionPct?.toFixed(3) ?? '—'}% /{' '}
                    {btData.latestRun.goldCommissionPct?.toFixed(3) ?? '—'}%
                  </p>
                </div>
                <div>
                  <p className="type-label-md text-[var(--color-muted)]">Slippage (bps)</p>
                  <p className="type-mono-sm text-[var(--color-ink)] mt-0.5">
                    SET {btData.latestRun.slippageBpsSet ?? '—'} · US{' '}
                    {btData.latestRun.slippageBpsUs ?? '—'} · CRYPTO{' '}
                    {btData.latestRun.slippageBpsCrypto ?? '—'} · GOLD{' '}
                    {btData.latestRun.slippageBpsGold ?? '—'}
                  </p>
                </div>
              </div>
            )}

            {/* Variant Legend */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {(['A', 'B', 'C', 'D'] as const).map((v) => (
                <div
                  key={v}
                  className="rounded-2xl border border-[var(--color-hairline)] bg-[var(--color-surface)] px-3.5 py-2.5"
                >
                  <div className="type-mono-sm text-[var(--color-primary)]">Variant {v}</div>
                  <div className="type-body-sm text-[var(--color-muted)] mt-0.5">
                    {VARIANT_DESC[v]}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {btError && (
            <div className="rounded-2xl bg-[var(--zone-red-tint)] px-4 py-3 type-body-sm text-[var(--zone-red-on-tint)]">
              {btError}
            </div>
          )}

          {btLoading && !btData ? (
            <div className="card-primary py-14 text-center type-body-md text-[var(--color-muted)]">
              กำลังโหลดผลเปรียบเทียบกลยุทธ์จาก PostgreSQL...
            </div>
          ) : !btData?.latestRun || groupedBacktest.length === 0 ? (
            <div className="card-primary py-12 text-center space-y-2">
              <p className="type-title-md text-[var(--color-ink)]">
                ยังไม่มีผล Backtest ในฐานข้อมูล
              </p>
              <p className="type-body-sm text-[var(--color-muted)]">
                รันคำสั่ง{' '}
                <code className="type-mono-sm rounded bg-[var(--color-surface-subtle)] px-2 py-0.5">
                  python -m engine.backtest_phase1 --source postgres --market ALL --apply-blackout --save-pg
                </code>{' '}
                หรือสั่งรัน Workflow <code className="type-mono-sm">weekly_backtest.yml</code> บน GitHub Actions
              </p>
            </div>
          ) : (
            groupedBacktest.map((group) => (
              <section key={group.market} className="card-primary space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <MarketTag market={group.market} />
                    <h3 className="type-headline-md text-[var(--color-ink)]">
                      ตลาด {group.market} ({group.currency})
                    </h3>
                    <span className="rounded-full bg-[var(--color-surface-subtle)] px-3 py-0.5 type-mono-sm text-[var(--color-muted)]">
                      {group.symbolsCount} สินทรัพย์
                    </span>
                  </div>
                  <span className="type-mono-sm text-[var(--color-muted)]">
                    Short Study Bars: {group.shortStudyCount}
                  </span>
                </div>

                <div className="overflow-x-auto -mx-6 px-6">
                  <table className="w-full min-w-[860px] border-collapse">
                    <thead>
                      <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                        <th className="rounded-l-2xl py-3 px-4 text-left font-medium">กลยุทธ์ (Variant)</th>
                        <th className="py-3 px-4 text-right font-medium">Trades (Open)</th>
                        <th className="py-3 px-4 text-right font-medium">Win Rate</th>
                        <th className="py-3 px-4 text-right font-medium">Profit Factor</th>
                        <th className="py-3 px-4 text-right font-medium">Expectancy</th>
                        <th className="py-3 px-4 text-right font-medium">Net Return</th>
                        <th className="py-3 px-4 text-right font-medium">Max Drawdown</th>
                        <th className="rounded-r-2xl py-3 px-4 text-right font-medium">
                          ถูกกรองออก (Stg/Chp/His/Blk)
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.rows.map((r) => {
                        const isBest = r.variant === group.bestVariant;
                        const isActiveMode = r.variant === activeGateModeFor(group.market);
                        return (
                          <tr
                            key={r.id}
                            className={`border-b border-[var(--color-hairline)] ui-transition ${isBest
                              ? 'bg-[var(--color-primary-tint)]/35'
                              : 'bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)]'
                              }`}
                          >
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              <div className="flex items-center gap-2">
                                <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--color-surface-subtle)] type-mono-sm text-[var(--color-ink)]">
                                  {r.variant}
                                </span>
                                <span className="type-title-md text-[var(--color-ink)] whitespace-nowrap">
                                  {r.label}
                                </span>
                                {isBest && (
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--zone-green-tint)] px-2.5 py-0.5 type-label-md text-[var(--zone-green-on-tint)] whitespace-nowrap">
                                    <Trophy className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                                    ดีที่สุด
                                  </span>
                                )}
                                {isActiveMode && (
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--color-primary-tint)] px-2.5 py-0.5 type-label-md text-[var(--color-on-primary-tint)] whitespace-nowrap">
                                    <ShieldCheck className="h-3 w-3 shrink-0" strokeWidth={1.75} />
                                    ใช้งานอยู่
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-3.5 px-4 text-right type-mono-md text-[var(--color-ink)]">
                              {r.trades}{' '}
                              <span className="type-mono-sm text-[var(--color-muted)]">
                                ({r.openPositions})
                              </span>
                            </td>
                            <td className="py-3.5 px-4 text-right type-mono-md text-[var(--color-ink)]">
                              {r.winRatePct.toFixed(2)}%
                            </td>
                            <td
                              className="py-3.5 px-4 text-right type-mono-md"
                              style={{
                                color:
                                  r.profitFactor === null || r.profitFactor >= 1
                                    ? 'var(--color-positive)'
                                    : 'var(--color-negative)',
                              }}
                            >
                              {r.profitFactor === null ? '∞' : r.profitFactor.toFixed(2)}
                            </td>
                            <td
                              className="py-3.5 px-4 text-right type-mono-md"
                              style={{
                                color:
                                  r.expectancyR >= 0
                                    ? 'var(--color-positive)'
                                    : 'var(--color-negative)',
                              }}
                            >
                              {fmtSignedR(r.expectancyR)}
                            </td>
                            <td
                              className="py-3.5 px-4 text-right type-mono-md"
                              style={{
                                color:
                                  r.netReturnPct >= 0
                                    ? 'var(--color-positive)'
                                    : 'var(--color-negative)',
                              }}
                            >
                              {fmtSignedPct(r.netReturnPct)}
                            </td>
                            <td className="py-3.5 px-4 text-right type-mono-md text-[var(--color-danger)]">
                              -{r.maxDrawdownPct.toFixed(2)}%
                            </td>
                            <td className="py-3.5 px-4 text-right type-mono-sm text-[var(--color-muted)]">
                              {r.blockedStage}/{r.blockedChop}/{r.blockedHistory}/{r.blockedBlackout}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            ))
          )}
        </div>
      )}
    </div>
  );
}