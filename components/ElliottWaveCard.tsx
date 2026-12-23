'use client';

import React from 'react';
import { AlertCircle, Check, Compass, Info } from 'lucide-react';
import {
  ELLIOTT_DEGREE_CONFIGS,
  type ElliottWaveResult,
} from '@/lib/elliott-wave';
import { formatPrice } from '@/lib/format';

function formatEwPrice(
  value: number,
  currency: 'THB' | 'USD',
  isCrypto: boolean,
): string {
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (!isCrypto) return formatPrice(value, currency);
  const maxDigits = value >= 100 ? 2 : value >= 1 ? 4 : 8;
  return `$${value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDigits,
  })}`;
}

function getPatternBadgeLabel(result: ElliottWaveResult): string {
  if (result.status === 'LOW_HIST') return 'LOW_HIST';
  if (result.status === 'NO_CLEAR_PATTERN') return 'No Clear Count';
  switch (result.patternType) {
    case 'IMPULSE':
      return result.direction === 'BULLISH'
        ? 'Impulse 1–5 · Bullish'
        : 'Impulse 1–5 · Bearish';
    case 'CORRECTIVE':
      return result.direction === 'BULLISH'
        ? 'Corrective A–B–C · Rebound'
        : 'Corrective A–B–C · Pullback';
    case 'IMPULSE_WITH_CORRECTION':
      return 'Impulse 1–5 + A–B–C';
    default:
      return 'Study Structure';
  }
}

