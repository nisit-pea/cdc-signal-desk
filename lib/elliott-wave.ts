import type { OHLCVBarPoint } from './types';

export type ElliottDegree = 'minor' | 'intermediate';

export type ElliottWaveStatus = 'OK' | 'LOW_HIST' | 'NO_CLEAR_PATTERN';

export type ElliottPatternType =
  | 'IMPULSE'
  | 'CORRECTIVE'
  | 'IMPULSE_WITH_CORRECTION'
  | 'NONE';

export type ElliottDirection = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export type WaveLabel = '0' | '1' | '2' | '3' | '4' | '5' | 'A' | 'B' | 'C';

export interface ElliottDegreeConfig {
  degree: ElliottDegree;
  label: string;
  atrMultiplier: number;
  minLogMove: number;
  minPct: number;
  minRecommendedBars: number;
}

export const ELLIOTT_DEGREE_CONFIGS: Record<ElliottDegree, ElliottDegreeConfig> = {
  minor: {
    degree: 'minor',
    label: 'Minor',
    atrMultiplier: 2.5,
    minLogMove: Math.log(1.03),
    minPct: 3.0,
    minRecommendedBars: 250,
  },
  intermediate: {
    degree: 'intermediate',
    label: 'Intermediate',
    atrMultiplier: 4.5,
    minLogMove: Math.log(1.07),
    minPct: 7.0,
    minRecommendedBars: 500,
  },
};

export const MIN_ELLIOTT_HISTORY_BARS = 250;
export const ELLIOTT_DEGREE_STORAGE_KEY = 'cdc-ew-study-degree';

export interface ElliottWavePivot {
  barIndex: number;
  time: string;
  price: number;
  logPrice: number;
  type: 'H' | 'L';
  isDeveloping: boolean;
}

export interface LabeledWavePoint extends ElliottWavePivot {
  label: WaveLabel;
}

export interface HardRuleCheck {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
}

export interface FibRatioItem {
  label: string;
  actual: number;
  ideal: string;
  score: number; // 0..100
}

export interface WaveInvalidation {
  price: number | null;
  upperCapPrice: number | null;
  reasonTh: string;
}

export interface WaveProjectionZone {
  label: string;
  minPrice: number;
  maxPrice: number;
}

export interface ElliottWaveResult {
  degree: ElliottDegree;
  status: ElliottWaveStatus;
  barsCount: number;
  validBarsCount: number;
  hasNonPositivePrices: boolean;
  lowConfidence: boolean;
  lowConfidenceReason: string | null;
  patternType: ElliottPatternType;
  direction: ElliottDirection;
  currentWave: string;
  isDevelopingLeg: boolean;
  summaryTh: string;
  pivots: ElliottWavePivot[];
  labeledWaves: LabeledWavePoint[];
  hardRules: HardRuleCheck[];
  fibScore: number;
  fibRatios: FibRatioItem[];
  invalidation: WaveInvalidation;
  projectionZone: WaveProjectionZone | null;
  thresholds: {
    atrMultiplier: number;
    minPct: number;
    latestLogAtr14: number;
    latestThresholdPct: number;
  };
}

interface ValidBar {
  originalIndex: number;
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  logHigh: number;
  logLow: number;
  logClose: number;
}

interface CandidateCount {
  patternType: ElliottPatternType;
  direction: ElliottDirection;
  labeledWaves: LabeledWavePoint[];
  hardRules: HardRuleCheck[];
  fibScore: number;
  fibRatios: FibRatioItem[];
  invalidation: WaveInvalidation;
  projectionZone: WaveProjectionZone | null;
  currentWave: string;
  isDevelopingLeg: boolean;
  summaryTh: string;
  rankScore: number;
}

const EPS = 1e-12;

export function hasInvalidLogPrices(bars: ReadonlyArray<OHLCVBarPoint>): boolean {
  if (bars.length === 0) return true;
  for (const b of bars) {
    if (
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.open <= 0 ||
      b.high <= 0 ||
      b.low <= 0 ||
      b.close <= 0
    ) {
      return true;
    }
  }
  return false;
}

function sanitizeBars(bars: ReadonlyArray<OHLCVBarPoint>): {
  validBars: ValidBar[];
  hasNonPositive: boolean;
} {
  const validBars: ValidBar[] = [];
  let hasNonPositive = false;

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.open <= 0 ||
      b.high <= 0 ||
      b.low <= 0 ||
      b.close <= 0
    ) {
      hasNonPositive = true;
      continue;
    }
    const high = Math.max(b.high, b.low, b.open, b.close);
    const low = Math.min(b.high, b.low, b.open, b.close);
    validBars.push({
      originalIndex: i,
      time: b.time,
      open: b.open,
      high,
      low,
      close: b.close,
      logHigh: Math.log(high),
      logLow: Math.log(low),
      logClose: Math.log(b.close),
    });
  }

  return { validBars, hasNonPositive };
}

/**
 * Wilder's RMA ATR(14) computed purely in natural-log price space.
 * Scale-invariant across SET, US, GOLD, and CRYPTO (including sub-cent tokens).
 */
