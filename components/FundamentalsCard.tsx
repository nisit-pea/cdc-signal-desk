'use client';

import React, { useState } from 'react';
import { Building2, ChevronDown, ChevronUp, Info } from 'lucide-react';
import type { SymbolFundamentals, WatchlistMarket } from '@/lib/types';

function currencyPrefix(code: string | null | undefined): string {
  const c = (code ?? 'USD').trim().toUpperCase();
  switch (c) {
    case 'THB':
      return '฿';
    case 'USD':
      return '$';
    case 'TWD':
      return 'NT$';
    case 'KRW':
      return '₩';
    case 'JPY':
      return '¥';
    case 'EUR':
      return '€';
    case 'GBP':
      return '£';
    case 'HKD':
      return 'HK$';
    case 'CNY':
    case 'RMB':
      return 'CN¥';
    default:
      return `${c} `;
  }
}

export function formatCompactMoneyByCurrency(
  val: number | null | undefined,
  currencyCode: string | null | undefined,
): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  const sym = currencyPrefix(currencyCode);

  if (abs >= 1e12) return `${sign}${sym}${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}${sym}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${sym}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${sym}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${sym}${abs.toFixed(2)}`;
}

function fmtMultiple(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val.toFixed(2)}×`;
}

function fmtPct(val: number | null | undefined, signed = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const pct = val * 100;
  const sign = signed && pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

function MetricRow({
  label,
  value,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  tone?: 'neutral' | 'positive' | 'negative';
}) {
  const valueColor =
    value === '—' || tone === 'neutral'
      ? 'var(--color-ink)'
      : tone === 'positive'
        ? 'var(--color-positive)'
        : 'var(--color-negative)';

  return (
    <div className="flex items-center justify-between gap-2 py-1.5 border-b border-[var(--color-hairline)] last:border-b-0">
      <span className="type-body-sm text-[var(--color-muted)]">{label}</span>
      <span className="type-mono-sm tabular-nums text-right" style={{ color: valueColor }}>
        {value}
      </span>
    </div>
  );
}

export function FundamentalsCard({
  market,
  fundamentals,
}: {
  market: WatchlistMarket;
  fundamentals: SymbolFundamentals | null;
}) {
  // Default Collapsed so Stock Detail stays concise
  const [expanded, setExpanded] = useState(false);

  // Strictly SET & US equities only — auto-hide for GOLD, CRYPTO, INDEX
  if (market !== 'SET' && market !== 'US') {
    return null;
  }

  const hasData = fundamentals !== null && fundamentals.fetchStatus !== 'EMPTY';
  const priceCcy = fundamentals?.priceCurrency || (market === 'SET' ? 'THB' : 'USD');
  const finCcy = fundamentals?.financialCurrency || priceCcy;
  const isDifferentCurrency = hasData && priceCcy !== finCcy;

  // Build compact Quality Snapshot Badges for the collapsed header
  const snapshotBadges: Array<{
    key: string;
    label: string;
    tint: string;
    onTint: string;
  }> = [];

  if (hasData && fundamentals) {
    if (fundamentals.totalCash !== null && fundamentals.totalDebt !== null) {
      const isNetCash = fundamentals.totalCash >= fundamentals.totalDebt;
      snapshotBadges.push({
        key: 'net-cash',
        label: isNetCash ? 'Net Cash' : 'Net Debt',
        tint: isNetCash ? 'var(--color-primary-tint)' : 'var(--color-surface-subtle)',
        onTint: isNetCash ? 'var(--color-on-primary-tint)' : 'var(--color-muted)',
      });
    }

    if (fundamentals.freeCashFlow !== null) {
      const isFcfPos = fundamentals.freeCashFlow > 0;
      snapshotBadges.push({
        key: 'fcf',
        label: isFcfPos ? 'FCF+' : 'FCF−',
        tint: isFcfPos ? 'var(--zone-green-tint)' : 'var(--zone-orange-tint)',
        onTint: isFcfPos ? 'var(--zone-green-on-tint)' : 'var(--zone-orange-on-tint)',
      });
    }

    if (fundamentals.roe !== null) {
      const roePct = fundamentals.roe * 100;
      snapshotBadges.push({
        key: 'roe',
        label: `ROE ${roePct.toFixed(1)}%`,
        tint: 'var(--color-surface-subtle)',
        onTint: 'var(--color-ink)',
      });
    }

    if (fundamentals.revenueGrowthYoy !== null) {
      const revPct = fundamentals.revenueGrowthYoy * 100;
      const isPos = revPct >= 0;
      snapshotBadges.push({
        key: 'rev',
        label: `Rev ${isPos ? '+' : ''}${revPct.toFixed(1)}%`,
        tint: isPos ? 'var(--zone-green-tint)' : 'var(--zone-red-tint)',
        onTint: isPos ? 'var(--zone-green-on-tint)' : 'var(--zone-red-on-tint)',
      });
    }
  }

  return (
    <section aria-label="Fundamental Highlights" className="card-primary space-y-4">
      {/* Collapsible Header */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full text-left flex flex-wrap items-center justify-between gap-3 cursor-pointer group"
      >
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Building2
              className="h-4 w-4 text-[var(--color-primary)] shrink-0"
              strokeWidth={1.75}
            />
            <h2 className="type-headline-md text-[var(--color-ink)] group-hover:text-[var(--color-primary)] ui-transition">
              Fundamental Highlights
            </h2>
            <span className="inline-flex items-center rounded-full border border-[var(--color-primary)] bg-[var(--color-primary-tint)] px-2.5 py-0.5 type-label-md text-[var(--color-on-primary-tint)]">
              Info Only
            </span>
            {isDifferentCurrency && (
              <span className="inline-flex items-center rounded-full border border-[var(--color-outline)] bg-[var(--color-surface-subtle)] px-2.5 py-0.5 type-mono-sm text-[var(--color-ink)]">
                {priceCcy} / {finCcy}
              </span>
            )}
          </div>

          {/* Quality Snapshot Badges */}
          <div className="flex flex-wrap items-center gap-1.5">
            {snapshotBadges.length > 0 ? (
              snapshotBadges.map((b) => (
                <span
                  key={b.key}
                  className="inline-flex items-center rounded-full px-2.5 py-0.5 type-mono-sm"
                  style={{ backgroundColor: b.tint, color: b.onTint }}
                >
                  {b.label}
                </span>
              ))
            ) : (
              <span className="type-body-sm text-[var(--color-muted)]">
                Valuation Measures &amp; Financial Highlights (4 แกนคุณภาพ)
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-center">
          {fundamentals?.updatedAt && (
            <span className="type-mono-sm text-[var(--color-muted)]">
              อัปเดต {fundamentals.updatedAt}
            </span>
          )}
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface-subtle)] px-3 py-1 type-label-md text-[var(--color-ink)] group-hover:border-[var(--color-primary)] ui-transition">
            <span>{expanded ? 'พับเก็บ' : 'ดูรายละเอียด'}</span>
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5" strokeWidth={2} />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
            )}
          </span>
        </div>
      </button>

      {/* Expanded Body */}
      {expanded && (
        <div className="space-y-4 pt-3 border-t border-[var(--color-hairline)]">
          {!hasData || !fundamentals ? (
            <div className="rounded-[20px] bg-[var(--color-surface-subtle)] p-4 flex items-center gap-2.5 type-body-sm text-[var(--color-muted)]">
              <Info className="h-4 w-4 text-[var(--color-primary)] shrink-0" strokeWidth={1.75} />
              <span>
                ยังไม่มีข้อมูล Fundamental สำหรับสินทรัพย์นี้ในฐานข้อมูล (อาจเป็นหุ้น IPO ใหม่ หรือรอการซิงก์รอบถัดไป)
              </span>
            </div>
          ) : (
            <>
              {/* Currency & Reporting Period Context Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[16px] bg-[var(--color-surface-subtle)] px-4 py-2.5 type-mono-sm text-[var(--color-muted)]">
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    ราคาตลาด: <strong className="text-[var(--color-ink)]">{priceCcy}</strong>
                  </span>
                  <span>·</span>
                  <span>
                    งบการเงิน: <strong className="text-[var(--color-ink)]">{finCcy}</strong>
                  </span>
                  {isDifferentCurrency && (
                    <span className="rounded-full bg-[var(--color-primary-tint)] px-2.5 py-0.5 text-[11px] text-[var(--color-on-primary-tint)]">
                      ADR: Market Cap เป็น {priceCcy} · งบกระแสเงินสด/หนี้เป็น {finCcy}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {fundamentals.mostRecentQuarter && (
                    <span>ไตรมาสล่าสุด: {fundamentals.mostRecentQuarter}</span>
                  )}
                  {fundamentals.fiscalYearEnd && (
                    <>
                      <span>·</span>
                      <span>ปิดปีบัญชี: {fundamentals.fiscalYearEnd}</span>
                    </>
                  )}
                </div>
              </div>

              {/* 4 Quality Pillar Grid (All 19 Fields) */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {/* Pillar 1: Valuation (6 fields) */}
                <div className="rounded-[20px] border border-[var(--color-hairline)] bg-[var(--color-surface-subtle)] p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="type-label-lg text-[var(--color-ink)]">Valuation</h3>
                    <span className="type-mono-sm text-[var(--color-muted)]">{priceCcy}</span>
                  </div>
                  <div>
                    <MetricRow
                      label={`Market Cap (${priceCcy})`}
                      value={formatCompactMoneyByCurrency(fundamentals.marketCap, priceCcy)}
                    />
                    <MetricRow label="Trailing P/E" value={fmtMultiple(fundamentals.trailingPe)} />
                    <MetricRow label="Forward P/E" value={fmtMultiple(fundamentals.forwardPe)} />
                    <MetricRow label="Price / Book (P/B)" value={fmtMultiple(fundamentals.priceToBook)} />
                    <MetricRow label="EV / EBITDA" value={fmtMultiple(fundamentals.evToEbitda)} />
                    <MetricRow label="EV / Revenue" value={fmtMultiple(fundamentals.evToRevenue)} />
                  </div>
                </div>

                {/* Pillar 2 & 3 stacked on right column: Profitability (4) + Growth (2) */}
                <div className="space-y-4">
                  <div className="rounded-[20px] border border-[var(--color-hairline)] bg-[var(--color-surface-subtle)] p-4 space-y-2">
                    <h3 className="type-label-lg text-[var(--color-ink)]">Profitability</h3>
                    <div>
                      <MetricRow
                        label="Operating Margin"
                        value={fmtPct(fundamentals.operatingMargin)}
                        tone={
                          fundamentals.operatingMargin !== null
                            ? fundamentals.operatingMargin >= 0
                              ? 'positive'
                              : 'negative'
                            : 'neutral'
                        }
                      />
                      <MetricRow
                        label="Profit Margin"
                        value={fmtPct(fundamentals.profitMargin)}
                        tone={
                          fundamentals.profitMargin !== null
                            ? fundamentals.profitMargin >= 0
                              ? 'positive'
                              : 'negative'
                            : 'neutral'
                        }
                      />
                      <MetricRow
                        label="Return on Equity (ROE)"
                        value={fmtPct(fundamentals.roe)}
                        tone={
                          fundamentals.roe !== null
                            ? fundamentals.roe >= 0
                              ? 'positive'
                              : 'negative'
                            : 'neutral'
                        }
                      />
                      <MetricRow
                        label="Return on Assets (ROA)"
                        value={fmtPct(fundamentals.roa)}
                      />
                    </div>
                  </div>

                  <div className="rounded-[20px] border border-[var(--color-hairline)] bg-[var(--color-surface-subtle)] p-4 space-y-2">
                    <h3 className="type-label-lg text-[var(--color-ink)]">Growth (YoY)</h3>
                    <div>
                      <MetricRow
                        label="Revenue Growth (YoY)"
                        value={fmtPct(fundamentals.revenueGrowthYoy, true)}
                        tone={
                          fundamentals.revenueGrowthYoy !== null
                            ? fundamentals.revenueGrowthYoy >= 0
                              ? 'positive'
                              : 'negative'
                            : 'neutral'
                        }
                      />
                      <MetricRow
                        label="Earnings Growth (YoY)"
                        value={fmtPct(fundamentals.earningsGrowthYoy, true)}
                        tone={
                          fundamentals.earningsGrowthYoy !== null
                            ? fundamentals.earningsGrowthYoy >= 0
                              ? 'positive'
                              : 'negative'
                            : 'neutral'
                        }
                      />
                    </div>
                  </div>
                </div>

                {/* Pillar 4: Financial Health & Cash Flow (7 fields, spans full 2 cols cleanly) */}
                <div className="md:col-span-2 rounded-[20px] border border-[var(--color-hairline)] bg-[var(--color-surface-subtle)] p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="type-label-lg text-[var(--color-ink)]">
                      Financial Health &amp; Cash Flow
                    </h3>
                    <span className="type-mono-sm text-[var(--color-muted)]">
                      Cash/Debt/CF: {finCcy}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-x-6 md:grid-cols-2">
                    <div>
                      <MetricRow
                        label={`Total Cash (${finCcy})`}
                        value={formatCompactMoneyByCurrency(fundamentals.totalCash, finCcy)}
                      />
                      <MetricRow
                        label={`Total Debt (${finCcy})`}
                        value={formatCompactMoneyByCurrency(fundamentals.totalDebt, finCcy)}
                      />
                      <MetricRow
                        label="Debt / Equity (D/E)"
                        value={fmtMultiple(fundamentals.debtToEquity)}
                      />
                      <MetricRow
                        label="Current Ratio"
                        value={fmtMultiple(fundamentals.currentRatio)}
                      />
                    </div>
                    <div>
                      <MetricRow
                        label={`Operating Cash Flow (${finCcy})`}
                        value={formatCompactMoneyByCurrency(fundamentals.operatingCashFlow, finCcy)}
                        tone={
                          fundamentals.operatingCashFlow !== null
                            ? fundamentals.operatingCashFlow >= 0
                              ? 'positive'
                              : 'negative'
                            : 'neutral'
                        }
                      />
                      <MetricRow
                        label={`Free Cash Flow (${finCcy})`}
                        value={formatCompactMoneyByCurrency(fundamentals.freeCashFlow, finCcy)}
                        tone={
                          fundamentals.freeCashFlow !== null
                            ? fundamentals.freeCashFlow >= 0
                              ? 'positive'
                              : 'negative'
                            : 'neutral'
                        }
                      />
                      <MetricRow
                        label="Dividend Yield"
                        value={fmtPct(fundamentals.dividendYield)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* Mandatory Read-Only / Info-Only Footer Disclaimer */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--color-hairline)] type-body-sm text-[var(--color-muted)]">
            <span>
              <strong className="text-[var(--color-ink)]">
                Fundamental Info Only — ไม่ใช้เป็นเงื่อนไข Entry Gate / Paper Portfolio
              </strong>
            </span>
            <span className="type-mono-sm">
              แหล่งข้อมูล: Yahoo Finance (Smart TTL Cache)
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