export function ElliottWaveCard({
  result,
  currency,
  isCrypto,
  logScaleApplied,
}: {
  result: ElliottWaveResult;
  currency: 'THB' | 'USD';
  isCrypto: boolean;
  logScaleApplied: boolean;
}) {
  const degreeCfg = ELLIOTT_DEGREE_CONFIGS[result.degree];

  return (
    <section
      aria-label="Elliott Wave Study Panel"
      className="rounded-[24px] border border-[var(--color-outline)] bg-[var(--color-surface-subtle)] p-5 space-y-4"
    >
      {/* Header + Warning Pills */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[var(--color-ink)] type-title-md">
              <Compass
                className="h-4 w-4 text-[var(--color-primary)]"
                strokeWidth={1.75}
              />
              Elliott Wave Study ({degreeCfg.label})
            </span>
            <span className="inline-flex items-center rounded-full border border-[var(--color-primary)] bg-[var(--color-primary-tint)] px-2.5 py-0.5 type-label-md text-[var(--color-on-primary-tint)]">
              {logScaleApplied ? 'Log Scale' : 'Linear Fallback'}
            </span>
            <span className="inline-flex items-center rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-2.5 py-0.5 type-label-md text-[var(--color-muted)]">
              {getPatternBadgeLabel(result)}
            </span>
          </div>
          <p className="type-body-sm text-[var(--color-muted)]">
            {result.summaryTh}
          </p>
        </div>

        {/* Mandatory Study-Only Warning Badges */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-2.5 py-0.5 type-label-md text-[var(--color-ink)]">
            Auto-Count
          </span>
          <span className="inline-flex items-center rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-2.5 py-0.5 type-label-md text-[var(--color-ink)]">
            Repaint Possible
          </span>
          <span className="inline-flex items-center rounded-full border border-[var(--color-primary)] bg-[var(--color-primary-tint)] px-2.5 py-0.5 type-label-md text-[var(--color-on-primary-tint)]">
            Study Only
          </span>
        </div>
      </div>

      {/* LOW_HIST Guard State */}
      {result.status === 'LOW_HIST' ? (
        <div className="rounded-[18px] border border-[var(--color-outline)] bg-[var(--color-surface)] p-4 flex items-start gap-3">
          <AlertCircle
            className="h-4 w-4 text-[var(--color-primary)] shrink-0 mt-0.5"
            strokeWidth={1.75}
          />
          <div className="space-y-1">
            <p className="type-label-lg text-[var(--color-ink)]">
              LOW_HIST · ข้อมูลประวัติไม่เพียงพอ ({result.validBarsCount} / 250 แท่ง)
            </p>
            <p className="type-body-sm text-[var(--color-muted)]">
              {result.lowConfidenceReason ??
                'ต้องมีข้อมูลราคาปิดอย่างน้อย 250 แท่งเพื่อประเมินโครงสร้างคลื่นใน Log Scale'}
            </p>
          </div>
        </div>
      ) : (
        <>
          {/* Low Confidence Warning (250-499 bars on Intermediate) */}
          {result.lowConfidence && result.lowConfidenceReason && (
            <div className="rounded-[18px] border border-[var(--color-outline)] bg-[var(--color-surface)] px-4 py-2.5 flex items-center gap-2.5 type-body-sm text-[var(--color-muted)]">
              <Info
                className="h-4 w-4 text-[var(--color-primary)] shrink-0"
                strokeWidth={1.75}
              />
              <span>
                <strong className="text-[var(--color-ink)]">Low Confidence:</strong>{' '}
                {result.lowConfidenceReason}
              </span>
            </div>
          )}

          {/* 4-Column Study Metrics Grid */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {/* Tile 1: Current Wave */}
            <div className="rounded-[18px] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-3.5 space-y-1">
              <p className="type-label-md text-[var(--color-muted)]">
                คลื่นปัจจุบัน (Current Wave)
              </p>
              <p className="type-title-md text-[var(--color-ink)]">
                {result.currentWave}
              </p>
              <p className="type-mono-sm text-[var(--color-muted)]">
                {result.labeledWaves.length > 0
                  ? `Labels: ${result.labeledWaves.map((w) => (w.isDeveloping ? `(${w.label})` : w.label)).join(' → ')}`
                  : `Pivots: ${result.pivots.length} จุด`}
              </p>
            </div>

            {/* Tile 2: Fibonacci Guidelines Score */}
            <div className="rounded-[18px] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-3.5 space-y-1">
              <p className="type-label-md text-[var(--color-muted)]">
                Fib Guidelines Score (Log)
              </p>
              <p className="type-title-md text-[var(--color-ink)] tabular-nums">
                {result.status === 'OK' ? `${result.fibScore} / 100` : '—'}
              </p>
              <p className="type-mono-sm text-[var(--color-muted)]">
                วัดจาก |ln(P_end / P_start)|
              </p>
            </div>

            {/* Tile 3: Log-Space Invalidation */}
            <div className="rounded-[18px] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-3.5 space-y-1">
              <p className="type-label-md text-[var(--color-muted)]">
                แนว Invalidation (Log Space)
              </p>
              <p className="type-title-md text-[var(--color-ink)] tabular-nums">
                {result.invalidation.price !== null
                  ? formatEwPrice(result.invalidation.price, currency, isCrypto)
                  : '—'}
              </p>
              <p className="type-mono-sm text-[var(--color-muted)]">
                {result.invalidation.upperCapPrice !== null
                  ? `W5 Cap: ${formatEwPrice(result.invalidation.upperCapPrice, currency, isCrypto)}`
                  : result.invalidation.reasonTh}
              </p>
            </div>

            {/* Tile 4: Adaptive Threshold & Study Reference Zone */}
            <div className="rounded-[18px] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-3.5 space-y-1">
              <p className="type-label-md text-[var(--color-muted)]">
                {result.projectionZone
                  ? result.projectionZone.label
                  : `ZigZag Threshold (${degreeCfg.label})`}
              </p>
              <p className="type-title-md text-[var(--color-ink)] tabular-nums">
                {result.projectionZone
                  ? `${formatEwPrice(result.projectionZone.minPrice, currency, isCrypto)} – ${formatEwPrice(result.projectionZone.maxPrice, currency, isCrypto)}`
                  : `≥ ${result.thresholds.latestThresholdPct.toFixed(1)}%`}
              </p>
              <p className="type-mono-sm text-[var(--color-muted)]">
                logATR14×{result.thresholds.atrMultiplier} · min {result.thresholds.minPct}% (ปัจจุบัน{' '}
                {result.thresholds.latestThresholdPct.toFixed(1)}%)
              </p>
            </div>
          </div>

          {/* Hard Rules & Fib Ratios Strip */}
          {result.status === 'OK' && (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {result.hardRules.length > 0 && (
                <div className="rounded-[18px] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-3.5 space-y-2">
                  <p className="type-label-md text-[var(--color-muted)]">
                    Hard Rules Verification (Log Space)
                  </p>
                  <div className="space-y-1.5">
                    {result.hardRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="flex items-start justify-between gap-2 type-body-sm"
                      >
                        <span className="inline-flex items-center gap-1.5 text-[var(--color-ink)]">
                          <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--color-primary-tint)] text-[var(--color-on-primary-tint)] shrink-0">
                            <Check className="h-3 w-3" strokeWidth={2.25} />
                          </span>
                          <span>{rule.name}</span>
                        </span>
                        <span className="type-mono-sm text-[var(--color-muted)] text-right">
                          {rule.detail}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {result.fibRatios.length > 0 && (
                <div className="rounded-[18px] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-3.5 space-y-2">
                  <p className="type-label-md text-[var(--color-muted)]">
                    สัดส่วน Fibonacci รายขา (Log Ratio)
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {result.fibRatios.map((r) => (
                      <div
                        key={r.label}
                        className="rounded-[12px] bg-[var(--color-surface-subtle)] px-3 py-2 flex items-center justify-between gap-2"
                      >
                        <div>
                          <p className="type-mono-sm text-[var(--color-ink)]">{r.label}</p>
                          <p className="text-[11px] text-[var(--color-muted)]">
                            Ideal {r.ideal}
                          </p>
                        </div>
                        <span className="type-mono-md text-[var(--color-primary)] tabular-nums">
                          {r.actual.toFixed(2)}×
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Study-Only Disclaimer Footer */}
      <p className="type-body-sm text-[var(--color-muted)] pt-2 border-t border-[var(--color-hairline)]">
        <strong className="text-[var(--color-ink)]">หมายเหตุ (Study Only):</strong>{' '}
        ระบบนับคลื่นอัตโนมัติ (Auto-Count) บนแกน Logarithmic เพื่อการศึกษาโครงสร้างราคาเท่านั้น ไม่ใช่สัญญาณซื้อขาย ไม่กระทบระบบ CDC ActionZone / Entry Gate / Position Sizing และคลื่นขาที่กำลังก่อตัวในวงเล็บ <span className="type-mono-sm">(x)</span> อาจเปลี่ยนแปลงเมื่อมีแท่งราคาใหม่ (Repaint Possible)
      </p>
    </section>
  );
}