export function computeLogAtr14(bars: ReadonlyArray<ValidBar>, period = 14): number[] {
  const n = bars.length;
  if (n === 0) return [];

  const logTr = new Array<number>(n);
  logTr[0] = Math.max(0, bars[0].logHigh - bars[0].logLow);

  for (let i = 1; i < n; i++) {
    const prevClose = bars[i - 1].logClose;
    const tr = Math.max(
      bars[i].logHigh - bars[i].logLow,
      Math.abs(bars[i].logHigh - prevClose),
      Math.abs(bars[i].logLow - prevClose),
    );
    logTr[i] = Number.isFinite(tr) ? Math.max(0, tr) : 0;
  }

  const logAtr = new Array<number>(n);
  let runningSum = 0;

  for (let i = 0; i < n; i++) {
    if (i < period) {
      runningSum += logTr[i];
      logAtr[i] = runningSum / (i + 1);
    } else if (i === period) {
      // Standard Wilder seed at index `period - 1`, smooth from `period` onward
      logAtr[i] = (logAtr[i - 1] * (period - 1) + logTr[i]) / period;
    } else {
      logAtr[i] = (logAtr[i - 1] * (period - 1) + logTr[i]) / period;
    }
  }

  return logAtr;
}

/**
 * Adaptive Log-ATR ZigZag swing detector.
 * Guarantees strictly alternating H / L pivots and includes the trailing active/developing leg.
 */
export function detectLogZigZagPivots(
  bars: ReadonlyArray<ValidBar>,
  logAtr14: ReadonlyArray<number>,
  config: ElliottDegreeConfig,
): ElliottWavePivot[] {
  const n = bars.length;
  if (n < 2) return [];

  const thresholdAt = (idx: number): number =>
    Math.max((logAtr14[idx] ?? 0) * config.atrMultiplier, config.minLogMove);

  const pivots: ElliottWavePivot[] = [];
  let direction: -1 | 0 | 1 = 0;

  // Initial seed tracking before direction is established
  let initHighIdx = 0;
  let initLowIdx = 0;

  // Active swing extreme once direction != 0
  let extremeIdx = 0;

  for (let i = 1; i < n; i++) {
    const th = thresholdAt(i);
    const bar = bars[i];

    if (direction === 0) {
      if (bar.logHigh > bars[initHighIdx].logHigh) initHighIdx = i;
      if (bar.logLow < bars[initLowIdx].logLow) initLowIdx = i;

      const upMove = bar.logHigh - bars[initLowIdx].logLow;
      const downMove = bars[initHighIdx].logHigh - bar.logLow;

      if (upMove >= th && upMove >= downMove) {
        const anchor = bars[initLowIdx];
        pivots.push({
          barIndex: anchor.originalIndex,
          time: anchor.time,
          price: anchor.low,
          logPrice: anchor.logLow,
          type: 'L',
          isDeveloping: false,
        });
        direction = 1;
        extremeIdx = i;
      } else if (downMove >= th) {
        const anchor = bars[initHighIdx];
        pivots.push({
          barIndex: anchor.originalIndex,
          time: anchor.time,
          price: anchor.high,
          logPrice: anchor.logHigh,
          type: 'H',
          isDeveloping: false,
        });
        direction = -1;
        extremeIdx = i;
      }
      continue;
    }

    if (direction === 1) {
      if (bar.logHigh >= bars[extremeIdx].logHigh) {
        extremeIdx = i;
      } else if (bars[extremeIdx].logHigh - bar.logLow >= th) {
        const confirmed = bars[extremeIdx];
        pivots.push({
          barIndex: confirmed.originalIndex,
          time: confirmed.time,
          price: confirmed.high,
          logPrice: confirmed.logHigh,
          type: 'H',
          isDeveloping: false,
        });
        direction = -1;
        extremeIdx = i;
      }
    } else {
      if (bar.logLow <= bars[extremeIdx].logLow) {
        extremeIdx = i;
      } else if (bar.logHigh - bars[extremeIdx].logLow >= th) {
        const confirmed = bars[extremeIdx];
        pivots.push({
          barIndex: confirmed.originalIndex,
          time: confirmed.time,
          price: confirmed.low,
          logPrice: confirmed.logLow,
          type: 'L',
          isDeveloping: false,
        });
        direction = 1;
        extremeIdx = i;
      }
    }
  }

  // Append active/developing leg extreme at the right edge (repaint possible)
  if (direction !== 0 && pivots.length > 0) {
    const lastConfirmed = pivots[pivots.length - 1];
    const activeBar = bars[extremeIdx];
    const nextType: 'H' | 'L' = direction === 1 ? 'H' : 'L';
    if (activeBar.originalIndex > lastConfirmed.barIndex && nextType !== lastConfirmed.type) {
      pivots.push({
        barIndex: activeBar.originalIndex,
        time: activeBar.time,
        price: nextType === 'H' ? activeBar.high : activeBar.low,
        logPrice: nextType === 'H' ? activeBar.logHigh : activeBar.logLow,
        type: nextType,
        isDeveloping: true,
      });
    }
  }

  return pivots;
}

function scoreClosestTarget(
  actual: number,
  targets: ReadonlyArray<number>,
  tolerance: number,
): number {
  if (!Number.isFinite(actual) || actual <= 0) return 0;
  let minDist = Infinity;
  for (const t of targets) {
    const d = Math.abs(actual - t);
    if (d < minDist) minDist = d;
  }
  const normalized = Math.max(0, 1 - minDist / tolerance);
  return Math.round(normalized * 100);
}

function withLabels(
  pivots: ReadonlyArray<ElliottWavePivot>,
  labels: ReadonlyArray<WaveLabel>,
): LabeledWavePoint[] {
  return pivots.map((p, idx) => ({
    ...p,
    label: labels[idx],
  }));
}

/**
 * Evaluate a 5-wave impulse (`0-1-2-3-4-5`) starting at `startIdx` in `pivots`.
 * Strictly checks all 3 Elliott Wave Hard Rules in log space.
 */
