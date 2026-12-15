'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  Eye,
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
import {
  formatIndexPoints,
  formatNumber,
  formatPrice,
  formatSignedPct,
} from '@/lib/format';
import type { DashboardPayload, MarketCode } from '@/lib/types';
import { CDC_ZONE_ORDER, CDC_ZONES } from '@/lib/zones';

export function DashboardClient({ initialData }: { initialData: DashboardPayload }) {
  const [marketFilter, setMarketFilter] = useState<'ALL' | MarketCode>('ALL');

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
      color: CDC_ZONES[z].solid,
    }));
  }, [initialData.actionableFeed, marketFilter]);

  const scopedTotal = donutData.reduce((acc, d) => acc + d.value, 0);
  const { setIndex, sp500 } = initialData.indices;

  return (
    <div className="space-y-8">
      {/* Hero Market Regime Card (32px radius, Cobalt gradient, zero shadow) */}
      <section className="hero-gradient rounded-[32px] p-6 md:p-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FFFFFF]/15 px-3 py-1 type-label-md text-[#FFFFFF]">
              <Sparkles className="h-3.5 w-3.5" strokeWidth={1.5} />
              Market Regime · CDC ActionZone V3
            </span>
            <span className="inline-flex items-center rounded-full bg-[#FFFFFF]/10 px-3 py-1 type-mono-sm text-[#FFFFFF]/85">
              {initialData.source === 'postgres' ? 'PostgreSQL Live' : 'Fallback Preview'} ·{' '}
              {initialData.lastUpdated}
            </span>
          </div>

          <Link
            href="/watchlist"
            className="inline-flex h-10 items-center gap-2 rounded-full bg-[#FFFFFF] px-5 type-label-lg text-[#0A1317] hover:bg-[#EBF3FE] ui-transition"
          >
            <span>เปิดสแกนหุ้นทั้งหมด</span>
            <ArrowRight className="h-4 w-4" strokeWidth={1.5} />
          </Link>
        </div>

        {/* SET Index & S&P 500 Regime Grid */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[setIndex, sp500].map((idx) => {
            const isPos = idx.pctChange >= 0;
            return (
              <div
                key={idx.symbol}
                className="rounded-[24px] border border-[#FFFFFF]/20 bg-[#FFFFFF]/10 p-5 flex flex-col justify-between gap-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="type-label-md text-[#FFFFFF]/75">{idx.marketLabel}</p>
                    <h2 className="type-headline-lg text-[#FFFFFF] mt-0.5">{idx.label}</h2>
                  </div>
                  <ZoneBadge zone={idx.cdcZone} variant="solid" />
                </div>

                <div className="flex flex-wrap items-end justify-between gap-4">
                  <div>
                    <p className="type-display-lg text-[#FFFFFF] tabular-nums">
                      {formatIndexPoints(idx.lastRawClose)}
                    </p>
                    <p className="type-mono-md text-[#FFFFFF]/90 mt-0.5">
                      {formatSignedPct(idx.pctChange)}{' '}
                      <span className="text-[#FFFFFF]/65 text-xs">
                        ({isPos ? 'Bullish Momentum' : 'Pullback'})
                      </span>
                    </p>
                  </div>

                  <div className="text-right space-y-0.5 type-mono-sm text-[#FFFFFF]/80">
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

      {/* 4 Summary KPI Cards (#F1F4F7, 24px radius, 1px hairline) */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Link
          href="/watchlist?signal=BUY_SIGNAL"
          className="card-kpi block hover:border-[#0064E0] ui-transition"
        >
          <div className="flex items-center justify-between">
            <span className="type-label-md text-[#566065]">Buy Signal</span>
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#EAF7ED] text-[#166534]">
              <TrendingUp className="h-4 w-4" strokeWidth={1.5} />
            </span>
          </div>
          <p className="type-display-lg text-[#0A1317] tabular-nums mt-3">
            {initialData.kpis.buySignalCount}
          </p>
          <p className="type-body-sm text-[#566065] mt-1">
            First Green / Bull Div Trigger / Re-Entry
          </p>
        </Link>

        <Link
          href="/watchlist?signal=WATCHING_BULL_DIV"
          className="card-kpi block hover:border-[#0064E0] ui-transition"
        >
          <div className="flex items-center justify-between">
            <span className="type-label-md text-[#566065]">Watching Bull Div</span>
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#F0F9FF] text-[#075985]">
              <Eye className="h-4 w-4" strokeWidth={1.5} />
            </span>
          </div>
          <p className="type-display-lg text-[#0A1317] tabular-nums mt-3">
            {initialData.kpis.watchingBullDivCount}
          </p>
          <p className="type-body-sm text-[#566065] mt-1">
            Bull Div Memory ตั้งลำรอ Trigger
          </p>
        </Link>

        <Link
          href="/watchlist?signal=BEAR_CAUTION"
          className="card-kpi block hover:border-[#0064E0] ui-transition"
        >
          <div className="flex items-center justify-between">
            <span className="type-label-md text-[#566065]">Bear Caution</span>
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#FFF7ED] text-[#9A3412]">
              <AlertTriangle className="h-4 w-4" strokeWidth={1.5} />
            </span>
          </div>
          <p className="type-display-lg text-[#0A1317] tabular-nums mt-3">
            {initialData.kpis.bearCautionCount}
          </p>
          <p className="type-body-sm text-[#566065] mt-1">
            กระชับ Trailing Stop · งดเพิ่มไม้
          </p>
        </Link>

        <Link
          href="/watchlist?signal=EXIT_SIGNAL"
          className="card-kpi block hover:border-[#0064E0] ui-transition"
        >
          <div className="flex items-center justify-between">
            <span className="type-label-md text-[#566065]">Exit Signal</span>
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#FEF2F2] text-[#991B1B]">
              <LogOut className="h-4 w-4" strokeWidth={1.5} />
            </span>
          </div>
          <p className="type-display-lg text-[#0A1317] tabular-nums mt-3">
            {initialData.kpis.exitSignalCount}
          </p>
          <p className="type-body-sm text-[#566065] mt-1">
            First Red / โซนแดงลดความเสี่ยง
          </p>
        </Link>
      </section>

      {/* 2-Column Split (8 / 4): Actionable Signal Feed + 6-Zone CDC Donut */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left 8 cols: Actionable Signal Feed */}
        <div className="card-primary lg:col-span-8 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-5 border-b border-[#E2E8F0]">
            <div>
              <h2 className="type-headline-md text-[#0A1317]">
                Actionable Signal Feed
              </h2>
              <p className="type-body-sm text-[#566065] mt-0.5">
                จัดลำดับตาม State Machine: Buy Signal, Watching Bull Div, Bear Caution, Exit
              </p>
            </div>

            {/* Capsule Filter: ทั้งหมด / SET / US */}
            <div className="inline-flex items-center rounded-full bg-[#F1F4F7] p-1">
              {(['ALL', 'SET', 'US'] as const).map((mkt) => (
                <button
                  key={mkt}
                  type="button"
                  onClick={() => setMarketFilter(mkt)}
                  className={`rounded-full px-4 py-1.5 type-label-md cursor-pointer ui-transition ${
                    marketFilter === mkt
                      ? 'bg-[#0064E0] text-[#FFFFFF]'
                      : 'text-[#0A1317] hover:text-[#0064E0]'
                  }`}
                >
                  {mkt === 'ALL' ? 'ทั้งหมด' : mkt}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-[#E2E8F0] -mx-6">
            {filteredFeed.map((stock) => {
              const isPos = stock.pctChange >= 0;
              const isBuyAction =
                !stock.bearDivCaution &&
                (stock.activeSignal === 'BUY_SIGNAL' ||
                  stock.activeSignal === 'FIRST_GREEN_BUY' ||
                  stock.activeSignal === 'RE_ENTRY' ||
                  stock.activeSignal === 'WATCHING_BULL_DIV' ||
                  stock.cdcZone === 'BLUE');

              return (
                <div
                  key={stock.symbol}
                  className="flex flex-col gap-3 px-6 py-4 sm:flex-row sm:items-center sm:justify-between hover:bg-[#F8FAFC] ui-transition"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/stock/${encodeURIComponent(stock.symbol)}`}
                        className="type-title-md text-[#0A1317] hover:text-[#0064E0] ui-transition"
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
                      {stock.corporateActionGuard.flaggedWithin14Days &&
                        stock.corporateActionGuard.badgeText && (
                          <CorporateActionBadge
                            text={stock.corporateActionGuard.badgeText}
                            isExDateToday={stock.corporateActionGuard.isExDateToday}
                          />
                        )}
                    </div>
                    <p className="type-body-sm text-[#566065] truncate mt-1">
                      {stock.thaiName} · RSI(14){' '}
                      <span className="type-mono-sm text-[#0A1317]">
                        {formatNumber(stock.rsi14, 1)}
                      </span>{' '}
                      · Stop{' '}
                      <span className="type-mono-sm text-[#DC2626]">
                        {formatPrice(stock.suggestedStopLoss, stock.currency)}
                      </span>
                    </p>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                    <div className="text-left sm:text-right">
                      <div className="type-mono-md text-[#0A1317]">
                        {formatPrice(stock.lastRawClose, stock.currency)}
                      </div>
                      <div
                        className="type-mono-sm"
                        style={{ color: isPos ? '#166534' : '#991B1B' }}
                      >
                        {formatSignedPct(stock.pctChange)}
                      </div>
                    </div>

                    <Link
                      href={`/stock/${encodeURIComponent(stock.symbol)}`}
                      className={`inline-flex h-10 items-center rounded-full px-4 type-label-lg ui-transition ${
                        isBuyAction
                          ? 'bg-[#0064E0] text-[#FFFFFF] hover:bg-[#0052B8]'
                          : 'border border-[#CBD5E1] bg-[#FFFFFF] text-[#0A1317] hover:bg-[#F1F4F7]'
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

        {/* Right 4 cols: Recharts 6-Zone CDC Donut */}
        <div className="card-primary lg:col-span-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <div>
                <h2 className="type-headline-md text-[#0A1317]">สัดส่วน 6 โซนสี CDC</h2>
                <p className="type-body-sm text-[#566065]">
                  Watchlist ({marketFilter === 'ALL' ? 'SET + US' : marketFilter})
                </p>
              </div>
              <span className="rounded-full bg-[#F1F4F7] px-3 py-1 type-mono-sm text-[#0A1317]">
                {scopedTotal} หุ้น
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
                    stroke="#FFFFFF"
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
                    formatter={(value: number, name: string) => [`${value} หุ้น`, name]}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      border: '1px solid #E2E8F0',
                      borderRadius: '16px',
                      boxShadow: 'none',
                      fontSize: '12px',
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="type-headline-lg text-[#0A1317] tabular-nums">
                  {scopedTotal}
                </span>
                <span className="type-label-md text-[#566065]">Symbols</span>
              </div>
            </div>

            <div className="mt-4 space-y-1.5">
              {donutData.map((d) => {
                const pct = scopedTotal > 0 ? (d.value / scopedTotal) * 100 : 0;
                return (
                  <Link
                    key={d.zone}
                    href={`/watchlist?zone=${d.zone}`}
                    className="flex items-center justify-between rounded-full px-3 py-1.5 hover:bg-[#F1F4F7] ui-transition"
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: d.color }}
                      />
                      <span className="type-body-sm text-[#0A1317]">{d.name}</span>
                      <span className="type-label-md text-[#566065]">{d.nameTh}</span>
                    </div>
                    <div className="flex items-center gap-2 type-mono-sm">
                      <span className="text-[#0A1317]">{d.value}</span>
                      <span className="text-[#566065] w-11 text-right">
                        {pct.toFixed(0)}%
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-[#E2E8F0] flex items-center justify-between">
            <Link
              href="/history"
              className="type-label-md text-[#0064E0] hover:underline"
            >
              ดู Signal Audit Log →
            </Link>
            <Link
              href="/settings"
              className="type-label-md text-[#566065] hover:text-[#0A1317]"
            >
              ตั้งค่าความเสี่ยง →
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
