'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import { ElliottWaveCard } from '@/components/ElliottWaveCard';
import { useTheme } from '@/components/ThemeProvider';
import {
  ELLIOTT_DEGREE_STORAGE_KEY,
  analyzeElliottWave,
  hasInvalidLogPrices,
  type ElliottDegree,
  type ElliottWavePivot,
} from '@/lib/elliott-wave';
import { formatNumber, formatPrice } from '@/lib/format';
import type { DivergenceMarker, OHLCVBarPoint, WatchlistItemState } from '@/lib/types';
import { getZoneSolidColor } from '@/lib/zones';

type RangeBars = 60 | 120 | 240 | 500;

const CHART_THEME = {
  light: {
    background: '#FFFFFF',
    text: '#566065',
    grid: '#F1F4F7',
    border: '#E2E8F0',
    crosshairLine: '#CBD5E1',
    crosshairLabelBg: '#0A1317',
    ema12: '#0064E0',
    ema26: '#F97316',
    atrStop: '#DC2626',
    rsiLine: '#0064E0',
    rsi70_30: '#CBD5E1',
    rsi50: '#94A3B8',
    up: '#31A24C',
    down: '#DC2626',
    bullMarker: '#0064E0',
    hiddenBullMarker: '#EAB308',
    bearMarker: '#F97316',
    ewLine: '#475569',
    ewLineSubtle: '#94A3B8',
    ewImpulseMarker: '#1E3A8A',
    ewCorrectiveMarker: '#475569',
  },
  dark: {
    background: '#111C22',
    text: '#94A3B8',
    grid: '#1A2831',
    border: '#1F2F3A',
    crosshairLine: '#334857',
    crosshairLabelBg: '#1A73E8',
    ema12: '#3B82F6',
    ema26: '#F97316',
    atrStop: '#EF4444',
    rsiLine: '#3B82F6',
    rsi70_30: '#334857',
    rsi50: '#64748B',
    up: '#31A24C',
    down: '#EF4444',
    bullMarker: '#3B82F6',
    hiddenBullMarker: '#EAB308',
    bearMarker: '#F97316',
    ewLine: '#94A3B8',
    ewLineSubtle: '#64748B',
    ewImpulseMarker: '#93C5FD',
    ewCorrectiveMarker: '#CBD5E1',
  },
} as const;