function evaluateCompleteImpulse(
  pivots: ReadonlyArray<ElliottWavePivot>,
  startIdx: number,
): CandidateCount | null {
  if (startIdx + 5 >= pivots.length) return null;
  const slice = pivots.slice(startIdx, startIdx + 6);
  const [p0, p1, p2, p3, p4, p5] = slice;

  const isBull =
    p0.type === 'L' &&
    p1.type === 'H' &&
    p2.type === 'L' &&
    p3.type === 'H' &&
    p4.type === 'L' &&
    p5.type === 'H';
  const isBear =
    p0.type === 'H' &&
    p1.type === 'L' &&
    p2.type === 'H' &&
    p3.type === 'L' &&
    p4.type === 'H' &&
    p5.type === 'L';

  if (!isBull && !isBear) return null;

  const sign = isBull ? 1 : -1;
  const w1 = sign * (p1.logPrice - p0.logPrice);
  const w2 = sign * (p1.logPrice - p2.logPrice);
  const w3 = sign * (p3.logPrice - p2.logPrice);
  const w4 = sign * (p3.logPrice - p4.logPrice);
  const w5 = sign * (p5.logPrice - p4.logPrice);

  if (w1 <= EPS || w2 <= EPS || w3 <= EPS || w4 <= EPS || w5 <= EPS) return null;

  // Hard Rule 1: Wave 2 never retraces beyond the start of Wave 1
  const r1Pass = sign * (p2.logPrice - p0.logPrice) > EPS;
  // Hard Rule 2: Wave 3 must exceed Wave 1 AND never be the shortest of W1, W3, W5 (in log space)
  const w3ExceedsW1 = sign * (p3.logPrice - p1.logPrice) > EPS;
  const w3NotShortest = w3 >= Math.min(w1, w5) - EPS;
  const r2Pass = w3ExceedsW1 && w3NotShortest;
  // Hard Rule 3: Wave 4 never enters the price territory of Wave 1
  const r3Pass = sign * (p4.logPrice - p1.logPrice) > EPS;
  // Wave 5 progression check:
  // - If Wave 5 is still developing (active leg), any valid move in W5 direction is allowed (still obeying R1/R2/R3).
  // - If Wave 5 is confirmed complete, require new extreme beyond W3 or valid truncation (>= 0.618 * W1).
  const w5Progress = p5.isDeveloping
    ? w5 > EPS
    : sign * (p5.logPrice - p3.logPrice) >= -EPS || w5 >= 0.618 * w1;

  if (!r1Pass || !r2Pass || !r3Pass || !w5Progress) return null;

  const r21 = w2 / w1;
  const r31 = w3 / w1;
  const r43 = w4 / w3;
  const r51 = w5 / w1;
  const w1to3 = sign * (p3.logPrice - p0.logPrice);
  const r5_13 = w1to3 > EPS ? w5 / w1to3 : 0;

  const s2 = scoreClosestTarget(r21, [0.382, 0.5, 0.618, 0.786], 0.35);
  const s3 = scoreClosestTarget(r31, [1.618, 2.0, 2.618], 0.95);
  const s4 = scoreClosestTarget(r43, [0.236, 0.382, 0.5], 0.28);
  const s5 = Math.max(
    scoreClosestTarget(r51, [0.618, 1.0, 1.618], 0.55),
    scoreClosestTarget(r5_13, [0.382, 0.618], 0.35),
  );
  // Guideline of alternation: W2 deep + W4 shallow, or W2 shallow + W4 deep
  const alternationBonus =
    (r21 >= 0.5 && r43 <= 0.382) || (r21 <= 0.382 && r43 >= 0.5) ? 6 : 0;

  const fibScore = Math.min(100, Math.round(s2 * 0.22 + s3 * 0.34 + s4 * 0.2 + s5 * 0.24 + alternationBonus));

  const fibRatios: FibRatioItem[] = [
    { label: 'W2 / W1', actual: r21, ideal: '0.382–0.618', score: s2 },
    { label: 'W3 / W1', actual: r31, ideal: '1.618–2.618', score: s3 },
    { label: 'W4 / W3', actual: r43, ideal: '0.236–0.382', score: s4 },
    { label: 'W5 / W1', actual: r51, ideal: '0.618–1.000', score: s5 },
  ];

  const hardRules: HardRuleCheck[] = [
    {
      id: 'R1',
      name: 'W2 ไม่หลุดจุดเริ่ม W1',
      passed: true,
      detail: `W2 retraced ${(r21 * 100).toFixed(1)}% ใน log space`,
    },
    {
      id: 'R2',
      name: 'W3 ไม่สั้นที่สุด (Log)',
      passed: true,
      detail: `W3/W1 = ${r31.toFixed(2)}×, W5/W1 = ${r51.toFixed(2)}×`,
    },
    {
      id: 'R3',
      name: 'W4 ไม่ซ้อนทับหัว W1',
      passed: true,
      detail: `W4 retraced ${(r43 * 100).toFixed(1)}% ของ W3`,
    },
  ];

  // If W3 < W1 in log space, W5 has an upper/lower cap so W3 never becomes the shortest wave
  const w5CapPrice = w3 < w1 - EPS ? Math.exp(p4.logPrice + sign * w3) : null;
  const isDev = p5.isDeveloping;
  const trailingPivotsLeft = pivots.length - 1 - (startIdx + 5);

  const invalidation: WaveInvalidation = {
    price: p4.price,
    upperCapPrice: isDev ? w5CapPrice : null,
    reasonTh: isDev
      ? w5CapPrice !== null
        ? isBull
          ? 'หลุดฐาน W4 หรือขึ้นเกินเพดาน W5 (เพราะ W3 < W1 ใน Log Space)'
          : 'ทะลุยอด W4 หรือลงเกินขอบ W5 (เพราะ W3 < W1 ใน Log Space)'
        : isBull
          ? 'ราคาหลุดฐาน Wave 4 จะทำลายโครงสร้างคลื่น 5 ที่กำลังก่อตัว'
          : 'ราคาทะลุยอด Wave 4 จะทำลายโครงสร้างคลื่น 5 ขาลง'
      : isBull
        ? 'จบชุด Impulse 1–5 ขาขึ้น — เฝ้าระวังรอบปรับฐาน A–B–C (แนวรับอ้างอิงฐาน W4)'
        : 'จบชุด Impulse 1–5 ขาลง — เฝ้าระวังรอบรีบาวด์ A–B–C (แนวต้านอ้างอิงยอด W4)',
  };

  // Projection zone: if W5 is still developing, project 0.618–1.0 of W1 from W4 (capped if W3 < W1)
  let projectionZone: WaveProjectionZone | null = null;
  if (isDev) {
    const rawMinLog = p4.logPrice + sign * (0.618 * w1);
    const rawMaxLog = p4.logPrice + sign * (1.0 * w1);
    const capLog = w3 < w1 - EPS ? p4.logPrice + sign * w3 : null;
    const boundedA = capLog !== null ? (isBull ? Math.min(rawMinLog, capLog) : Math.max(rawMinLog, capLog)) : rawMinLog;
    const boundedB = capLog !== null ? (isBull ? Math.min(rawMaxLog, capLog) : Math.max(rawMaxLog, capLog)) : rawMaxLog;
    const pA = Math.exp(boundedA);
    const pB = Math.exp(boundedB);
    projectionZone = {
      label: 'Study Fib W5 (0.618–1.0× W1)',
      minPrice: Math.min(pA, pB),
      maxPrice: Math.max(pA, pB),
    };
  } else {
    // Completed 5-wave: educational retracement zone (0.382–0.618 of 0->5 in log space)
    const totalImpulse = sign * (p5.logPrice - p0.logPrice);
    const pA = Math.exp(p5.logPrice - sign * 0.382 * totalImpulse);
    const pB = Math.exp(p5.logPrice - sign * 0.618 * totalImpulse);
    projectionZone = {
      label: 'Study Retrace 38.2%–61.8% (0→5)',
      minPrice: Math.min(pA, pB),
      maxPrice: Math.max(pA, pB),
    };
  }

  const dirLabelTh = isBull ? 'ขาขึ้น (Bullish)' : 'ขาลง (Bearish)';
  const currentWave = isDev ? 'Wave 5 (Developing)' : 'Wave 5 (Complete)';

  return {
    patternType: 'IMPULSE',
    direction: isBull ? 'BULLISH' : 'BEARISH',
    labeledWaves: withLabels(slice, ['0', '1', '2', '3', '4', '5']),
    hardRules,
    fibScore,
    fibRatios,
    invalidation,
    projectionZone,
    currentWave,
    isDevelopingLeg: isDev,
    summaryTh: isDev
      ? `โครงสร้าง Impulse 1–5 ${dirLabelTh} กำลังอยู่ในคลื่น 5 (ยังไม่ยืนยันจุดจบ) — Fib Score ${fibScore}/100`
      : `ครบโครงสร้าง Impulse 1–5 ${dirLabelTh} (ผ่าน Hard Rules ครบ 3 ข้อ) — Fib Score ${fibScore}/100`,
    rankScore: 115 + fibScore * 0.65 - trailingPivotsLeft * 45 + (isDev ? 4 : 0),
  };
}

