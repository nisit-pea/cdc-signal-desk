'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Eye,
  FileText,
  LogOut,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import {
  CorporateActionBadge,
  MarketTag,
  StateSignalPill,
  ZoneBadge,
} from '@/components/Badges';
import { SectorHeatmap } from '@/components/SectorHeatmap';
import { useTheme } from '@/components/ThemeProvider';
import {
  formatIndexPoints,
  formatNumber,
  formatPrice,
  formatSignedPct,
} from '@/lib/format';
import type { DashboardPayload, MarketCode, WatchlistMarket } from '@/lib/types';
import { CDC_ZONE_ORDER, CDC_ZONES, GATE_STATUS_META, getZoneSolidColor } from '@/lib/zones';

function formatAssetPrice(value: number, currency: 'THB' | 'USD', market: WatchlistMarket): string {
  if (market !== 'CRYPTO') return formatPrice(value, currency);
  if (!Number.isFinite(value) || value === 0) return '$0.00';
  const maxDigits = value >= 100 ? 2 : value >= 1 ? 4 : 8;
  return `$${value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDigits,
  })}`;
}

export function DashboardClient({ initialData }: { initialData: DashboardPayload }) {
  const [marketFilter, setMarketFilter] = useState<'ALL' | MarketCode>('ALL');
  const { theme, mounted } = useTheme();
  const activeTheme = mounted ? theme : 'light';

  const filteredFeed = useMemo(() => {
    const list =
      marketFilter === 'ALL'
        ? initialData.actionableFeed
        : initialData.actionableFeed.filter((s) => s.market === marketFilter);
    return list.slice(0, 8);
  }, [initialData.actionableFeed, marketFilter]);

  const donutData = useMemo(() => {
    const scoped =
      marketFilter === 'ALL'
        ? initialData.actionableFeed
        : initialData.actionableFeed.filter((s) => s.market === marketFilter);
    const counts = new Map<string, number>();
    for (const s of scoped) {
      counts.set(s.cdcZone, (counts.get(s.cdcZone) ?? 0) + 1);
    }
    return CDC_ZONE_ORDER.map((z) => ({
      zone: z,
      name: CDC_ZONES[z].nameEn,
      nameTh: CDC_ZONES[z].nameTh,
      value: counts.get(z) ?? 0,
      color: getZoneSolidColor(z, activeTheme),
      cssColor: CDC_ZONES[z].cssSolid,
    }));
  }, [initialData.actionableFeed, marketFilter, activeTheme]);

  const scopedTotal = donutData.reduce((acc, d) => acc + d.value, 0);
  const { setIndex, sp500 } = initialData.indices;
  const donutStroke = activeTheme === 'dark' ? '#111C22' : '#FFFFFF';

  return (
    <div className="space-y-8">
      {/* Hero Market Regime Card (32px radius, Cobalt gradient, zero shadow) */}
      <section className="hero-gradient rounded-[32px] p-6 md:p-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 type-label-md text-white">
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.5} />
              Market Regime · CDC ActionZone V3
            </span>
            <span className="inline-flex items-center rounded-full bg-white/10 px-3 py-1 type-mono-sm text-white/85">
              {initialData.source === 'postgres' ? 'PostgreSQL Live' : 'Fallback Preview'} ·{' '}
              {initialData.lastUpdated}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/briefing"
              className="inline-flex h-10 items-center gap-2 rounded-full border border-white/25 bg-white/10 text-white hover:bg-white/20 px-4 type-label-lg ui-transition"
            >
              <FileText className="h-4 w-4" strokeWidth={1.5} />
              <span>PDF Briefing</span>
            </Link>
            <Link
              href="/watchlist"
              className="inline-flex h-10 items-center gap-2 rounded-full bg-white text-slate-950 hover:bg-white/90 dark:bg-white/15 dark:text-white dark:border dark:border-white/25 dark:hover:bg-white/25 px-5 type-label-lg ui-transition"
            >
              <span>เปิดสแกนทั้งหมด</span>
              <ArrowRight className="h-4 w-4" strokeWidth={1.5} />
            </Link>
          </div>
        </div>

        {/* SET Index & S&P 500 Regime Grid */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[setIndex, sp500].map((idx) => {
            const isPos = idx.pctChange >= 0;
            return (
              <div
                key={idx.symbol}
                className="rounded-[24px] border border-white/20 bg-white/10 p-5 flex flex-col justify-between gap-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="type-label-md text-white/75">{idx.marketLabel}</p>
                    <h2 className="type-headline-lg text-white mt-0.5">{idx.label}</h2>
                  </div>
                  <ZoneBadge zone={idx.cdcZone} variant="solid" />
                </div>

                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <p className="type-display-lg text-white tabular-nums">
                      {formatIndexPoints(idx.lastRawClose)}
                    </p>
                    <p className="type-mono-md text-white/90 mt-0.5">
                      {formatSignedPct(idx.pctChange)}{' '}
                      <span className="text-white/65 text-xs">
                        ({isPos ? 'Bullish Momentum' : 'Pullback'})
                      </span>
                    </p>
                  </div>

                  <div className="text-right space-y-0.5 type-mono-sm text-white/80">
                    <div>
                      EMA 12 / 26: {formatNumber(idx.ema12, 1)} / {formatNumber(idx.ema26, 1)}
                    </div>
                    <div>
                      Wilder RSI(14): {formatNumber(idx.rsi14, 1)} · {idx.regimeState}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 4 Summary KPI Cards (var(--color-surface-subtle), 24px radius, 1px hairline) */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Link
          href="/watchlist?signal=BUY_SIGNAL"
          className="card-kpi block hover:border-[var(--color-primary)] ui-transition"
        >
          <div className="flex items-center justify-between">
            <span className="type-label-md text-[var(--color-muted)]">Buy Signal</span>
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--zone-green-tint)] text-[var(--zone-green-on-tint)]">
              <TrendingUp className="h-4 w-4" strokeWidth={1.5} />
            </span>
          </div>
          <p className="type-display-lg text-[var(--color-ink)] tabular-nums mt-3">
            {initialData.kpis.buySignalCount}
          </p>
          <p className="type-body-sm text-[var(--color-muted)] mt-1">
            First Green / Bull Div Trigger / Re-Entry
          </p>
        </Link>

        <Link
          href="/watchlist?signal=WATCHING_BULL_DIV"
          className="card-kpi block hover:border-[var(--color-primary)] ui-transition"
        >
          <div className="flex items-center justify-between">
            <span className="type-label-md text-[var(--color-muted)]">Watching Bull Div</span>
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--zone-light-blue-tint)] text-[var(--zone-light-blue-on-tint)]">
              <Eye className="h-4 w-4" strokeWidth={1.5} />
            </span>
          </div>
          <p className="type-display-lg text-[var(--color-ink)] tabular-nums mt-3">
            {initialData.kpis.watchingBullDivCount}
          </p>
          <p className="type-body-sm text-[var(--color-muted)] mt-1">
            Bull Div Memory ตั้งลำรอ Trigger
          </p>
        </Link>

        <Link
          href="/watchlist?signal=BEAR_CAUTION"
          className="card-kpi block hover:border-[var(--color-primary)] ui-transition"
        >
          <div className="flex items-center justify-between">
            <span className="type-label-md text-[var(--color-muted)]">Bear Caution</span>
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--zone-orange-tint)] text-[var(--zone-orange-on-tint)]">
              <AlertTriangle className="h-4 w-4" strokeWidth={1.5} />
            </span>
          </div>
          <p className="type-display-lg text-[var(--color-ink)] tabular-nums mt-3">
            {initialData.kpis.bearCautionCount}
          </p>
          <p className="type-body-sm text-[var(--color-muted)] mt-1">
            กระชับ Trailing Stop · งดเพิ่มไม้
          </p>
        </Link>

        <Link
          href="/watchlist?signal=EXIT_SIGNAL"
          className="card-kpi block hover:border-[var(--color-primary)] ui-transition"
        >
          <div className="flex items-center justify-between">
            <span className="type-label-md text-[var(--color-muted)]">Exit Signal</span>
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--zone-red-tint)] text-[var(--zone-red-on-tint)]">
              <LogOut className="h-4 w-4" strokeWidth={1.5} />
            </span>
          </div>
          <p className="type-display-lg text-[var(--color-ink)] tabular-nums mt-3">
            {initialData.kpis.exitSignalCount}
          </p>
          <p className="type-body-sm text-[var(--color-muted)] mt-1">
            First Red / โซนแดงลดความเสี่ยง
          </p>
        </Link>
      </section>

      {/* 2-Column Split (8 / 4): Actionable Signal Feed + 6-Zone CDC Donut */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left 8 cols: Actionable Signal Feed */}
        <div className="card-primary lg:col-span-8 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-5 border-b border-[var(--color-hairline)]">
            <div>
              <h2 className="type-headline-md text-[var(--color-ink)]">
                Actionable Signal Feed
              </h2>
              <p className="type-body-sm text-[var(--color-muted)] mt-0.5">
                จัดลำดับตาม State Machine: Buy Signal, Watching Bull Div, Bear Caution, Exit
              </p>
            </div>

            {/* Capsule Filter: ทั้งหมด / SET / US / CRYPTO / GOLD */}
            <div className="inline-flex flex-wrap items-center rounded-full bg-[var(--color-surface-subtle)] p-1">
              {(['ALL', 'SET', 'US', 'CRYPTO', 'GOLD'] as const).map((mkt) => (
                <button
                  key={mkt}
                  type="button"
                  onClick={() => setMarketFilter(mkt)}
                  className={`rounded-full px-4 py-1.5 type-label-md cursor-pointer ui-transition ${marketFilter === mkt
                    ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                    : 'text-[var(--color-ink)] hover:text-[var(--color-primary)]'
                    }`}
                >
                  {mkt === 'ALL' ? 'ทั้งหมด' : mkt}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-[var(--color-hairline)] -mx-6">
            {filteredFeed.map((stock) => {
              const isPos = stock.pctChange >= 0;
              const gateMeta = stock.gateStatus ? GATE_STATUS_META[stock.gateStatus] : null;
              const gateAllows = !stock.gateStatus || stock.gateStatus === 'PASS';
              const isBuyAction =
                !stock.bearDivCaution &&
                gateAllows &&
                (stock.activeSignal === 'BUY_SIGNAL' ||
                  stock.activeSignal === 'FIRST_GREEN_BUY' ||
                  stock.activeSignal === 'RE_ENTRY' ||
                  stock.activeSignal === 'WATCHING_BULL_DIV' ||
                  stock.cdcZone === 'BLUE');

              return (
                <div
                  key={stock.symbol}
                  className="flex flex-col gap-3 px-6 py-4 sm:flex-row sm:items-center sm:justify-between hover:bg-[var(--color-surface-hover)] ui-transition"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/stock/${encodeURIComponent(stock.symbol)}`}
                        className="type-title-md text-[var(--color-ink)] hover:text-[var(--color-primary)] ui-transition"
                      >
                        {stock.symbol}
                      </Link>
                      <MarketTag market={stock.market} />
                      <ZoneBadge zone={stock.cdcZone} compact />
                      <StateSignalPill
                        signal={stock.activeSignal}
                        solid={
                          stock.activeSignal === 'BUY_SIGNAL' ||
                          stock.activeSignal === 'EXIT_SIGNAL'
                        }
                      />
                      {gateMeta && stock.gateStatus !== 'PASS' && (
                        <span
                          title={gateMeta.labelTh}
                          className="inline-flex items-center rounded-full px-2.5 py-0.5 type-mono-sm whitespace-nowrap"
                          style={{
                            backgroundColor: gateMeta.cssTint,
                            color: gateMeta.cssOnTint,
                          }}
                        >
                          {gateMeta.label}
                        </span>
                      )}
                      {stock.mansfieldRs != null && (
                        <span
                          title={`Mansfield RS (52W) เทียบ ${stock.mansfieldRsBenchmark ?? 'Benchmark'}`}
                          className="inline-flex items-center rounded-full px-2.5 py-0.5 type-mono-sm whitespace-nowrap"
                          style={{
                            backgroundColor:
                              stock.mansfieldRs >= 0
                                ? 'var(--zone-green-tint)'
                                : 'var(--zone-red-tint)',
                            color:
                              stock.mansfieldRs >= 0
                                ? 'var(--zone-green-on-tint)'
                                : 'var(--zone-red-on-tint)',
                          }}
                        >
                          RS {stock.mansfieldRs >= 0 ? '+' : ''}
                          {stock.mansfieldRs.toFixed(1)}
                        </span>
                      )}
                      {stock.corporateActionGuard.flaggedWithin14Days &&
                        stock.corporateActionGuard.badgeText && (
                          <CorporateActionBadge
                            text={stock.corporateActionGuard.badgeText}
                            isExDateToday={stock.corporateActionGuard.isExDateToday}
                          />
                        )}
                    </div>
                    <p className="type-body-sm text-[var(--color-muted)] truncate mt-1">
                      {stock.thaiName} · RSI(14){' '}
                      <span className="type-mono-sm text-[var(--color-ink)]">
                        {formatNumber(stock.rsi14, 1)}
                      </span>{' '}
                      · Stop{' '}
                      <span className="type-mono-sm text-[var(--color-danger)]">
                        {formatAssetPrice(stock.suggestedStopLoss, stock.currency, stock.market)}
                      </span>
                    </p>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                    <div className="text-left sm:text-right">
                      <div className="type-mono-md text-[var(--color-ink)]">
                        {formatAssetPrice(stock.lastRawClose, stock.currency, stock.market)}
                      </div>
                      <div
                        className="type-mono-sm"
                        style={{
                          color: isPos ? 'var(--color-positive)' : 'var(--color-negative)',
                        }}
                      >
                        {formatSignedPct(stock.pctChange)}
                      </div>
                    </div>

                    <Link
                      href={`/stock/${encodeURIComponent(stock.symbol)}`}
                      className={`inline-flex h-10 items-center rounded-full px-4 type-label-lg ui-transition ${isBuyAction
                        ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)]'
                        : 'border border-[var(--color-outline)] bg-[var(--color-surface)] text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]'
                        }`}
                    >
                      {isBuyAction ? 'วางแผนเข้าซื้อ' : 'ดูรายละเอียด'}
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right 4 cols: Recharts 6-Zone CDC Donut (Theme-Aware) */}
        <div className="card-primary lg:col-span-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <div>
                <h2 className="type-headline-md text-[var(--color-ink)]">สัดส่วน 6 โซนสี CDC</h2>
                <p className="type-body-sm text-[var(--color-muted)]">
                  Watchlist ({marketFilter === 'ALL' ? 'SET + US + CRYPTO + GOLD' : marketFilter})
                </p>
              </div>
              <span className="rounded-full bg-[var(--color-surface-subtle)] px-3 py-1 type-mono-sm text-[var(--color-ink)]">
                {scopedTotal} รายการ
              </span>
            </div>

            <div className="relative mt-4 h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={donutData.filter((d) => d.value > 0)}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={62}
                    outerRadius={90}
                    paddingAngle={2}
                    stroke={donutStroke}
                    strokeWidth={2}
                    isAnimationActive={false}
                  >
                    {donutData
                      .filter((d) => d.value > 0)
                      .map((entry) => (
                        <Cell key={entry.zone} fill={entry.color} />
                      ))}
                  </Pie>
                  <Tooltip
                    formatter={(value: number, name: string) => [`${value} รายการ`, name]}
                    contentStyle={{
                      backgroundColor: 'var(--color-surface)',
                      border: '1px solid var(--color-hairline)',
                      borderRadius: '16px',
                      boxShadow: 'none',
                      color: 'var(--color-ink)',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: 'var(--color-ink)' }}
                    labelStyle={{ color: 'var(--color-muted)' }}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="type-headline-lg text-[var(--color-ink)] tabular-nums">
                  {scopedTotal}
                </span>
                <span className="type-label-md text-[var(--color-muted)]">Symbols</span>
              </div>
            </div>

            <div className="mt-4 space-y-1.5">
              {donutData.map((d) => {
                const pct = scopedTotal > 0 ? (d.value / scopedTotal) * 100 : 0;
                return (
                  <Link
                    key={d.zone}
                    href={`/watchlist?zone=${d.zone}`}
                    className="flex items-center justify-between rounded-full px-3 py-1.5 hover:bg-[var(--color-surface-subtle)] ui-transition"
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: d.cssColor }}
                      />
                      <span className="type-body-sm text-[var(--color-ink)]">{d.name}</span>
                      <span className="type-label-md text-[var(--color-muted)]">{d.nameTh}</span>
                    </div>
                    <div className="flex items-center gap-2 type-mono-sm">
                      <span className="text-[var(--color-ink)]">{d.value}</span>
                      <span className="text-[var(--color-muted)] w-11 text-right">
                        {pct.toFixed(0)}%
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-[var(--color-hairline)] flex items-center justify-between">
            <Link
              href="/history"
              className="type-label-md text-[var(--color-primary)] hover:underline"
            >
              ดู Signal Audit Log →
            </Link>
            <Link
              href="/settings"
              className="type-label-md text-[var(--color-muted)] hover:text-[var(--color-ink)]"
            >
              ตั้งค่าความเสี่ยง →
            </Link>
          </div>
        </div>
      </section>

      {/* Phase 4.1: Sector Heatmap */}
      <SectorHeatmap
        items={initialData.actionableFeed}
        marketFilter={marketFilter}
        onMarketChange={setMarketFilter}
      />
    </div>
  );
}