'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  LineSeries,
  LineStyle,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import { formatNumber, formatPrice } from '@/lib/format';
import type { DivergenceMarker, OHLCVBarPoint, WatchlistItemState } from '@/lib/types';
import { CDC_ZONES } from '@/lib/zones';

type RangeBars = 60 | 120 | 240;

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

  const [rangeBars, setRangeBars] = useState<RangeBars>(120);
  const [showEma, setShowEma] = useState(true);
  const [showStop, setShowStop] = useState(true);

  const visibleBars = useMemo(() => {
    const start = Math.max(0, bars.length - rangeBars);
    return bars.slice(start);
  }, [bars, rangeBars]);

  const firstVisibleTime = visibleBars[0]?.time ?? '';

  useEffect(() => {
    const priceEl = priceContainerRef.current;
    const rsiEl = rsiContainerRef.current;
    if (!priceEl || !rsiEl || visibleBars.length === 0) return;

    const commonLayout = {
      background: { type: ColorType.Solid, color: '#FFFFFF' },
      textColor: '#566065',
      fontFamily: "'Red Hat Mono', 'Noto Sans Thai', monospace",
      fontSize: 12,
    };

    const commonGrid = {
      vertLines: { color: '#F1F4F7' },
      horzLines: { color: '#F1F4F7' },
    };

    const priceChart = createChart(priceEl, {
      width: priceEl.clientWidth,
      height: 360,
      layout: commonLayout,
      grid: commonGrid,
      crosshair: {
        vertLine: { color: '#CBD5E1', labelBackgroundColor: '#0A1317' },
        horzLine: { color: '#CBD5E1', labelBackgroundColor: '#0A1317' },
      },
      rightPriceScale: {
        borderColor: '#E2E8F0',
        scaleMargins: { top: 0.1, bottom: 0.12 },
      },
      timeScale: {
        borderColor: '#E2E8F0',
        timeVisible: false,
        rightOffset: 6,
      },
    });

    const candleSeries = priceChart.addSeries(CandlestickSeries, {
      upColor: '#31A24C',
      downColor: '#DC2626',
      borderVisible: true,
      wickUpColor: '#31A24C',
      wickDownColor: '#DC2626',
    });

    candleSeries.setData(
      visibleBars.map((b) => {
        const zColor = CDC_ZONES[b.cdcZone].solid;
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
        color: '#0064E0',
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
        color: '#F97316',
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
        color: '#DC2626',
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
          color: '#31A24C',
          shape: 'arrowUp',
          text: '1st Green',
        });
      } else if (b.isFirstRed) {
        priceMarkers.push({
          time: b.time as Time,
          position: 'aboveBar',
          color: '#DC2626',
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
            ? '#0064E0'
            : d.type === 'hidden_bull'
              ? '#EAB308'
              : '#F97316',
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
        vertLine: { color: '#CBD5E1', labelBackgroundColor: '#0A1317' },
        horzLine: { color: '#CBD5E1', labelBackgroundColor: '#0A1317' },
      },
      rightPriceScale: {
        borderColor: '#E2E8F0',
        scaleMargins: { top: 0.14, bottom: 0.14 },
      },
      timeScale: {
        borderColor: '#E2E8F0',
        timeVisible: false,
        rightOffset: 6,
      },
    });

    const rsiSeries = rsiChart.addSeries(LineSeries, {
      color: '#0064E0',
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
      [70, LineStyle.Dashed, '#CBD5E1'],
      [50, LineStyle.Dotted, '#94A3B8'],
      [30, LineStyle.Dashed, '#CBD5E1'],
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
            ? '#0064E0'
            : d.type === 'hidden_bull'
              ? '#EAB308'
              : '#F97316',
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

    const ro = new ResizeObserver(() => {
      if (priceEl) priceChart.applyOptions({ width: priceEl.clientWidth });
      if (rsiEl) rsiChart.applyOptions({ width: rsiEl.clientWidth });
    });
    ro.observe(priceEl);

    return () => {
      ro.disconnect();
      priceChart.remove();
      rsiChart.remove();
    };
  }, [visibleBars, firstVisibleTime, divergences, showEma, showStop, stopLossPrice]);

  return (
    <div className="card-primary space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="type-headline-md text-[#0A1317]">
            CDC ActionZone V3 &amp; Wilder&apos;s RSI(14)
          </h2>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#EFF6FF] px-2.5 py-0.5 type-label-md text-[#1E40AF]">
            <span className="h-2 w-2 rounded-full bg-[#0064E0]" />
            EMA 12: <span className="type-mono-sm">{formatPrice(stock.ema12, stock.currency)}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FFF7ED] px-2.5 py-0.5 type-label-md text-[#9A3412]">
            <span className="h-2 w-2 rounded-full bg-[#F97316]" />
            EMA 26: <span className="type-mono-sm">{formatPrice(stock.ema26, stock.currency)}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FEF2F2] px-2.5 py-0.5 type-label-md text-[#991B1B]">
            <span className="h-2 w-2 rounded-full bg-[#DC2626]" />
            Stop: <span className="type-mono-sm">{formatPrice(stopLossPrice, stock.currency)}</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowEma((v) => !v)}
            className={`rounded-full px-3 py-1 type-label-md cursor-pointer ui-transition ${
              showEma ? 'bg-[#0064E0] text-[#FFFFFF]' : 'bg-[#F1F4F7] text-[#566065]'
            }`}
          >
            EMA 12/26
          </button>
          <button
            type="button"
            onClick={() => setShowStop((v) => !v)}
            className={`rounded-full px-3 py-1 type-label-md cursor-pointer ui-transition ${
              showStop ? 'bg-[#0064E0] text-[#FFFFFF]' : 'bg-[#F1F4F7] text-[#566065]'
            }`}
          >
            ATR Stop
          </button>
          <div className="inline-flex rounded-full bg-[#F1F4F7] p-0.5">
            {([60, 120, 240] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRangeBars(r)}
                className={`rounded-full px-3 py-1 type-mono-sm cursor-pointer ui-transition ${
                  rangeBars === r
                    ? 'bg-[#0064E0] text-[#FFFFFF]'
                    : 'text-[#566065] hover:text-[#0A1317]'
                }`}
              >
                {r}D
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="rounded-[20px] border border-[#E2E8F0] overflow-hidden bg-[#FFFFFF]">
        <div ref={priceContainerRef} className="w-full" />
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="type-label-lg text-[#0A1317]">
              Wilder&apos;s RMA RSI(14) — Non-Repainting (lbL={lbL}, lbR={lbR})
            </span>
            <span className="rounded-full bg-[#F1F4F7] px-2.5 py-0.5 type-mono-sm text-[#0A1317]">
              {formatNumber(stock.rsi14, 2)}
            </span>
          </div>
          <span className="type-mono-sm text-[#566065]">
            Wilder ATR(14): {formatNumber(stock.atr14, 2)} · {bars.length}-Bar Preheat
          </span>
        </div>
        <div className="rounded-[20px] border border-[#E2E8F0] overflow-hidden bg-[#FFFFFF]">
          <div ref={rsiContainerRef} className="w-full" />
        </div>
      </div>
    </div>
  );
}