/**
 * Evaluate a completed 5-wave Impulse immediately followed by Corrective A, A-B, or A-B-C
 * anchored at the right edge of the pivot list.
 */
function evaluateImpulseWithCorrection(
  pivots: ReadonlyArray<ElliottWavePivot>,
  startIdx: number,
): CandidateCount | null {
  const base = evaluateCompleteImpulse(pivots, startIdx);
  if (!base) return null;

  const p5Idx = startIdx + 5;
  const remaining = pivots.length - 1 - p5Idx;
  if (remaining < 1 || remaining > 3) return null;

  const isBullImpulse = base.direction === 'BULLISH';
  const corrSign = isBullImpulse ? -1 : 1; // Correction moves opposite to impulse
  const p0 = pivots[startIdx];
  const p5 = pivots[p5Idx];
  const pA = pivots[p5Idx + 1];
  const pB = remaining >= 2 ? pivots[p5Idx + 2] : null;
  const pC = remaining >= 3 ? pivots[p5Idx + 3] : null;

  // Validate Wave A moves opposite to Impulse
  const wA = corrSign * (pA.logPrice - p5.logPrice);
  if (wA <= EPS) return null;
  // Correction A should not erase entire 0->5 impulse unless extreme; still check reasonable direction
  const totalImpulse = Math.abs(p5.logPrice - p0.logPrice);
  const aRetrace = totalImpulse > EPS ? wA / totalImpulse : 0;

  const extraPivots: ElliottWavePivot[] = [pA];
  const extraLabels: WaveLabel[] = ['A'];
  const fibRatios: FibRatioItem[] = [
    ...base.fibRatios.slice(0, 3),
    {
      label: 'WA / (0→5)',
      actual: aRetrace,
      ideal: '0.236–0.500',
      score: scoreClosestTarget(aRetrace, [0.236, 0.382, 0.5], 0.3),
    },
  ];

  let currentWave = pA.isDeveloping ? 'Wave A (Developing)' : 'Wave A (Complete)';
  let isDev = pA.isDeveloping;
  let invPrice: number | null = p5.price;
  let invReasonTh = isBullImpulse
    ? 'ราคาทะลุยอด Wave 5 จะยกเลิกสมมติฐานการปรับฐาน A–B–C'
    : 'ราคาหลุดฐาน Wave 5 จะยกเลิกสมมติฐานการรีบาวด์ A–B–C';
  let projZone: WaveProjectionZone | null = null;
  let extraScore = fibRatios[fibRatios.length - 1].score;

  if (pB) {
    const wB = -corrSign * (pB.logPrice - pA.logPrice);
    if (wB <= EPS) return null;
    const rBA = wB / wA;
    // Standard Zigzag or Regular/Expanded Flat cap (B <= 1.382 * A)
    if (rBA > 1.382) return null;

    extraPivots.push(pB);
    extraLabels.push('B');
    const sB = scoreClosestTarget(rBA, [0.382, 0.5, 0.618, 0.786, 1.0], 0.32);
    fibRatios.push({ label: 'WB / WA', actual: rBA, ideal: '0.382–0.786', score: sB });
    extraScore = Math.round((extraScore + sB) / 2);
    currentWave = pB.isDeveloping ? 'Wave B (Developing)' : 'Wave B (Complete)';
    isDev = pB.isDeveloping;

    // Project Wave C = 0.618–1.0× WA from B in log space
    const c1 = Math.exp(pB.logPrice + corrSign * 0.618 * wA);
    const c2 = Math.exp(pB.logPrice + corrSign * 1.0 * wA);
    projZone = {
      label: 'Study Fib WC (0.618–1.0× WA)',
      minPrice: Math.min(c1, c2),
      maxPrice: Math.max(c1, c2),
    };
  }

  if (pB && pC) {
    const wC = corrSign * (pC.logPrice - pB.logPrice);
    if (wC <= EPS) return null;
    const rCA = wC / wA;
    if (!pC.isDeveloping && rCA < 0.382) return null;

    extraPivots.push(pC);
    extraLabels.push('C');
    const sC = scoreClosestTarget(rCA, [0.618, 1.0, 1.272, 1.618], 0.45);
    fibRatios.push({ label: 'WC / WA', actual: rCA, ideal: '0.618–1.618', score: sC });
    extraScore = Math.round((extraScore + sC) / 2);
    currentWave = pC.isDeveloping ? 'Wave C (Developing)' : 'Wave C (Complete)';
    isDev = pC.isDeveloping;
    invPrice = pB.price;
    invReasonTh = isBullImpulse
      ? 'ราคาทะลุยอด Wave B จะยืนยันการจบขาปรับฐาน C'
      : 'ราคาหลุดฐาน Wave B จะยืนยันการจบรอบรีบาวด์ C';

    if (!pC.isDeveloping) {
      projZone = null;
    }
  }

  const combinedFibScore = Math.round(base.fibScore * 0.65 + extraScore * 0.35);
  const labeledWaves: LabeledWavePoint[] = [
    ...base.labeledWaves,
    ...withLabels(extraPivots, extraLabels),
  ];

  const dirTh = isBullImpulse ? 'ปรับฐานหลัง Impulse ขาขึ้น' : 'รีบาวด์หลัง Impulse ขาลง';

  return {
    patternType: 'IMPULSE_WITH_CORRECTION',
    direction: isBullImpulse ? 'BEARISH' : 'BULLISH',
    labeledWaves,
    hardRules: [
      ...base.hardRules,
      {
        id: 'CORR',
        name: 'โครงสร้างปรับฐานหลัง W5',
        passed: true,
        detail: `ต่อเนื่องจาก Impulse 1–5 (${extraLabels.join('→')})`,
      },
    ],
    fibScore: combinedFibScore,
    fibRatios,
    invalidation: {
      price: invPrice,
      upperCapPrice: null,
      reasonTh: invReasonTh,
    },
    projectionZone: projZone,
    currentWave,
    isDevelopingLeg: isDev,
    summaryTh: `Impulse 1–5 ตามด้วยชุด ${extraLabels.join('-')} (${dirTh}) — ปัจจุบัน ${currentWave}`,
    rankScore: 132 + combinedFibScore * 0.65,
  };
}

