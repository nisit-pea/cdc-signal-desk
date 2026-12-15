import {
  evaluateCorporateActionGuard,
  floorToValidTick,
  getBoardLotSize,
  getTickSize,
} from './market-rules';
import type {
  ActiveSignal,
  CDCZone,
  CorporateActionItem,
  DivergenceMarker,
  MarketCode,
  OHLCVBarPoint,
  RegimeState,
  SignalLogRow,
  UserSettings,
  WatchlistItemState,
  WatchlistMarket,
} from './types';

export interface RawBarInput {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  adjOpen: number;
  adjHigh: number;
  adjLow: number;
  adjClose: number;
  volume: number;
}

export function computeEMA(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = new Array(values.length).fill(null);
  if (period < 1 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  const alpha = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    ema = (values[i] - ema) * alpha + ema;
    out[i] = ema;
  }
  return out;
}

/** Wilder's RMA RSI (alpha = 1/n, SMA seed) — exact TradingView `ta.rsi` parity. */
export function computeWilderRSI(adjCloses: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(adjCloses.length).fill(null);
  if (period < 1 || adjCloses.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = adjCloses[i] - adjCloses[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  const alpha = 1 / period;
  for (let i = period + 1; i < adjCloses.length; i++) {
    const diff = adjCloses[i] - adjCloses[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = alpha * gain + (1 - alpha) * avgGain;
    avgLoss = alpha * loss + (1 - alpha) * avgLoss;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

/** Wilder's RMA ATR (alpha = 1/n, SMA seed from bar 0) — exact TradingView `ta.atr` parity. */
export function computeWilderATR(bars: RawBarInput[], period = 14): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (period < 1 || bars.length < period) return out;
  const tr: number[] = new Array(bars.length).fill(0);
  tr[0] = bars[0].adjHigh - bars[0].adjLow;
  for (let i = 1; i < bars.length; i++) {
    tr[i] = Math.max(
      bars[i].adjHigh - bars[i].adjLow,
      Math.abs(bars[i].adjHigh - bars[i - 1].adjClose),
      Math.abs(bars[i].adjLow - bars[i - 1].adjClose),
    );
  }
  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  let atr = sum / period;
  out[period - 1] = atr;
  const alpha = 1 / period;
  for (let i = period; i < bars.length; i++) {
    atr = alpha * tr[i] + (1 - alpha) * atr;
    out[i] = atr;
  }
  return out;
}

/** Exact TradingView CDC ActionZone V3 6-Zone Classification on `adj_close`. */
export function classifyCDCZone(
  adjClose: number,
  fast: number | null,
  slow: number | null,
): CDCZone {
  if (fast === null || slow === null) return 'LIGHT_BLUE';
  if (fast > slow) {
    if (adjClose > fast) return 'GREEN';
    if (adjClose > slow) return 'YELLOW';
    return 'ORANGE';
  }
  if (fast < slow) {
    if (adjClose < fast) return 'RED';
    if (adjClose >= slow) return 'BLUE';
    return 'LIGHT_BLUE';
  }
  return 'RED';
}

interface Pivot {
  barIdx: number;
  confirmIdx: number;
  value: number;
}

function isPivotLow(vals: Array<number | null>, p: number, lbL: number, lbR: number): boolean {
  const v = vals[p];
  if (v === null || !Number.isFinite(v)) return false;
  for (let k = p - lbL; k < p; k++) {
    const vk = vals[k];
    if (vk === null || vk < v) return false;
  }
  for (let k = p + 1; k <= p + lbR; k++) {
    const vk = vals[k];
    if (vk === null || vk <= v) return false;
  }
  return true;
}

function isPivotHigh(vals: Array<number | null>, p: number, lbL: number, lbR: number): boolean {
  const v = vals[p];
  if (v === null || !Number.isFinite(v)) return false;
  for (let k = p - lbL; k < p; k++) {
    const vk = vals[k];
    if (vk === null || vk > v) return false;
  }
  for (let k = p + 1; k <= p + lbR; k++) {
    const vk = vals[k];
    if (vk === null || vk >= v) return false;
  }
  return true;
}

function noCrossingLow(vals: Array<number | null>, i1: number, i2: number): boolean {
  const span = i2 - i1;
  if (span <= 1) return true;
  const v1 = vals[i1];
  const v2 = vals[i2];
  if (v1 === null || v2 === null) return false;
  const slope = (v2 - v1) / span;
  for (let k = i1 + 1; k < i2; k++) {
    const vk = vals[k];
    if (vk === null || vk < v1 + slope * (k - i1) - 1e-9) return false;
  }
  return true;
}

function noCrossingHigh(vals: Array<number | null>, i1: number, i2: number): boolean {
  const span = i2 - i1;
  if (span <= 1) return true;
  const v1 = vals[i1];
  const v2 = vals[i2];
  if (v1 === null || v2 === null) return false;
  const slope = (v2 - v1) / span;
  for (let k = i1 + 1; k < i2; k++) {
    const vk = vals[k];
    if (vk === null || vk > v1 + slope * (k - i1) + 1e-9) return false;
  }
  return true;
}

function findAlignedPivot(pivots: Pivot[], refIdx: number, maxDiff = 2): Pivot | null {
  let best: Pivot | null = null;
  let bestDist = maxDiff + 1;
  for (let i = pivots.length - 1; i >= 0; i--) {
    const pv = pivots[i];
    const dist = Math.abs(pv.barIdx - refIdx);
    if (dist <= maxDiff && dist < bestDist) {
      best = pv;
      bestDist = dist;
    } else if (refIdx - pv.barIdx > maxDiff) {
      break;
    }
  }
  return best;
}

export interface ComputedSymbolBundle {
  state: WatchlistItemState;
  bars: OHLCVBarPoint[];
  divergences: DivergenceMarker[];
  signalsLog: SignalLogRow[];
}

export function computeFullSymbolBundle(params: {
  symbol: string;
  name: string;
  thaiName: string;
  market: WatchlistMarket;
  sector: string;
  currency: 'THB' | 'USD';
  rawBars: RawBarInput[];
  corporateActions?: CorporateActionItem[];
  settings: UserSettings;
}): ComputedSymbolBundle {
  const { symbol, name, thaiName, market, sector, currency, rawBars, corporateActions, settings } =
    params;

  const adjCloses = rawBars.map((b) => b.adjClose);
  const ema12Arr = computeEMA(adjCloses, 12);
  const ema26Arr = computeEMA(adjCloses, 26);
  const rsiArr = computeWilderRSI(adjCloses, 14);
  const atrArr = computeWilderATR(rawBars, 14);

  let lastCycle: 'buy' | 'sell' | null = null;
  const points: OHLCVBarPoint[] = rawBars.map((b, i) => {
    const ema12 = ema12Arr[i];
    const ema26 = ema26Arr[i];
    const cdcZone = classifyCDCZone(b.adjClose, ema12, ema26);
    let isFirstGreen = false;
    let isFirstRed = false;
    if (ema12 !== null && ema26 !== null) {
      if (cdcZone === 'GREEN' && lastCycle !== 'buy') {
        isFirstGreen = lastCycle !== null;
        lastCycle = 'buy';
      } else if (cdcZone === 'RED' && lastCycle !== 'sell') {
        isFirstRed = lastCycle !== null;
        lastCycle = 'sell';
      }
    }
    return {
      time: b.time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      adjClose: b.adjClose,
      volume: b.volume,
      ema12,
      ema26,
      rsi14: rsiArr[i],
      atr14: atrArr[i],
      cdcZone,
      isFirstGreen,
      isFirstRed,
    };
  });

  // Dual-confirmed symmetric 4-Tier Non-Repainting RSI Divergence
  const lbL = settings.pivotLbL;
  const lbR = settings.pivotLbR;
  const lows = rawBars.map((b) => b.adjLow);
  const highs = rawBars.map((b) => b.adjHigh);
  const priceLows: Pivot[] = [];
  const rsiLows: Pivot[] = [];
  const priceHighs: Pivot[] = [];
  const rsiHighs: Pivot[] = [];
  const emitted = new Set<string>();

  interface InternalDiv extends DivergenceMarker {
    confirmIdx: number;
    pivot2AdjPrice: number;
    pivot2BarIdx: number;
  }
  const internalDivs: InternalDiv[] = [];

  const tryEmitLow = (p2: Pivot, r2: Pivot, t: number) => {
    if (priceLows.length < 2) return;
    for (let j = priceLows.length - 1; j >= 0; j--) {
      const p1 = priceLows[j];
      if (p1.barIdx >= p2.barIdx) continue;
      const dist = p2.barIdx - p1.barIdx;
      if (dist < 5) continue;
      if (dist > 60) break;
      const r1 = findAlignedPivot(rsiLows, p1.barIdx, 2);
      if (!r1 || r1.barIdx >= r2.barIdx) continue;
      if (!noCrossingLow(lows, p1.barIdx, p2.barIdx) || !noCrossingLow(rsiArr, r1.barIdx, r2.barIdx)) {
        continue;
      }
      if (settings.useRsiZoneFilter && !(r1.value < 50 && r2.value < 50)) continue;

      if (p2.value < p1.value && r2.value > r1.value) {
        const key = `bull-${p1.barIdx}-${p2.barIdx}-${r1.barIdx}-${r2.barIdx}`;
        if (!emitted.has(key)) {
          emitted.add(key);
          internalDivs.push({
            id: `bull-${r1.barIdx}-${r2.barIdx}`,
            type: 'regular_bull',
            label: 'Bull Div Confirmed',
            pivot1Time: rawBars[p1.barIdx].time,
            pivot2Time: rawBars[p2.barIdx].time,
            confirmTime: rawBars[t].time,
            pivot1RawPrice: rawBars[p1.barIdx].low,
            pivot2RawPrice: rawBars[p2.barIdx].low,
            pivot1Rsi: r1.value,
            pivot2Rsi: r2.value,
            barsBetween: dist,
            confirmIdx: t,
            pivot2AdjPrice: p2.value,
            pivot2BarIdx: p2.barIdx,
          });
        }
        return;
      }
      if (p2.value > p1.value && r2.value < r1.value) {
        const key = `hbull-${p1.barIdx}-${p2.barIdx}-${r1.barIdx}-${r2.barIdx}`;
        if (!emitted.has(key)) {
          emitted.add(key);
          internalDivs.push({
            id: `hbull-${r1.barIdx}-${r2.barIdx}`,
            type: 'hidden_bull',
            label: 'Hidden Bull Div',
            pivot1Time: rawBars[p1.barIdx].time,
            pivot2Time: rawBars[p2.barIdx].time,
            confirmTime: rawBars[t].time,
            pivot1RawPrice: rawBars[p1.barIdx].low,
            pivot2RawPrice: rawBars[p2.barIdx].low,
            pivot1Rsi: r1.value,
            pivot2Rsi: r2.value,
            barsBetween: dist,
            confirmIdx: t,
            pivot2AdjPrice: p2.value,
            pivot2BarIdx: p2.barIdx,
          });
        }
        return;
      }
    }
  };

  const tryEmitHigh = (p2: Pivot, r2: Pivot, t: number) => {
    if (priceHighs.length < 2) return;
    for (let j = priceHighs.length - 1; j >= 0; j--) {
      const p1 = priceHighs[j];
      if (p1.barIdx >= p2.barIdx) continue;
      const dist = p2.barIdx - p1.barIdx;
      if (dist < 5) continue;
      if (dist > 60) break;
      const r1 = findAlignedPivot(rsiHighs, p1.barIdx, 2);
      if (!r1 || r1.barIdx >= r2.barIdx) continue;
      if (!noCrossingHigh(highs, p1.barIdx, p2.barIdx) || !noCrossingHigh(rsiArr, r1.barIdx, r2.barIdx)) {
        continue;
      }
      if (settings.useRsiZoneFilter && !(r1.value > 50 && r2.value > 50)) continue;

      if (p2.value > p1.value && r2.value < r1.value) {
        const key = `bear-${p1.barIdx}-${p2.barIdx}-${r1.barIdx}-${r2.barIdx}`;
        if (!emitted.has(key)) {
          emitted.add(key);
          internalDivs.push({
            id: `bear-${r1.barIdx}-${r2.barIdx}`,
            type: 'regular_bear',
            label: 'Bear Div Caution',
            pivot1Time: rawBars[p1.barIdx].time,
            pivot2Time: rawBars[p2.barIdx].time,
            confirmTime: rawBars[t].time,
            pivot1RawPrice: rawBars[p1.barIdx].high,
            pivot2RawPrice: rawBars[p2.barIdx].high,
            pivot1Rsi: r1.value,
            pivot2Rsi: r2.value,
            barsBetween: dist,
            confirmIdx: t,
            pivot2AdjPrice: p2.value,
            pivot2BarIdx: p2.barIdx,
          });
        }
        return;
      }
    }
  };

  for (let t = lbL + lbR; t < rawBars.length; t++) {
    const p = t - lbR;
    let newPL = false;
    let newRL = false;
    if (isPivotLow(lows, p, lbL, lbR)) {
      priceLows.push({ barIdx: p, confirmIdx: t, value: rawBars[p].adjLow });
      newPL = true;
    }
    if (isPivotLow(rsiArr, p, lbL, lbR)) {
      rsiLows.push({ barIdx: p, confirmIdx: t, value: rsiArr[p]! });
      newRL = true;
    }
    if (newPL) {
      const p2 = priceLows[priceLows.length - 1];
      const r2 = findAlignedPivot(rsiLows, p2.barIdx, 2);
      if (r2) tryEmitLow(p2, r2, t);
    }
    if (newRL) {
      const r2 = rsiLows[rsiLows.length - 1];
      const p2 = findAlignedPivot(priceLows, r2.barIdx, 2);
      if (p2) tryEmitLow(p2, r2, t);
    }

    let newPH = false;
    let newRH = false;
    if (isPivotHigh(highs, p, lbL, lbR)) {
      priceHighs.push({ barIdx: p, confirmIdx: t, value: rawBars[p].adjHigh });
      newPH = true;
    }
    if (isPivotHigh(rsiArr, p, lbL, lbR)) {
      rsiHighs.push({ barIdx: p, confirmIdx: t, value: rsiArr[p]! });
      newRH = true;
    }
    if (newPH) {
      const p2 = priceHighs[priceHighs.length - 1];
      const r2 = findAlignedPivot(rsiHighs, p2.barIdx, 2);
      if (r2) tryEmitHigh(p2, r2, t);
    }
    if (newRH) {
      const r2 = rsiHighs[rsiHighs.length - 1];
      const p2 = findAlignedPivot(priceHighs, r2.barIdx, 2);
      if (p2) tryEmitHigh(p2, r2, t);
    }
  }

  // Role-Based State Machine Replay (exact parity with engine/state_machine.py)
  const divByConfirm = new Map<number, InternalDiv[]>();
  for (const d of internalDivs) {
    const arr = divByConfirm.get(d.confirmIdx) ?? [];
    arr.push(d);
    divByConfirm.set(d.confirmIdx, arr);
  }

  const mktCode: MarketCode = market === 'SET' ? 'SET' : 'US';
  let regimeState: RegimeState = 'BEARISH';
  let bullDivMemory = false;
  let bullDivTriggered = false;
  let pivotLowAdj: number | null = null;
  let pivotLowRaw: number | null = null;
  let memoryBarsRemaining = 0;
  let hiddenBullDetected = false;
  let bearDivCaution = false;
  let bearInvalidHigh: number | null = null;
  let activeSignal: ActiveSignal = 'NEUTRAL';
  const signalsLog: SignalLogRow[] = [];

  for (let i = 0; i < points.length; i++) {
    const bar = points[i];
    const prev = i > 0 ? points[i - 1] : null;
    const raw = rawBars[i];
    const confirmed = divByConfirm.get(i) ?? [];
    let barSignal: ActiveSignal | null = null;
    let note = '';

    // 1. TTL decay & invalidation
    if (bullDivMemory) {
      memoryBarsRemaining -= 1;
      if (
        (pivotLowAdj !== null && raw.adjLow < pivotLowAdj) ||
        (memoryBarsRemaining <= 0 && !bullDivTriggered)
      ) {
        bullDivMemory = false;
        bullDivTriggered = false;
        pivotLowAdj = null;
        pivotLowRaw = null;
        memoryBarsRemaining = 0;
      }
    }

    if (bearDivCaution) {
      if (bar.isFirstRed || bar.cdcZone === 'RED') {
        bearDivCaution = false;
        bearInvalidHigh = null;
      } else if (
        bearInvalidHigh !== null &&
        bar.atr14 !== null &&
        bar.adjClose > bearInvalidHigh + bar.atr14
      ) {
        bearDivCaution = false;
        bearInvalidHigh = null;
      }
    }

    // 2. Existing memory triggers BEFORE arming new same-bar divergence
    if (bar.isFirstGreen) {
      regimeState = 'BULLISH';
      hiddenBullDetected = false;
      bearDivCaution = false;
      bearInvalidHigh = null;
      if (bullDivMemory) {
        bullDivTriggered = true;
        barSignal = 'BUY_SIGNAL';
        note = 'First Green + Bull Div Memory';
      } else {
        barSignal = 'FIRST_GREEN_BUY';
        note = 'First Green (CDC State Alternation buycond)';
      }
    } else if (
      settings.buyTriggerMode === 'AGGRESSIVE' &&
      regimeState === 'BEARISH' &&
      bullDivMemory &&
      !bullDivTriggered &&
      bar.cdcZone === 'BLUE' &&
      prev &&
      prev.cdcZone !== 'BLUE'
    ) {
      bullDivTriggered = true;
      barSignal = 'BUY_SIGNAL';
      note = 'Aggressive Blue Pre-Buy + Bull Div Memory';
    }

    if (
      regimeState === 'BULLISH' &&
      !bearDivCaution &&
      hiddenBullDetected &&
      bar.cdcZone === 'GREEN' &&
      prev &&
      (prev.cdcZone === 'YELLOW' || prev.cdcZone === 'ORANGE') &&
      barSignal === null
    ) {
      hiddenBullDetected = false;
      barSignal = 'RE_ENTRY';
      note = 'Hidden Bullish Div Re-Entry (Yellow/Orange -> Green)';
    }

    if (bar.isFirstRed) {
      regimeState = 'BEARISH';
      bullDivMemory = false;
      bullDivTriggered = false;
      pivotLowAdj = null;
      pivotLowRaw = null;
      memoryBarsRemaining = 0;
      hiddenBullDetected = false;
      bearDivCaution = false;
      bearInvalidHigh = null;
      barSignal = 'EXIT_SIGNAL';
      note = 'First Red — ปิดสถานะจบรอบขาขึ้น (State Alternation)';
    }

    // 3. Arm new confirmed divergences
    for (const d of confirmed) {
      if (
        d.type === 'regular_bull' &&
        (bar.cdcZone === 'RED' || bar.cdcZone === 'LIGHT_BLUE' || bar.cdcZone === 'BLUE') &&
        !bar.isFirstGreen
      ) {
        bullDivMemory = true;
        bullDivTriggered = false;
        pivotLowAdj = d.pivot2AdjPrice;
        pivotLowRaw = d.pivot2RawPrice;
        memoryBarsRemaining = settings.bullMemoryBars;
      } else if (
        d.type === 'hidden_bull' &&
        regimeState === 'BULLISH' &&
        !bearDivCaution &&
        (bar.cdcZone === 'YELLOW' || bar.cdcZone === 'ORANGE')
      ) {
        hiddenBullDetected = true;
      } else if (
        d.type === 'regular_bear' &&
        regimeState === 'BULLISH' &&
        (bar.cdcZone === 'GREEN' || points[d.pivot2BarIdx]?.cdcZone === 'GREEN') &&
        bar.cdcZone !== 'RED'
      ) {
        if (!bearDivCaution) {
          bearDivCaution = true;
          bearInvalidHigh = d.pivot2AdjPrice;
          hiddenBullDetected = false;
          if (barSignal === null) {
            barSignal = 'BEAR_CAUTION';
            note = `Regular Bearish Div in Green — กระชับ Trailing Stop เป็น ${settings.atrCautionMultiplier.toFixed(2)}× ATR และงดเพิ่มไม้`;
          }
        }
      }
    }

    if (barSignal !== null) {
      const mult =
        barSignal === 'BEAR_CAUTION'
          ? settings.atrCautionMultiplier
          : settings.atrStopMultiplier;
      const ratio = bar.adjClose > 0 ? bar.close / bar.adjClose : 1;
      const suggestedStop =
        barSignal !== 'EXIT_SIGNAL' && bar.atr14 !== null && bar.atr14 > 0
          ? floorToValidTick(Math.max(0.01, bar.close - bar.atr14 * mult * ratio), mktCode)
          : null;
      signalsLog.push({
        id: `${symbol}-${bar.time}-${barSignal}`,
        symbol,
        market,
        currency,
        tradeDate: bar.time,
        signalType: barSignal,
        cdcZone: bar.cdcZone,
        triggerPrice: Number(bar.close.toFixed(2)),
        suggestedStopLoss: suggestedStop,
        rsi14: Number((bar.rsi14 ?? 50).toFixed(2)),
        atr14: Number((bar.atr14 ?? 0).toFixed(4)),
        notes: note,
      });
    }

    if (barSignal !== null) {
      activeSignal = barSignal;
    } else if (bullDivMemory && !bullDivTriggered) {
      activeSignal = 'WATCHING_BULL_DIV';
    } else if (bearDivCaution) {
      activeSignal = 'BEAR_CAUTION';
    } else if (hiddenBullDetected) {
      activeSignal = 'DIP_WATCHING';
    } else {
      // Keep recent BUY_SIGNAL / EXIT_SIGNAL / RE_ENTRY visible for 3 bars on dashboard
      const latestLog = signalsLog[signalsLog.length - 1];
      const barsSinceLog = latestLog
        ? i - points.findIndex((pt) => pt.time === latestLog.tradeDate)
        : 999;
      if (latestLog && barsSinceLog <= 3) {
        activeSignal = latestLog.signalType as ActiveSignal;
      } else {
        activeSignal = 'NEUTRAL';
      }
    }
  }

  const latest = points[points.length - 1];
  const prev = points[points.length - 2] ?? latest;
  const pctChange = prev.close > 0 ? ((latest.close - prev.close) / prev.close) * 100 : 0;
  const effAtr = latest.atr14 ?? latest.adjClose * 0.02;
  const effMult = bearDivCaution ? settings.atrCautionMultiplier : settings.atrStopMultiplier;
  const rawRatio = latest.adjClose > 0 ? latest.close / latest.adjClose : 1;
  const suggestedStopLoss = floorToValidTick(
    Math.max(0.01, latest.close - effAtr * effMult * rawRatio),
    mktCode,
  );

  const corpGuard = evaluateCorporateActionGuard(
    latest.time,
    corporateActions,
    settings.corpActionGuardEnabled,
  );

  const state: WatchlistItemState = {
    symbol,
    name,
    thaiName,
    market,
    sector,
    currency,
    lastTradeDate: latest.time,
    lastRawClose: Number(latest.close.toFixed(2)),
    pctChange: Number(pctChange.toFixed(2)),
    ema12: Number((latest.ema12 ?? latest.adjClose).toFixed(4)),
    ema26: Number((latest.ema26 ?? latest.adjClose).toFixed(4)),
    cdcZone: latest.cdcZone,
    regimeState,
    rsi14: Number((latest.rsi14 ?? 50).toFixed(2)),
    atr14: Number(effAtr.toFixed(4)),
    bullDivMemory,
    pivotLowPrice: pivotLowRaw !== null ? Number(pivotLowRaw.toFixed(2)) : null,
    memoryBarsRemaining,
    hiddenBullDetected,
    bearDivCaution,
    activeSignal,
    suggestedStopLoss,
    effectiveTickSize: getTickSize(latest.close, mktCode),
    boardLotSize: getBoardLotSize(latest.close, mktCode),
    corporateActionGuard: corpGuard,
  };

  return {
    state,
    bars: points,
    divergences: internalDivs.map(({ confirmIdx: _c, pivot2AdjPrice: _p, pivot2BarIdx: _b, ...rest }) => rest),
    signalsLog,
  };
}