export function StockChart({
  stock,
  bars,
  divergences,
  stopLossPrice,
  lbL,
  lbR,
}: {
  stock: WatchlistItemState;
  bars: OHLCVBarPoint[];
  divergences: DivergenceMarker[];
  stopLossPrice: number;
  lbL: number;
  lbR: number;
}) {
  const priceContainerRef = useRef<HTMLDivElement | null>(null);
  const rsiContainerRef = useRef<HTMLDivElement | null>(null);
  const priceChartRef = useRef<IChartApi | null>(null);
  const ewSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const ewMarkersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const prevPriceScaleModeRef = useRef<PriceScaleMode | null>(null);

  const { theme, mounted } = useTheme();
  const activeTheme = mounted ? theme : 'light';

  const [rangeBars, setRangeBars] = useState<RangeBars>(120);
  const [showEma, setShowEma] = useState(true);
  const [showStop, setShowStop] = useState(true);
  const [showEw, setShowEw] = useState(false);
  const [ewDegree, setEwDegree] = useState<ElliottDegree>('minor');
  const [chartInstanceTick, setChartInstanceTick] = useState(0);

  // Restore saved Elliott Wave degree from localStorage (SSR-safe)
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(ELLIOTT_DEGREE_STORAGE_KEY);
      if (saved === 'minor' || saved === 'intermediate') {
        setEwDegree(saved);
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const handleSelectEwDegree = (nextDegree: ElliottDegree) => {
    setEwDegree(nextDegree);
    try {
      window.localStorage.setItem(ELLIOTT_DEGREE_STORAGE_KEY, nextDegree);
    } catch {
      // Ignore storage access errors
    }
  };

  const visibleBars = useMemo(() => {
    const start = Math.max(0, bars.length - rangeBars);
    return bars.slice(start);
  }, [bars, rangeBars]);

  const firstVisibleTime = visibleBars[0]?.time ?? '';

  const canUseLogScale = useMemo(
    () => visibleBars.length > 0 && !hasInvalidLogPrices(visibleBars),
    [visibleBars],
  );

  // Compute Elliott Wave strictly in browser on FULL bars array (only when Study toggle is ON)
  const ewResult = useMemo(
    () => (showEw ? analyzeElliottWave(bars, ewDegree) : null),
    [showEw, bars, ewDegree],
  );

  useEffect(() => {
    const priceEl = priceContainerRef.current;
    const rsiEl = rsiContainerRef.current;
    if (!priceEl || !rsiEl || visibleBars.length === 0) return;

    const palette = CHART_THEME[activeTheme];

    const commonLayout = {
      background: { type: ColorType.Solid, color: palette.background },
      textColor: palette.text,
      fontFamily: "'Red Hat Mono', 'Noto Sans Thai', monospace",
      fontSize: 12,
    };

    const commonGrid = {
      vertLines: { color: palette.grid },
      horzLines: { color: palette.grid },
    };

    const priceChart = createChart(priceEl, {
      width: priceEl.clientWidth,
      height: 360,
      layout: commonLayout,
      grid: commonGrid,
      crosshair: {
        vertLine: {
          color: palette.crosshairLine,
          labelBackgroundColor: palette.crosshairLabelBg,
        },
        horzLine: {
          color: palette.crosshairLine,
          labelBackgroundColor: palette.crosshairLabelBg,
        },
      },
      rightPriceScale: {
        borderColor: palette.border,
        scaleMargins: { top: 0.1, bottom: 0.12 },
      },
      timeScale: {
        borderColor: palette.border,
        timeVisible: false,
        rightOffset: 6,
      },
    });

    const candleSeries = priceChart.addSeries(CandlestickSeries, {
      upColor: palette.up,
      downColor: palette.down,
      borderVisible: true,
      wickUpColor: palette.up,
      wickDownColor: palette.down,
    });

    candleSeries.setData(
      visibleBars.map((b) => {
        const zColor = getZoneSolidColor(b.cdcZone, activeTheme);
        return {
          time: b.time as Time,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          color: zColor,
          borderColor: zColor,
          wickColor: zColor,
        };
      }),
    );

    if (showEma) {
      const ema12Series = priceChart.addSeries(LineSeries, {
        color: palette.ema12,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        title: 'EMA 12',
      });
      ema12Series.setData(
        visibleBars.map((b) => {
          if (b.ema12 === null) return { time: b.time as Time };
          const ratio = b.adjClose > 0 ? b.close / b.adjClose : 1;
          return { time: b.time as Time, value: Number((b.ema12 * ratio).toFixed(2)) };
        }),
      );

      const ema26Series = priceChart.addSeries(LineSeries, {
        color: palette.ema26,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        title: 'EMA 26',
      });
      ema26Series.setData(
        visibleBars.map((b) => {
          if (b.ema26 === null) return { time: b.time as Time };
          const ratio = b.adjClose > 0 ? b.close / b.adjClose : 1;
          return { time: b.time as Time, value: Number((b.ema26 * ratio).toFixed(2)) };
        }),
      );
    }

    if (showStop && stopLossPrice > 0) {
      candleSeries.createPriceLine({
        price: Number(stopLossPrice.toFixed(2)),
        color: palette.atrStop,
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'ATR Stop',
      });
    }

    const priceMarkers: SeriesMarker<Time>[] = [];
    for (const b of visibleBars) {
      if (b.isFirstGreen) {
        priceMarkers.push({
          time: b.time as Time,
          position: 'belowBar',
          color: palette.up,
          shape: 'arrowUp',
          text: '1st Green',
        });
      } else if (b.isFirstRed) {
        priceMarkers.push({
          time: b.time as Time,
          position: 'aboveBar',
          color: palette.down,
          shape: 'arrowDown',
          text: '1st Red',
        });
      }
    }

    for (const d of divergences) {
      if (d.confirmTime < firstVisibleTime) continue;
      priceMarkers.push({
        time: d.confirmTime as Time,
        position: d.type === 'regular_bear' ? 'aboveBar' : 'belowBar',
        color:
          d.type === 'regular_bull'
            ? palette.bullMarker
            : d.type === 'hidden_bull'
              ? palette.hiddenBullMarker
              : palette.bearMarker,
        shape: 'circle',
        text:
          d.type === 'regular_bull'
            ? 'Bull Div'
            : d.type === 'hidden_bull'
              ? 'Hidden Bull'
              : 'Bear Div',
      });
    }
    priceMarkers.sort((a, b) => String(a.time).localeCompare(String(b.time)));
    createSeriesMarkers(candleSeries, priceMarkers);

    // Synchronized Wilder's RSI(14) Sub-Panel
    const rsiChart = createChart(rsiEl, {
      width: rsiEl.clientWidth,
      height: 155,
      layout: commonLayout,
      grid: commonGrid,
      crosshair: {
        vertLine: {
          color: palette.crosshairLine,
          labelBackgroundColor: palette.crosshairLabelBg,
        },
        horzLine: {
          color: palette.crosshairLine,
          labelBackgroundColor: palette.crosshairLabelBg,
        },
      },
      rightPriceScale: {
        borderColor: palette.border,
        scaleMargins: { top: 0.14, bottom: 0.14 },
      },
      timeScale: {
        borderColor: palette.border,
        timeVisible: false,
        rightOffset: 6,
      },
    });

    const rsiSeries = rsiChart.addSeries(LineSeries, {
      color: palette.rsiLine,
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
      title: 'RSI(14)',
    });
    rsiSeries.setData(
      visibleBars.map((b) =>
        b.rsi14 !== null
          ? { time: b.time as Time, value: Number(b.rsi14.toFixed(2)) }
          : { time: b.time as Time },
      ),
    );

    for (const [level, style, color] of [
      [70, LineStyle.Dashed, palette.rsi70_30],
      [50, LineStyle.Dotted, palette.rsi50],
      [30, LineStyle.Dashed, palette.rsi70_30],
    ] as const) {
      rsiSeries.createPriceLine({
        price: level,
        color,
        lineWidth: 1,
        lineStyle: style,
        axisLabelVisible: true,
        title: String(level),
      });
    }

    // Align RSI divergence markers strictly on `confirmTime` (same bar as priceMarkers)
    const rsiMarkers: SeriesMarker<Time>[] = [];
    for (const d of divergences) {
      if (d.confirmTime < firstVisibleTime) continue;
      rsiMarkers.push({
        time: d.confirmTime as Time,
        position: d.type === 'regular_bear' ? 'aboveBar' : 'belowBar',
        color:
          d.type === 'regular_bull'
            ? palette.bullMarker
            : d.type === 'hidden_bull'
              ? palette.hiddenBullMarker
              : palette.bearMarker,
        shape: 'circle',
        text:
          d.type === 'regular_bull'
            ? 'Bull'
            : d.type === 'hidden_bull'
              ? 'HBull'
              : 'Bear',
      });
    }
    rsiMarkers.sort((a, b) => String(a.time).localeCompare(String(b.time)));
    createSeriesMarkers(rsiSeries, rsiMarkers);

    // O(1) lookup maps for bidirectional vertical crosshair synchronization
    const closeByTime = new Map<string, number>();
    const rsiByTime = new Map<string, number>();
    for (const b of visibleBars) {
      closeByTime.set(b.time, b.close);
      if (b.rsi14 !== null) {
        rsiByTime.set(b.time, Number(b.rsi14.toFixed(2)));
      }
    }

    let syncingRange = false;
    priceChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncingRange || !range) return;
      syncingRange = true;
      rsiChart.timeScale().setVisibleLogicalRange(range);
      syncingRange = false;
    });
    rsiChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (syncingRange || !range) return;
      syncingRange = true;
      priceChart.timeScale().setVisibleLogicalRange(range);
      syncingRange = false;
    });

    let syncingCrosshair = false;
    priceChart.subscribeCrosshairMove((param) => {
      if (syncingCrosshair) return;
      syncingCrosshair = true;
      try {
        if (!param.time || !param.point) {
          rsiChart.clearCrosshairPosition();
        } else {
          const rsiVal = rsiByTime.get(String(param.time));
          if (rsiVal !== undefined) {
            rsiChart.setCrosshairPosition(rsiVal, param.time, rsiSeries);
          } else {
            rsiChart.clearCrosshairPosition();
          }
        }
      } finally {
        syncingCrosshair = false;
      }
    });

    rsiChart.subscribeCrosshairMove((param) => {
      if (syncingCrosshair) return;
      syncingCrosshair = true;
      try {
        if (!param.time || !param.point) {
          priceChart.clearCrosshairPosition();
        } else {
          const closeVal = closeByTime.get(String(param.time));
          if (closeVal !== undefined) {
            priceChart.setCrosshairPosition(closeVal, param.time, candleSeries);
          } else {
            priceChart.clearCrosshairPosition();
          }
        }
      } finally {
        syncingCrosshair = false;
      }
    });

    priceChart.timeScale().fitContent();
    rsiChart.timeScale().fitContent();

    priceChartRef.current = priceChart;
    ewSeriesRef.current = null;
    ewMarkersRef.current = null;
    setChartInstanceTick((t) => t + 1);

    const ro = new ResizeObserver(() => {
      if (priceEl) priceChart.applyOptions({ width: priceEl.clientWidth });
      if (rsiEl) rsiChart.applyOptions({ width: rsiEl.clientWidth });
    });
    ro.observe(priceEl);

    return () => {
      ro.disconnect();
      ewMarkersRef.current = null;
      ewSeriesRef.current = null;
      priceChartRef.current = null;
      priceChart.remove();
      rsiChart.remove();
    };
  }, [
    visibleBars,
    firstVisibleTime,
    divergences,
    showEma,
    showStop,
    stopLossPrice,
    activeTheme,
  ]);

  // Dedicated Elliott Wave Study overlay + Automatic Logarithmic Price Scale management
  useEffect(() => {
    const priceChart = priceChartRef.current;
    if (!priceChart) return;

    // Clean up any previous EW LineSeries & markers before re-applying
    if (ewMarkersRef.current) {
      try {
        ewMarkersRef.current.detach();
      } catch {
        // Ignore if chart was already torn down
      }
      ewMarkersRef.current = null;
    }
    if (ewSeriesRef.current) {
      try {
        priceChart.removeSeries(ewSeriesRef.current);
      } catch {
        // Ignore if series was already removed
      }
      ewSeriesRef.current = null;
    }

    const rightScale = priceChart.priceScale('right');

    if (!showEw) {
      // Restore original price scale mode saved before EW was enabled and clear ref
      if (prevPriceScaleModeRef.current !== null) {
        rightScale.applyOptions({ mode: prevPriceScaleModeRef.current });
        prevPriceScaleModeRef.current = null;
      }
      return;
    }

    // Switch to Logarithmic only if visible bars exist and all prices are strictly > 0
    if (canUseLogScale) {
      if (prevPriceScaleModeRef.current === null) {
        prevPriceScaleModeRef.current = rightScale.options().mode;
      }
      rightScale.applyOptions({ mode: PriceScaleMode.Logarithmic });
    }

    if (!ewResult || visibleBars.length === 0) return;

    const palette = CHART_THEME[activeTheme];
    const hasLabeledWaves =
      ewResult.status === 'OK' && ewResult.labeledWaves.length >= 2;
    const sourcePivots: ReadonlyArray<ElliottWavePivot> = hasLabeledWaves
      ? ewResult.labeledWaves
      : ewResult.status === 'NO_CLEAR_PATTERN' && ewResult.pivots.length >= 2
        ? ewResult.pivots
        : [];

    if (sourcePivots.length < 2) return;

    // Build ZigZag points clipped strictly inside visibleBars so timeScale stays aligned with RSI
    const firstVisBarIdx = Math.max(0, bars.length - visibleBars.length);
    const linePoints: Array<{ time: Time; value: number }> = [];

    let lastBeforeVisible: ElliottWavePivot | null = null;
    const inRangePivots: ElliottWavePivot[] = [];
    for (const p of sourcePivots) {
      if (p.time < firstVisibleTime) {
        lastBeforeVisible = p;
      } else {
        inRangePivots.push(p);
      }
    }

    if (inRangePivots.length === 0) return;

    // If a leg enters from before `firstVisibleTime`, interpolate the boundary point in log space
    if (
      lastBeforeVisible &&
      inRangePivots[0].time > firstVisibleTime &&
      inRangePivots[0].barIndex > lastBeforeVisible.barIndex
    ) {
      const span = inRangePivots[0].barIndex - lastBeforeVisible.barIndex;
      const frac = Math.max(
        0,
        Math.min(1, (firstVisBarIdx - lastBeforeVisible.barIndex) / span),
      );
      const interpLog =
        lastBeforeVisible.logPrice +
        frac * (inRangePivots[0].logPrice - lastBeforeVisible.logPrice);
      const interpPrice = Math.exp(interpLog);
      if (Number.isFinite(interpPrice) && interpPrice > 0) {
        linePoints.push({
          time: firstVisibleTime as Time,
          value: interpPrice,
        });
      }
    }

    for (const p of inRangePivots) {
      if (
        linePoints.length === 0 ||
        String(linePoints[linePoints.length - 1].time) < p.time
      ) {
        linePoints.push({
          time: p.time as Time,
          value: p.price,
        });
      }
    }

    if (linePoints.length < 2) return;

    const ewSeries = priceChart.addSeries(LineSeries, {
      color: hasLabeledWaves ? palette.ewLine : palette.ewLineSubtle,
      lineWidth: hasLabeledWaves ? 2 : 1,
      lineStyle: hasLabeledWaves ? LineStyle.Solid : LineStyle.Dotted,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    ewSeries.setData(linePoints);
    ewSeriesRef.current = ewSeries;

    if (hasLabeledWaves) {
      const ewMarkers: SeriesMarker<Time>[] = [];
      for (const w of ewResult.labeledWaves) {
        if (w.time < firstVisibleTime) continue;
        const isCorrective = w.label === 'A' || w.label === 'B' || w.label === 'C';
        ewMarkers.push({
          time: w.time as Time,
          position: w.type === 'H' ? 'aboveBar' : 'belowBar',
          color: isCorrective ? palette.ewCorrectiveMarker : palette.ewImpulseMarker,
          shape: 'square',
          size: 0.7,
          text: w.isDeveloping ? `(${w.label})` : w.label,
        });
      }
      ewMarkers.sort((a, b) => String(a.time).localeCompare(String(b.time)));
      ewMarkersRef.current = createSeriesMarkers(ewSeries, ewMarkers);
    }
  }, [
    showEw,
    ewResult,
    bars.length,
    visibleBars,
    firstVisibleTime,
    activeTheme,
    canUseLogScale,
    chartInstanceTick,
  ]);

  return (
    <div className="card-primary space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="type-headline-md text-[var(--color-ink)]">
            CDC ActionZone V3 &amp; Wilder&apos;s RSI(14)
          </h2>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--zone-blue-tint)] px-2.5 py-0.5 type-label-md text-[var(--zone-blue-on-tint)]">
            <span className="h-2 w-2 rounded-full bg-[var(--zone-blue-solid)]" />
            EMA 12: <span className="type-mono-sm">{formatPrice(stock.ema12, stock.currency)}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--zone-orange-tint)] px-2.5 py-0.5 type-label-md text-[var(--zone-orange-on-tint)]">
            <span className="h-2 w-2 rounded-full bg-[var(--zone-orange-solid)]" />
            EMA 26: <span className="type-mono-sm">{formatPrice(stock.ema26, stock.currency)}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--zone-red-tint)] px-2.5 py-0.5 type-label-md text-[var(--zone-red-on-tint)]">
            <span className="h-2 w-2 rounded-full bg-[var(--zone-red-solid)]" />
            Stop: <span className="type-mono-sm">{formatPrice(stopLossPrice, stock.currency)}</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowEma((v) => !v)}
            className={`rounded-full px-3 py-1 type-label-md cursor-pointer ui-transition ${
              showEma
                ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                : 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:text-[var(--color-ink)]'
            }`}
          >
            EMA 12/26
          </button>
          <button
            type="button"
            onClick={() => setShowStop((v) => !v)}
            className={`rounded-full px-3 py-1 type-label-md cursor-pointer ui-transition ${
              showStop
                ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                : 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:text-[var(--color-ink)]'
            }`}
          >
            ATR Stop
          </button>
          <button
            type="button"
            onClick={() => setShowEw((v) => !v)}
            aria-pressed={showEw}
            className={`rounded-full border px-3 py-1 type-label-md cursor-pointer ui-transition ${
              showEw
                ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)] text-[var(--color-on-primary-tint)]'
                : 'border-[var(--color-outline)] bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:text-[var(--color-ink)]'
            }`}
          >
            EW (Study)
          </button>
          {showEw && (
            <div className="inline-flex items-center gap-1.5">
              <div className="inline-flex rounded-full border border-[var(--color-outline)] bg-[var(--color-surface-subtle)] p-0.5">
                {(['minor', 'intermediate'] as const).map((deg) => (
                  <button
                    key={deg}
                    type="button"
                    onClick={() => handleSelectEwDegree(deg)}
                    aria-pressed={ewDegree === deg}
                    className={`rounded-full px-2.5 py-0.5 type-label-md cursor-pointer ui-transition ${
                      ewDegree === deg
                        ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                        : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                    }`}
                  >
                    {deg === 'minor' ? 'Minor' : 'Intermediate'}
                  </button>
                ))}
              </div>
              <span className="inline-flex items-center rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-2.5 py-0.5 type-mono-sm text-[var(--color-ink)]">
                {canUseLogScale ? 'Log Scale' : 'Linear'}
              </span>
            </div>
          )}
          <div className="inline-flex rounded-full bg-[var(--color-surface-subtle)] p-0.5">
            {([60, 120, 240, 500] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRangeBars(r)}
                className={`rounded-full px-3 py-1 type-mono-sm cursor-pointer ui-transition ${
                  rangeBars === r
                    ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                    : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                }`}
              >
                {r}D
              </button>
            ))}
          </div>
        </div>
      </div>

      <div
        data-ew-active={showEw ? 'true' : 'false'}
        data-price-scale-mode={showEw && canUseLogScale ? 'logarithmic' : 'normal'}
        className="rounded-[20px] border border-[var(--color-hairline)] overflow-hidden bg-[var(--color-surface)]"
      >
        <div ref={priceContainerRef} className="w-full" />
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="type-label-lg text-[var(--color-ink)]">
              Wilder&apos;s RMA RSI(14) — Non-Repainting (lbL={lbL}, lbR={lbR})
            </span>
            <span className="rounded-full bg-[var(--color-surface-subtle)] px-2.5 py-0.5 type-mono-sm text-[var(--color-ink)]">
              {formatNumber(stock.rsi14, 2)}
            </span>
          </div>
          <span className="type-mono-sm text-[var(--color-muted)]">
            Wilder ATR(14): {formatNumber(stock.atr14, 2)} · {bars.length}-Bar Preheat
          </span>
        </div>
        <div className="rounded-[20px] border border-[var(--color-hairline)] overflow-hidden bg-[var(--color-surface)]">
          <div ref={rsiContainerRef} className="w-full" />
        </div>
      </div>

      {showEw && ewResult && (
        <ElliottWaveCard
          result={ewResult}
          currency={stock.currency}
          isCrypto={stock.market === 'CRYPTO'}
          logScaleApplied={canUseLogScale}
        />
      )}
    </div>
  );
}