/**
 * Evaluate a partial/developing Impulse (`0-1-2-3-4` or `0-1-2-3` or `0-1-2` + active leg)
 * ending strictly at the last pivot of the series.
 */
function evaluateDevelopingImpulse(
  pivots: ReadonlyArray<ElliottWavePivot>,
): CandidateCount | null {
  const n = pivots.length;
  const candidates: CandidateCount[] = [];

  // Case A: 5 pivots ending at right edge => 0-1-2-3-4 (Wave 4 developing or complete, awaiting Wave 5)
  if (n >= 5) {
    const slice = pivots.slice(n - 5, n);
    const [p0, p1, p2, p3, p4] = slice;
    const isBull =
      p0.type === 'L' && p1.type === 'H' && p2.type === 'L' && p3.type === 'H' && p4.type === 'L';
    const isBear =
      p0.type === 'H' && p1.type === 'L' && p2.type === 'H' && p3.type === 'L' && p4.type === 'H';

    if (isBull || isBear) {
      const sign = isBull ? 1 : -1;
      const w1 = sign * (p1.logPrice - p0.logPrice);
      const w2 = sign * (p1.logPrice - p2.logPrice);
      const w3 = sign * (p3.logPrice - p2.logPrice);
      const w4 = sign * (p3.logPrice - p4.logPrice);

      const r1Pass = sign * (p2.logPrice - p0.logPrice) > EPS;
      const w3ExceedsW1 = sign * (p3.logPrice - p1.logPrice) > EPS;
      const r3Pass = sign * (p4.logPrice - p1.logPrice) > EPS;

      if (w1 > EPS && w2 > EPS && w3 > EPS && w4 > EPS && r1Pass && w3ExceedsW1 && r3Pass) {
        const r21 = w2 / w1;
        const r31 = w3 / w1;
        const r43 = w4 / w3;
        const s2 = scoreClosestTarget(r21, [0.382, 0.5, 0.618, 0.786], 0.35);
        const s3 = scoreClosestTarget(r31, [1.618, 2.0, 2.618], 0.95);
        const s4 = scoreClosestTarget(r43, [0.236, 0.382, 0.5], 0.28);
        const fibScore = Math.round(s2 * 0.28 + s3 * 0.44 + s4 * 0.28);

        const w5CapPrice = w3 < w1 - EPS ? Math.exp(p4.logPrice + sign * w3) : null;
        const pMin = Math.exp(p4.logPrice + sign * 0.618 * w1);
        const pMax = Math.exp(p4.logPrice + sign * 1.0 * w1);

        candidates.push({
          patternType: 'IMPULSE',
          direction: isBull ? 'BULLISH' : 'BEARISH',
          labeledWaves: withLabels(slice, ['0', '1', '2', '3', '4']),
          hardRules: [
            {
              id: 'R1',
              name: 'W2 ไม่หลุดจุดเริ่ม W1',
              passed: true,
              detail: `W2 retraced ${(r21 * 100).toFixed(1)}% ใน log space`,
            },
            {
              id: 'R2',
              name: 'W3 ทะลุหัว W1 (รอ W5 ยืนยัน)',
              passed: true,
              detail:
                w3 < w1 - EPS
                  ? `W3/W1 = ${r31.toFixed(2)}× (<1.0× — W5 ห้ามยาวกว่า W3 ใน Log)`
                  : `W3/W1 = ${r31.toFixed(2)}× (W3 ยาวกว่า W1 แล้ว)`,
            },
            {
              id: 'R3',
              name: 'W4 ไม่ซ้อนทับหัว W1',
              passed: true,
              detail: `W4 retraced ${(r43 * 100).toFixed(1)}% ของ W3`,
            },
          ],
          fibScore,
          fibRatios: [
            { label: 'W2 / W1', actual: r21, ideal: '0.382–0.618', score: s2 },
            { label: 'W3 / W1', actual: r31, ideal: '1.618–2.618', score: s3 },
            { label: 'W4 / W3', actual: r43, ideal: '0.236–0.382', score: s4 },
          ],
          invalidation: {
            price: p1.price,
            upperCapPrice: w5CapPrice,
            reasonTh: isBull
              ? 'หาก Wave 4 หลุดลงมาซ้อนทับหัว Wave 1 จะผิดกฎข้อ 3 ทันที'
              : 'หาก Wave 4 เด้งทะลุฐาน Wave 1 จะผิดกฎข้อ 3 ทันที',
          },
          projectionZone: {
            label: 'Study Fib W5 (0.618–1.0× W1)',
            minPrice: Math.min(pMin, pMax),
            maxPrice: Math.max(pMin, pMax),
          },
          currentWave: p4.isDeveloping ? 'Wave 4 (Developing)' : 'Wave 4→5 (Active)',
          isDevelopingLeg: true,
          summaryTh: `Impulse ${isBull ? 'ขาขึ้น' : 'ขาลง'} กำลังก่อตัวในคลื่น 4 (ไม่ซ้อนทับหัว W1) — Fib Score ${fibScore}/100`,
          rankScore: 108 + fibScore * 0.6,
        });
      }
    }
  }

  // Case B: 4 pivots ending at right edge => 0-1-2-3 (Wave 3 developing)
  if (n >= 4) {
    const slice = pivots.slice(n - 4, n);
    const [p0, p1, p2, p3] = slice;
    const isBull = p0.type === 'L' && p1.type === 'H' && p2.type === 'L' && p3.type === 'H';
    const isBear = p0.type === 'H' && p1.type === 'L' && p2.type === 'H' && p3.type === 'L';

    if (isBull || isBear) {
      const sign = isBull ? 1 : -1;
      const w1 = sign * (p1.logPrice - p0.logPrice);
      const w2 = sign * (p1.logPrice - p2.logPrice);
      const w3 = sign * (p3.logPrice - p2.logPrice);
      const r1Pass = sign * (p2.logPrice - p0.logPrice) > EPS;
      const w3BeyondW1 = sign * (p3.logPrice - p1.logPrice) > EPS;

      if (w1 > EPS && w2 > EPS && w3 > EPS && r1Pass && w3BeyondW1) {
        const r21 = w2 / w1;
        const r31 = w3 / w1;
        const s2 = scoreClosestTarget(r21, [0.382, 0.5, 0.618, 0.786], 0.35);
        const s3 = scoreClosestTarget(r31, [1.618, 2.0, 2.618], 0.95);
        const fibScore = Math.round(s2 * 0.4 + s3 * 0.6);

        const pMin = Math.exp(p2.logPrice + sign * 1.618 * w1);
        const pMax = Math.exp(p2.logPrice + sign * 2.618 * w1);

        candidates.push({
          patternType: 'IMPULSE',
          direction: isBull ? 'BULLISH' : 'BEARISH',
          labeledWaves: withLabels(slice, ['0', '1', '2', '3']),
          hardRules: [
            {
              id: 'R1',
              name: 'W2 ไม่หลุดจุดเริ่ม W1',
              passed: true,
              detail: `W2 retraced ${(r21 * 100).toFixed(1)}% ใน log space`,
            },
            {
              id: 'R2',
              name: 'W3 ทะลุหัว W1 (กำลังก่อตัว)',
              passed: true,
              detail: `W3/W1 ปัจจุบัน = ${r31.toFixed(2)}×`,
            },
          ],
          fibScore,
          fibRatios: [
            { label: 'W2 / W1', actual: r21, ideal: '0.382–0.618', score: s2 },
            { label: 'W3 / W1', actual: r31, ideal: '1.618–2.618', score: s3 },
          ],
          invalidation: {
            price: p2.price,
            upperCapPrice: null,
            reasonTh: isBull
              ? 'หลุดฐาน Wave 2 จะยกเลิกสมมติฐานคลื่น 3 ขาขึ้น'
              : 'ทะลุยอด Wave 2 จะยกเลิกสมมติฐานคลื่น 3 ขาลง',
          },
          projectionZone: {
            label: 'Study Fib W3 (1.618–2.618× W1)',
            minPrice: Math.min(pMin, pMax),
            maxPrice: Math.max(pMin, pMax),
          },
          currentWave: p3.isDeveloping ? 'Wave 3 (Developing)' : 'Wave 3 (Active)',
          isDevelopingLeg: true,
          summaryTh: `Impulse ${isBull ? 'ขาขึ้น' : 'ขาลง'} กำลังอยู่ในคลื่น 3 (W3/W1 = ${r31.toFixed(2)}×) — Fib Score ${fibScore}/100`,
          rankScore: 95 + fibScore * 0.55,
        });
      }
    }
  }

  candidates.sort((a, b) => b.rankScore - a.rankScore);
  return candidates[0] ?? null;
}

