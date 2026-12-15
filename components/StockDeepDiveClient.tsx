'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CalendarClock, Info, ShieldCheck } from 'lucide-react';
import {
  CorporateActionBadge,
  MarketTag,
  StateSignalPill,
  ZoneBadge,
} from '@/components/Badges';
import { StockChart } from '@/components/StockChart';
import {
  formatCurrencyAmount,
  formatInteger,
  formatNumber,
  formatPrice,
  formatSignedPct,
} from '@/lib/format';
import {
  calculatePositionSizeWithFees,
  floorToValidTick,
} from '@/lib/market-rules';
import type { MarketCode, StockDeepDivePayload } from '@/lib/types';
import { CDC_ZONES } from '@/lib/zones';

export function StockDeepDiveClient({ data }: { data: StockDeepDivePayload }) {
  const { stock, bars, divergences, settings, allSymbols } = data;
  const mkt: MarketCode = stock.market === 'SET' ? 'SET' : 'US';
  const defaultCap = mkt === 'SET' ? settings.setCapitalThb : settings.usCapitalUsd;
  const defaultComm = mkt === 'SET' ? settings.setCommissionPct : settings.usCommissionPct;

  const [entryPrice, setEntryPrice] = useState<string>(stock.lastRawClose.toFixed(2));
  const [stopLossPrice, setStopLossPrice] = useState<string>(
    stock.suggestedStopLoss.toFixed(2),
  );
  const [capital, setCapital] = useState<string>(String(defaultCap));
  const [riskPct, setRiskPct] = useState<string>(settings.riskPerTradePct.toFixed(2));
  const [maxPosPct, setMaxPosPct] = useState<string>(settings.maxPositionPct.toFixed(1));
  const [commissionPct, setCommissionPct] = useState<string>(defaultComm.toFixed(3));

  const calc = useMemo(() => {
    const entry = Math.max(0.01, parseFloat(entryPrice) || stock.lastRawClose);
    const stop = Math.max(0.01, parseFloat(stopLossPrice) || stock.suggestedStopLoss);
    const cap = Math.max(0, parseFloat(capital) || defaultCap);
    const rPct = Math.max(0.1, Math.min(10, parseFloat(riskPct) || settings.riskPerTradePct));
    const mPct = Math.max(5, Math.min(100, parseFloat(maxPosPct) || settings.maxPositionPct));
    const comm = Math.max(0, parseFloat(commissionPct) || 0);

    return calculatePositionSizeWithFees({
      entryPrice: entry,
      stopLossPrice: stop,
      portfolioCapital: cap,
      riskPerTradePct: rPct,
      maxPositionPct: mPct,
      commissionPct: comm,
      market: mkt,
      enforceSetLot: settings.roundSetLot,
      scaleInBlocked: stock.bearDivCaution,
    });
  }, [
    entryPrice,
    stopLossPrice,
    capital,
    riskPct,
    maxPosPct,
    commissionPct,
    stock,
    mkt,
    defaultCap,
    settings,
  ]);

  const applyStopPreset = (mult: number | 'ema26') => {
    const entry = parseFloat(entryPrice) || stock.lastRawClose;
    if (mult === 'ema26') {
      const floored = floorToValidTick(Math.min(entry * 0.99, stock.ema26), mkt);
      setStopLossPrice(floored.toFixed(2));
    } else {
      const floored = floorToValidTick(Math.max(0.01, entry - stock.atr14 * mult), mkt);
      setStopLossPrice(floored.toFixed(2));
    }
  };

  const isPos = stock.pctChange >= 0;
  const zoneMeta = CDC_ZONES[stock.cdcZone];

  return (
    <div className="space-y-6">
      {/* Quick Symbol Switcher Ribbon */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {allSymbols.map((s) => {
          const active = s.symbol === stock.symbol;
          const color = CDC_ZONES[s.cdcZone].cssSolid;
          return (
            <Link
              key={s.symbol}
              href={`/stock/${encodeURIComponent(s.symbol)}`}
              className={`inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 type-label-md whitespace-nowrap ui-transition ${
                active
                  ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                  : 'bg-[var(--color-surface-subtle)] text-[var(--color-ink)] hover:bg-[var(--color-surface-hover)]'
              }`}
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: active ? 'var(--color-on-primary)' : color }}
              />
              <span>{s.symbol}</span>
              <span className="opacity-70 text-[11px]">{s.market}</span>
            </Link>
          );
        })}
      </div>

      {/* Stock Header Card */}
      <div className="card-primary space-y-4">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="type-headline-lg text-[var(--color-ink)]">{stock.symbol}</h1>
              <MarketTag market={stock.market} />
              <ZoneBadge zone={stock.cdcZone} />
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
            <p className="type-body-md text-[var(--color-muted)]">
              {stock.name} · {stock.thaiName} ·{' '}
              <span className="text-[var(--color-ink)]">{stock.sector}</span>
            </p>
            <p className="type-body-sm text-[var(--color-muted)]">
              {zoneMeta.meaningTh} ·{' '}
              <span className="type-mono-sm">
                Tick {stock.effectiveTickSize} · Board Lot {stock.boardLotSize} · Regime{' '}
                {stock.regimeState}
              </span>
            </p>
          </div>

          <div className="md:text-right">
            <p className="type-label-md text-[var(--color-muted)]">
              ราคาปิด Raw Close ({stock.lastTradeDate})
            </p>
            <p className="type-display-lg text-[var(--color-ink)] tabular-nums">
              {formatPrice(stock.lastRawClose, stock.currency)}
            </p>
            <p
              className="type-mono-md"
              style={{
                color: isPos ? 'var(--color-positive)' : 'var(--color-negative)',
              }}
            >
              {formatSignedPct(stock.pctChange)}
            </p>
          </div>
        </div>

        {/* Corporate Action Guard Banner */}
        {stock.corporateActionGuard.flaggedWithin14Days &&
          stock.corporateActionGuard.action && (
            <div className="rounded-[20px] border border-[var(--color-hairline)] bg-[var(--color-surface-subtle)] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 type-body-sm text-[var(--color-ink)]">
                <CalendarClock
                  className="h-4 w-4 text-[var(--color-primary)] shrink-0"
                  strokeWidth={1.5}
                />
                <span>
                  <strong>Corporate Action Guard:</strong>{' '}
                  {stock.corporateActionGuard.isExDateToday
                    ? `วันนี้ขึ้นเครื่องหมาย ${stock.corporateActionGuard.action.actionType} (${stock.corporateActionGuard.action.detail}) — ระงับการแจ้งเตือน Stop Loss หลอกบนราคา Raw`
                    : `กำลังจะขึ้นเครื่องหมาย ${stock.corporateActionGuard.action.actionType} (${stock.corporateActionGuard.action.detail}) วันที่ ${stock.corporateActionGuard.action.exDate} (ใน ${stock.corporateActionGuard.daysUntilExDate} วัน)`}
                </span>
              </div>
              {stock.corporateActionGuard.suppressStopAlert && (
                <span className="rounded-full bg-[var(--color-primary-tint)] px-3 py-1 type-label-md text-[var(--color-on-primary-tint)]">
                  Ex-Date Stop Guard Active
                </span>
              )}
            </div>
          )}
      </div>

      {/* 2-Column Split (8 / 4): Left = Lightweight Charts + Divergences | Right = ATR Position Calculator */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-8 space-y-6">
          <StockChart
            stock={stock}
            bars={bars}
            divergences={divergences}
            stopLossPrice={calc.stopLoss}
            lbL={settings.pivotLbL}
            lbR={settings.pivotLbR}
          />

          {/* Confirmed Non-Repainting Divergences */}
          <div className="card-primary space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="type-headline-md text-[var(--color-ink)]">
                  Non-Repainting Wilder&apos;s RSI Divergence (4-Tier Filter)
                </h2>
                <p className="type-body-sm text-[var(--color-muted)]">
                  Dual-Confirmed Pivot (lbL={settings.pivotLbL}, lbR={settings.pivotLbR}) · ระยะ 5–60 แท่ง · Alignment ≤ 2 แท่ง · No-Crossing
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-primary-tint)] px-3 py-1 type-label-md text-[var(--color-on-primary-tint)]">
                <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.5} />
                Zero-Repaint Verified
              </span>
            </div>

            {divergences.length === 0 ? (
              <div className="rounded-[20px] bg-[var(--color-surface-subtle)] p-4 type-body-sm text-[var(--color-muted)] flex items-center gap-2.5">
                <Info className="h-4 w-4 text-[var(--color-primary)] shrink-0" strokeWidth={1.5} />
                <span>
                  ยังไม่พบสัญญาณ RSI Divergence ที่ผ่านเกณฑ์ 4 ชั้นในช่วง {bars.length} วันล่าสุด
                </span>
              </div>
            ) : (
              <div className="overflow-x-auto -mx-6 px-6">
                <table className="w-full min-w-[600px] border-collapse">
                  <thead>
                    <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                      <th className="rounded-l-2xl py-2.5 px-4 text-left font-medium">สัญญาณ</th>
                      <th className="py-2.5 px-4 text-left font-medium">Pivot 1 → Pivot 2</th>
                      <th className="py-2.5 px-4 text-left font-medium">วันยืนยัน (+lbR)</th>
                      <th className="py-2.5 px-4 text-right font-medium">ราคา Pivot (Raw)</th>
                      <th className="rounded-r-2xl py-2.5 px-4 text-right font-medium">Wilder RSI</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...divergences]
                      .reverse()
                      .slice(0, 6)
                      .map((d) => (
                        <tr
                          key={d.id}
                          className="border-b border-[var(--color-hairline)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] ui-transition"
                        >
                          <td className="py-3 px-4">
                            <StateSignalPill
                              signal={
                                d.type === 'regular_bull'
                                  ? 'WATCHING_BULL_DIV'
                                  : d.type === 'hidden_bull'
                                    ? 'DIP_WATCHING'
                                    : 'BEAR_CAUTION'
                              }
                            />
                          </td>
                          <td className="py-3 px-4 type-mono-sm text-[var(--color-muted)]">
                            {d.pivot1Time} → {d.pivot2Time} ({d.barsBetween}d)
                          </td>
                          <td className="py-3 px-4 type-mono-sm text-[var(--color-ink)]">
                            {d.confirmTime}
                          </td>
                          <td className="py-3 px-4 text-right type-mono-sm text-[var(--color-ink)]">
                            {formatPrice(d.pivot1RawPrice, stock.currency)} →{' '}
                            {formatPrice(d.pivot2RawPrice, stock.currency)}
                          </td>
                          <td className="py-3 px-4 text-right type-mono-sm text-[var(--color-primary)]">
                            {formatNumber(d.pivot1Rsi, 1)} → {formatNumber(d.pivot2Rsi, 1)}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Right 4 cols: ATR Position Sizing Calculator */}
        <div className="lg:col-span-4 space-y-6">
          <div className="card-primary space-y-5">
            <div>
              <h2 className="type-headline-md text-[var(--color-ink)]">
                ATR Position Sizing Calculator
              </h2>
              <p className="type-body-sm text-[var(--color-muted)]">
                Tick Size ตลท. 16 พ.ย. 2569 · Board Lot {calc.boardLot} · รวมค่าคอมไป-กลับ
              </p>
            </div>

            {stock.bearDivCaution && (
              <div className="rounded-[20px] bg-[var(--zone-orange-tint)] px-4 py-3 type-body-sm text-[var(--zone-orange-on-tint)] flex items-start gap-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" strokeWidth={1.5} />
                <span>
                  <strong>BEAR_CAUTION (งดเพิ่มไม้):</strong> กระชับ Trailing Stop เป็น{' '}
                  <span className="type-mono-sm">{settings.atrCautionMultiplier}× ATR</span>{' '}
                  และล็อกการเพิ่มขนาดไม้
                </span>
              </div>
            )}

            {/* Hero Output Summary Card (Deep Ink -> Cobalt, 28px radius, zero shadow) */}
            <div className="hero-gradient rounded-[28px] p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <span className="type-label-md text-white/80">จำนวนหุ้นที่แนะนำ</span>
                <span className="rounded-full bg-white/15 px-2.5 py-0.5 type-label-md text-white">
                  {mkt === 'US' ? 'Lot 1 Share' : `Board Lot ${calc.boardLot}`}
                </span>
              </div>

              <div className="flex items-baseline gap-2">
                <span className="type-display-lg text-white tabular-nums">
                  {formatInteger(calc.shares)}
                </span>
                <span className="type-body-md text-white/80">หุ้น</span>
              </div>

              {calc.cappedByMaxPosition && calc.shares > 0 && (
                <div className="rounded-full bg-white/15 px-3 py-1 type-label-md text-white inline-block">
                  จำกัดด้วยเพดาน Max Position {maxPosPct}%
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 pt-3 border-t border-white/15">
                <div>
                  <p className="type-label-md text-white/70">มูลค่าไม้ซื้อ</p>
                  <p className="type-mono-md text-white mt-0.5">
                    {formatCurrencyAmount(calc.positionValue, stock.currency)}
                  </p>
                  <p className="type-mono-sm text-white/75">
                    {calc.portfolioWeightPct.toFixed(1)}% ของพอร์ต
                  </p>
                </div>
                <div>
                  <p className="type-label-md text-white/70">เสี่ยงสุทธิ (รวมค่าคอม)</p>
                  <p className="type-mono-md text-white mt-0.5">
                    {formatCurrencyAmount(calc.totalRiskWithFees, stock.currency)}
                  </p>
                  <p className="type-mono-sm text-white/75">
                    {calc.actualRiskPct.toFixed(2)}% (Stop -{calc.stopDistancePct.toFixed(2)}%)
                  </p>
                </div>
              </div>
            </div>

            {/* Inputs */}
            <div className="space-y-3.5">
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1">
                  เงินทุนพอร์ต {mkt} ({stock.currency})
                </label>
                <input
                  type="number"
                  min={0}
                  step={mkt === 'SET' ? 50000 : 1000}
                  value={capital}
                  onChange={(e) => setCapital(e.target.value)}
                  className="cobalt-input h-11 w-full px-4 type-mono-md"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block type-label-md text-[var(--color-muted)] mb-1">
                    ราคาเข้าซื้อ (Raw)
                  </label>
                  <input
                    type="number"
                    min={0.01}
                    step={calc.entryTick}
                    value={entryPrice}
                    onChange={(e) => setEntryPrice(e.target.value)}
                    className="cobalt-input h-11 w-full px-4 type-mono-md"
                  />
                </div>
                <div>
                  <label className="block type-label-md text-[var(--color-muted)] mb-1">
                    Risk / ไม้ (%)
                  </label>
                  <input
                    type="number"
                    min={0.25}
                    max={5}
                    step={0.25}
                    value={riskPct}
                    onChange={(e) => setRiskPct(e.target.value)}
                    className="cobalt-input h-11 w-full px-4 type-mono-md"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="type-label-md text-[var(--color-muted)]">
                    Stop Loss ({stock.currency})
                  </label>
                  <span className="type-mono-sm text-[var(--color-primary)]">
                    Floored: {formatPrice(calc.stopLoss, stock.currency)} (T {calc.stopTick})
                  </span>
                </div>
                <input
                  type="number"
                  min={0.01}
                  step={calc.stopTick}
                  value={stopLossPrice}
                  onChange={(e) => setStopLossPrice(e.target.value)}
                  className="cobalt-input h-11 w-full px-4 type-mono-md"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {[1.25, 1.5, 2.0, 2.5].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => applyStopPreset(m)}
                      className="rounded-full bg-[var(--color-surface-subtle)] px-3 py-1 type-mono-sm text-[var(--color-ink)] hover:bg-[var(--color-primary-tint)] hover:text-[var(--color-on-primary-tint)] cursor-pointer ui-transition"
                    >
                      {m}× ATR
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => applyStopPreset('ema26')}
                    className="rounded-full bg-[var(--color-surface-subtle)] px-3 py-1 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-primary-tint)] hover:text-[var(--color-on-primary-tint)] cursor-pointer ui-transition"
                  >
                    EMA 26
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block type-label-md text-[var(--color-muted)] mb-1">
                    Max Position (%)
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={100}
                    step={5}
                    value={maxPosPct}
                    onChange={(e) => setMaxPosPct(e.target.value)}
                    className="cobalt-input h-11 w-full px-4 type-mono-md"
                  />
                </div>
                <div>
                  <label className="block type-label-md text-[var(--color-muted)] mb-1">
                    ค่าคอมต่อขา (%) {mkt === 'SET' ? '+VAT' : ''}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={2}
                    step={0.01}
                    value={commissionPct}
                    onChange={(e) => setCommissionPct(e.target.value)}
                    className="cobalt-input h-11 w-full px-4 type-mono-md"
                  />
                </div>
              </div>

              {!calc.isValid && (
                <div className="rounded-[16px] bg-[var(--zone-red-tint)] px-4 py-2.5 type-body-sm text-[var(--zone-red-on-tint)]">
                  ราคา Stop Loss ต้องต่ำกว่าราคาเข้าซื้อ
                </div>
              )}

              {/* Round-Trip Fee & R-Multiple Breakdown */}
              <div className="rounded-[20px] bg-[var(--color-surface-subtle)] p-4 space-y-2">
                <p className="type-label-md text-[var(--color-muted)]">
                  สรุปค่าธรรมเนียมไป-กลับ &amp; เป้าหมาย R-Multiple
                </p>
                <div className="flex items-center justify-between type-body-sm">
                  <span className="text-[var(--color-muted)]">ค่าธรรมเนียมไป-กลับ (Buy+Sell)</span>
                  <span className="type-mono-md text-[var(--color-ink)]">
                    {formatPrice(calc.roundTripFeeAmount, stock.currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between type-body-sm">
                  <span className="text-[var(--color-muted)]">จุดคุ้มทุน (Break-Even)</span>
                  <span className="type-mono-md text-[var(--color-ink)]">
                    {formatPrice(calc.breakEvenPrice, stock.currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between type-body-sm pt-1 border-t border-[var(--color-hairline)]">
                  <span className="text-[var(--color-muted)]">
                    เป้า 2R ({formatPrice(calc.target2R, stock.currency)})
                  </span>
                  <span className="type-mono-md text-[var(--color-positive)]">
                    +{formatCurrencyAmount(calc.netProfit2R, stock.currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between type-body-sm">
                  <span className="text-[var(--color-muted)]">
                    เป้า 3R ({formatPrice(calc.target3R, stock.currency)})
                  </span>
                  <span className="type-mono-md text-[var(--color-primary)]">
                    +{formatCurrencyAmount(calc.netProfit3R, stock.currency)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