/**
 * Evaluate a standalone Corrective A-B-C (`0 -> A -> B -> C`) ending at the right edge.
 */
function evaluateCorrectiveABC(
  pivots: ReadonlyArray<ElliottWavePivot>,
): CandidateCount | null {
  const n = pivots.length;
  if (n < 4) return null;

  const slice = pivots.slice(n - 4, n);
  const [p0, pA, pB, pC] = slice;
  const isBearABC = p0.type === 'H' && pA.type === 'L' && pB.type === 'H' && pC.type === 'L';
  const isBullABC = p0.type === 'L' && pA.type === 'H' && pB.type === 'L' && pC.type === 'H';

  if (!isBearABC && !isBullABC) return null;

  const sign = isBullABC ? 1 : -1;
  const wA = sign * (pA.logPrice - p0.logPrice);
  const wB = -sign * (pB.logPrice - pA.logPrice);
  const wC = sign * (pC.logPrice - pB.logPrice);

  if (wA <= EPS || wB <= EPS || wC <= EPS) return null;

  const rBA = wB / wA;
  const rCA = wC / wA;

  // Hard rule for Zigzag / Flat ABC: B <= 1.382 * A (otherwise impulse extension, not correction)
  if (rBA > 1.382) return null;
  // Completed C should reach at least 0.5 * A; developing C can be shorter
  if (!pC.isDeveloping && rCA < 0.5) return null;

  const isZigzag = rBA < 0.9;
  const styleLabel = isZigzag ? 'Zigzag' : 'Flat';

  const sB = isZigzag
    ? scoreClosestTarget(rBA, [0.382, 0.5, 0.618, 0.786], 0.3)
    : scoreClosestTarget(rBA, [0.9, 1.0, 1.236], 0.3);
  const sC = scoreClosestTarget(rCA, [0.618, 1.0, 1.272, 1.618], 0.45);
  const fibScore = Math.round(sB * 0.45 + sC * 0.55);

  const pMin = Math.exp(pB.logPrice + sign * 0.618 * wA);
  const pMax = Math.exp(pB.logPrice + sign * 1.0 * wA);

  const dirTh = isBearABC ? 'ปรับฐานขาลง' : 'รีบาวด์ขาขึ้น';
  const isDev = pC.isDeveloping;

  return {
    patternType: 'CORRECTIVE',
    direction: isBullABC ? 'BULLISH' : 'BEARISH',
    labeledWaves: withLabels(slice, ['0', 'A', 'B', 'C']),
    hardRules: [
      {
        id: 'ABC-B',
        name: `W-B อยู่ในกรอบ ${styleLabel}`,
        passed: true,
        detail: `WB/WA = ${(rBA * 100).toFixed(1)}% ใน log space`,
      },
      {
        id: 'ABC-C',
        name: 'W-C เดินทิศทางเดียวกับ W-A',
        passed: true,
        detail: `WC/WA = ${rCA.toFixed(2)}×`,
      },
    ],
    fibScore,
    fibRatios: [
      { label: 'WB / WA', actual: rBA, ideal: isZigzag ? '0.382–0.618' : '0.900–1.236', score: sB },
      { label: 'WC / WA', actual: rCA, ideal: '0.618–1.618', score: sC },
    ],
    invalidation: {
      price: pB.price,
      upperCapPrice: null,
      reasonTh: isBearABC
        ? 'ทะลุยอด Wave B จะยกเลิกขาลง Wave C'
        : 'หลุดฐาน Wave B จะยกเลิกขาขึ้น Wave C',
    },
    projectionZone: isDev
      ? {
          label: 'Study Fib WC (0.618–1.0× WA)',
          minPrice: Math.min(pMin, pMax),
          maxPrice: Math.max(pMin, pMax),
        }
      : null,
    currentWave: isDev ? 'Wave C (Developing)' : 'Wave C (Complete)',
    isDevelopingLeg: isDev,
    summaryTh: `โครงสร้าง Corrective A–B–C (${styleLabel} ${dirTh}) — ปัจจุบัน ${isDev ? 'กำลังอยู่ใน Wave C' : 'ครบ Wave C'} · Fib Score ${fibScore}/100`,
    rankScore: 98 + fibScore * 0.55,
  };
}

/**
 * Pure browser-side Elliott Wave Study Analyzer (Log Scale).
 * Strictly Study Only — never used for trade execution or signal gating.
 */
export function analyzeElliottWave(
  bars: ReadonlyArray<OHLCVBarPoint>,
  degree: ElliottDegree = 'minor',
): ElliottWaveResult {
  const cfg = ELLIOTT_DEGREE_CONFIGS[degree];
  const { validBars, hasNonPositive } = sanitizeBars(bars);

  const logAtr14 = computeLogAtr14(validBars, 14);
  const latestLogAtr14 = logAtr14.length > 0 ? logAtr14[logAtr14.length - 1] : 0;
  const latestThresholdLog = Math.max(latestLogAtr14 * cfg.atrMultiplier, cfg.minLogMove);
  const latestThresholdPct = (Math.exp(latestThresholdLog) - 1) * 100;

  const thresholds = {
    atrMultiplier: cfg.atrMultiplier,
    minPct: cfg.minPct,
    latestLogAtr14,
    latestThresholdPct,
  };

  // Low History Guard: < 250 bars => LOW_HIST
  if (validBars.length < MIN_ELLIOTT_HISTORY_BARS) {
    return {
      degree,
      status: 'LOW_HIST',
      barsCount: bars.length,
      validBarsCount: validBars.length,
      hasNonPositivePrices: hasNonPositive,
      lowConfidence: true,
      lowConfidenceReason: `ข้อมูลแท่งราคามีเพียง ${validBars.length} แท่ง (ต้องมีอย่างน้อย ${MIN_ELLIOTT_HISTORY_BARS} แท่งสำหรับการศึกษา Elliott Wave)`,
      patternType: 'NONE',
      direction: 'NEUTRAL',
      currentWave: 'LOW_HIST',
      isDevelopingLeg: false,
      summaryTh: `ข้อมูลประวัติไม่เพียงพอ (${validBars.length}/${MIN_ELLIOTT_HISTORY_BARS} แท่ง) — ข้ามการนับคลื่นเพื่อป้องกันผลคลาดเคลื่อน`,
      pivots: [],
      labeledWaves: [],
      hardRules: [],
      fibScore: 0,
      fibRatios: [],
      invalidation: {
        price: null,
        upperCapPrice: null,
        reasonTh: 'ข้อมูลไม่เพียงพอสำหรับคำนวณแนว Invalidation',
      },
      projectionZone: null,
      thresholds,
    };
  }

  const lowConfidence =
    degree === 'intermediate' && validBars.length < cfg.minRecommendedBars;
  const lowConfidenceReason = lowConfidence
    ? `ข้อมูล ${validBars.length} แท่ง (<${cfg.minRecommendedBars} แท่ง) — ระดับ Intermediate มีความเชื่อมั่นจำกัด`
    : null;

  const pivots = detectLogZigZagPivots(validBars, logAtr14, cfg);

  const candidates: CandidateCount[] = [];

  // 1. Complete 5-wave impulses ending at right edge OR followed by 1..3 corrective legs (A / A-B / A-B-C)
  for (let offset = 0; offset <= 3; offset++) {
    const startIdx = pivots.length - 6 - offset;
    if (startIdx < 0) continue;

    if (offset === 0) {
      const imp = evaluateCompleteImpulse(pivots, startIdx);
      if (imp) candidates.push(imp);
    } else {
      const impCorr = evaluateImpulseWithCorrection(pivots, startIdx);
      if (impCorr) candidates.push(impCorr);
    }
  }

  // 2. Developing Impulse (0-1-2-3-4 or 0-1-2-3) at right edge
  const devImp = evaluateDevelopingImpulse(pivots);
  if (devImp) candidates.push(devImp);

  // 3. Standalone Corrective A-B-C at right edge
  const abc = evaluateCorrectiveABC(pivots);
  if (abc) candidates.push(abc);

  candidates.sort((a, b) => b.rankScore - a.rankScore);
  const best = candidates[0] ?? null;

  if (!best) {
    return {
      degree,
      status: 'NO_CLEAR_PATTERN',
      barsCount: bars.length,
      validBarsCount: validBars.length,
      hasNonPositivePrices: hasNonPositive,
      lowConfidence,
      lowConfidenceReason,
      patternType: 'NONE',
      direction: 'NEUTRAL',
      currentWave: 'Unclassified',
      isDevelopingLeg: pivots.length > 0 ? pivots[pivots.length - 1].isDeveloping : false,
      summaryTh: `ยังไม่พบรูปแบบ Impulse 1–5 หรือ Corrective A–B–C ที่ผ่าน Hard Rules ครบถ้วนในระดับ ${cfg.label} (พบ ${pivots.length} จุดสวิง Log-ATR)`,
      pivots,
      labeledWaves: [],
      hardRules: [],
      fibScore: 0,
      fibRatios: [],
      invalidation: {
        price: null,
        upperCapPrice: null,
        reasonTh: 'ยังไม่มีโครงสร้างคลื่นที่ผ่านกฎหลักครบถ้วน',
      },
      projectionZone: null,
      thresholds,
    };
  }

  return {
    degree,
    status: 'OK',
    barsCount: bars.length,
    validBarsCount: validBars.length,
    hasNonPositivePrices: hasNonPositive,
    lowConfidence,
    lowConfidenceReason,
    patternType: best.patternType,
    direction: best.direction,
    currentWave: best.currentWave,
    isDevelopingLeg: best.isDevelopingLeg,
    summaryTh: best.summaryTh,
    pivots,
    labeledWaves: best.labeledWaves,
    hardRules: best.hardRules,
    fibScore: best.fibScore,
    fibRatios: best.fibRatios,
    invalidation: best.invalidation,
    projectionZone: best.projectionZone,
    thresholds,
  };
}
