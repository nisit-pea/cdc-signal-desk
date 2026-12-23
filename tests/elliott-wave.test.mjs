import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ELLIOTT_DEGREE_CONFIGS,
  MIN_ELLIOTT_HISTORY_BARS,
  analyzeElliottWave,
  hasInvalidLogPrices,
} from '../lib/elliott-wave.ts';

/**
 * Generate a synthetic daily OHLCV series interpolating in LOG space between waypoints.
 * Waypoints: Array<[barIndex, price]>, strictly increasing barIndex.
 */
function buildSeriesFromWaypoints(waypoints, spreadPct = 0.004) {
  const lastIdx = waypoints[waypoints.length - 1][0];
  const bars = [];
  const startMs = Date.UTC(2024, 0, 2);

  let seg = 0;
  for (let i = 0; i <= lastIdx; i++) {
    while (seg < waypoints.length - 2 && i > waypoints[seg + 1][0]) {
      seg++;
    }
    const [i0, p0] = waypoints[seg];
    const [i1, p1] = waypoints[seg + 1];
    const t = i1 === i0 ? 0 : (i - i0) / (i1 - i0);
    const logP = Math.log(p0) + t * (Math.log(p1) - Math.log(p0));
    const close = Math.exp(logP);

    // Ensure exact waypoint extremes hit high/low cleanly
    const isWaypoint = i === i0 || i === i1;
    const high = isWaypoint ? close : close * (1 + spreadPct);
    const low = isWaypoint ? close : close * (1 - spreadPct);
    const d = new Date(startMs + i * 86_400_000).toISOString().slice(0, 10);

    bars.push({
      time: d,
      open: close,
      high,
      low,
      close,
      adjClose: close,
      volume: 1_000_000,
      ema12: close,
      ema26: close,
      rsi14: 50,
      atr14: close * 0.01,
      cdcZone: 'GREEN',
      isFirstGreen: false,
      isFirstRed: false,
    });
  }
  return bars;
}

test('Low history guard: < 250 bars returns LOW_HIST', () => {
  const bars = buildSeriesFromWaypoints([
    [0, 100],
    [120, 120],
    [248, 110],
  ]);
  assert.equal(bars.length, 249);

  const resMinor = analyzeElliottWave(bars, 'minor');
  assert.equal(resMinor.status, 'LOW_HIST');
  assert.equal(resMinor.currentWave, 'LOW_HIST');
  assert.equal(resMinor.labeledWaves.length, 0);
  assert.equal(resMinor.lowConfidence, true);

  const resInter = analyzeElliottWave(bars, 'intermediate');
  assert.equal(resInter.status, 'LOW_HIST');
});

test('Low confidence flag: 250-499 bars sets lowConfidence=true for intermediate, false for minor', () => {
  const bars = buildSeriesFromWaypoints([
    [0, 100],
    [180, 100],
    [200, 130], // W1 (+30%)
    [220, 115], // W2
    [260, 175], // W3
    [280, 155], // W4 (> 130)
    [320, 210], // W5
  ]);
  assert.ok(bars.length >= MIN_ELLIOTT_HISTORY_BARS && bars.length < 500);

  const minor = analyzeElliottWave(bars, 'minor');
  const inter = analyzeElliottWave(bars, 'intermediate');

  assert.equal(minor.status, 'OK');
  assert.equal(minor.lowConfidence, false);

  assert.equal(inter.status, 'OK');
  assert.equal(inter.lowConfidence, true);
  assert.ok(inter.lowConfidenceReason && inter.lowConfidenceReason.includes('500'));
});

test('Full history (>= 500 bars, e.g. 1,000 bars): clears lowConfidence for intermediate', () => {
  const bars = buildSeriesFromWaypoints([
    [0, 80],
    [600, 100],
    [680, 135],
    [730, 118],
    [830, 185],
    [880, 160],
    [999, 225],
  ]);
  assert.equal(bars.length, 1000);

  const inter = analyzeElliottWave(bars, 'intermediate');
  assert.equal(inter.status, 'OK');
  assert.equal(inter.lowConfidence, false);
  assert.equal(inter.lowConfidenceReason, null);
});

test('Degree thresholds match spec: minor (2.5x, min 3%) & intermediate (4.5x, min 7%)', () => {
  assert.equal(ELLIOTT_DEGREE_CONFIGS.minor.atrMultiplier, 2.5);
  assert.ok(Math.abs(ELLIOTT_DEGREE_CONFIGS.minor.minLogMove - Math.log(1.03)) < 1e-12);
  assert.equal(ELLIOTT_DEGREE_CONFIGS.intermediate.atrMultiplier, 4.5);
  assert.ok(Math.abs(ELLIOTT_DEGREE_CONFIGS.intermediate.minLogMove - Math.log(1.07)) < 1e-12);
});

test('Non-positive price guard prevents NaN/Infinity and flags hasNonPositivePrices', () => {
  const bars = buildSeriesFromWaypoints([
    [0, 100],
    [260, 140],
  ]);
  bars[10].low = 0;
  bars[11].close = -5;

  assert.equal(hasInvalidLogPrices(bars), true);

  const res = analyzeElliottWave(bars, 'minor');
  assert.equal(res.hasNonPositivePrices, true);
  assert.equal(Number.isFinite(res.fibScore), true);
  assert.equal(Number.isFinite(res.thresholds.latestLogAtr14), true);
  assert.equal(Number.isFinite(res.thresholds.latestThresholdPct), true);
});

test('Valid Bullish Impulse 1-5 passes all 3 Hard Rules and scores high Fib in log space', () => {
  // Construct exact log-Fibonacci bullish impulse:
  // W1 = ln(1.30) = 0.26236
  // W2 = 0.50 * W1
  // W3 = 1.618 * W1
  // W4 = 0.382 * W3 (stays well above P1)
  // W5 = 1.00 * W1
  const y0 = Math.log(100);
  const w1 = Math.log(1.3);
  const y1 = y0 + w1;
  const y2 = y1 - 0.5 * w1;
  const w3 = 1.618 * w1;
  const y3 = y2 + w3;
  const y4 = y3 - 0.382 * w3;
  const y5 = y4 + 1.0 * w1;

  const bars = buildSeriesFromWaypoints([
    [0, 100],
    [160, 100],
    [190, Math.exp(y1)],
    [215, Math.exp(y2)],
    [260, Math.exp(y3)],
    [285, Math.exp(y4)],
    [320, Math.exp(y5)],
  ]);

  const res = analyzeElliottWave(bars, 'minor');
  assert.equal(res.status, 'OK');
  assert.equal(res.patternType, 'IMPULSE');
  assert.equal(res.direction, 'BULLISH');
  assert.deepEqual(
    res.labeledWaves.map((w) => w.label),
    ['0', '1', '2', '3', '4', '5'],
  );
  assert.ok(res.hardRules.every((r) => r.passed));
  assert.ok(res.fibScore >= 85, `Expected high fibScore >= 85, got ${res.fibScore}`);
});

test('Log-space Rule 2 enforcement: rejects impulse where W3 is shortest in LOG space even if NOT shortest in LINEAR space', () => {
  // P0 = 100 -> P1 = 160: linear +60, log = ln(1.6) = 0.4700
  // P2 = 130 (retrace, > P0)
  // P3 = 200: linear +70 (>60!), log = ln(200/130) = 0.4308 (< 0.4700!)
  // P4 = 180 (> P1 = 160, no overlap)
  // P5 = 290: linear +110, log = ln(290/180) = 0.4769 (> 0.4308!)
  // In linear space W3 (70) is NOT shortest; in log space W3 (0.4308) IS strictly shortest -> MUST NOT pass as 1-5 impulse!
  const bars = buildSeriesFromWaypoints([
    [0, 100],
    [180, 100],
    [200, 160],
    [220, 130],
    [250, 200],
    [270, 180],
    [310, 290],
  ]);

  const res = analyzeElliottWave(bars, 'minor');
  const labels = res.labeledWaves.map((w) => w.label);
  assert.notDeepEqual(
    labels,
    ['0', '1', '2', '3', '4', '5'],
    'Impulse with W3 shortest in log space must be rejected',
  );
});

test('Log-space W5 upper cap invalidation: when W3 < W1 and W5 is developing, upperCapPrice = exp(ln(P4) + W3)', () => {
  // P0 = 100 -> P1 = 160 (log W1 = 0.4700)
  // P2 = 130
  // P3 = 200 (log W3 = ln(200/130) = 0.4308 < W1)
  // P4 = 180 (> P1)
  // P5 (developing) = 240 (log W5 = ln(240/180) = 0.2877 < W3 -> still valid!)
  // Expected upperCapPrice = 180 * (200 / 130) = 276.9230769...
  const bars = buildSeriesFromWaypoints([
    [0, 100],
    [180, 100],
    [200, 160],
    [220, 130],
    [250, 200],
    [270, 180],
    [300, 240],
  ]);

  const res = analyzeElliottWave(bars, 'minor');
  assert.equal(res.status, 'OK');
  assert.equal(res.patternType, 'IMPULSE');
  assert.deepEqual(
    res.labeledWaves.map((w) => w.label),
    ['0', '1', '2', '3', '4', '5'],
  );
  assert.equal(res.isDevelopingLeg, true);
  assert.ok(res.invalidation.upperCapPrice !== null, 'Expected upperCapPrice when W3 < W1');
  const expectedCap = 180 * (200 / 130);
  assert.ok(
    Math.abs(res.invalidation.upperCapPrice - expectedCap) / expectedCap < 0.01,
    `Expected upperCapPrice ≈ ${expectedCap}, got ${res.invalidation.upperCapPrice}`,
  );
});

test('Hard Rule 3 (No W4/W1 overlap): rejects impulse when W4 enters W1 territory', () => {
  const bars = buildSeriesFromWaypoints([
    [0, 100],
    [180, 100],
    [200, 140], // W1
    [220, 118], // W2
    [255, 195], // W3
    [275, 135], // W4 overlaps W1 (135 < 140)!
    [310, 225], // W5
  ]);

  const res = analyzeElliottWave(bars, 'minor');
  const labels = res.labeledWaves.map((w) => w.label);
  assert.notDeepEqual(
    labels,
    ['0', '1', '2', '3', '4', '5'],
    'Impulse with W4 overlapping W1 must be rejected',
  );
});

test('Corrective A-B-C detection works cleanly in log space', () => {
  // Standalone Bearish Zigzag A-B-C after flat lead-in
  const bars = buildSeriesFromWaypoints([
    [0, 200],
    [200, 200], // P0 High
    [240, 150], // A (-25%)
    [270, 175], // B (~53% log retrace of A)
    [310, 130], // C (~1.03x log A)
  ]);

  const res = analyzeElliottWave(bars, 'minor');
  assert.equal(res.status, 'OK');
  assert.equal(res.patternType, 'CORRECTIVE');
  assert.equal(res.direction, 'BEARISH');
  assert.deepEqual(
    res.labeledWaves.map((w) => w.label),
    ['0', 'A', 'B', 'C'],
  );
  assert.ok(res.fibScore >= 60);
});

test('Impulse 1-5 followed by Corrective A-B-C is detected as IMPULSE_WITH_CORRECTION', () => {
  const y0 = Math.log(100);
  const w1 = Math.log(1.25);
  const y1 = y0 + w1;
  const y2 = y1 - 0.5 * w1;
  const w3 = 1.618 * w1;
  const y3 = y2 + w3;
  const y4 = y3 - 0.382 * w3;
  const y5 = y4 + 0.85 * w1;
  const wA = 0.382 * (y5 - y0);
  const yA = y5 - wA;
  const yB = yA + 0.5 * wA;
  const yC = yB - 1.0 * wA;

  const bars = buildSeriesFromWaypoints([
    [0, 100],
    [130, 100],
    [155, Math.exp(y1)],
    [175, Math.exp(y2)],
    [210, Math.exp(y3)],
    [230, Math.exp(y4)],
    [260, Math.exp(y5)],
    [285, Math.exp(yA)],
    [305, Math.exp(yB)],
    [335, Math.exp(yC)],
  ]);

  const res = analyzeElliottWave(bars, 'minor');
  assert.equal(res.status, 'OK');
  assert.equal(res.patternType, 'IMPULSE_WITH_CORRECTION');
  assert.deepEqual(
    res.labeledWaves.map((w) => w.label),
    ['0', '1', '2', '3', '4', '5', 'A', 'B', 'C'],
  );
});

test('Scale invariance across markets (sub-cent CRYPTO vs $100,000 BTC produces identical Fib score)', () => {
  const baseWaypoints = [
    [0, 1],
    [160, 1],
    [190, 1.3],
    [215, 1.14],
    [260, 1.75],
    [285, 1.52],
    [320, 1.98],
  ];

  const subCentBars = buildSeriesFromWaypoints(baseWaypoints.map(([i, p]) => [i, p * 0.000012]));
  const btcBars = buildSeriesFromWaypoints(baseWaypoints.map(([i, p]) => [i, p * 85000]));

  const resSub = analyzeElliottWave(subCentBars, 'minor');
  const resBtc = analyzeElliottWave(btcBars, 'minor');

  assert.equal(resSub.status, 'OK');
  assert.equal(resBtc.status, 'OK');
  assert.equal(resSub.patternType, resBtc.patternType);
  assert.deepEqual(
    resSub.labeledWaves.map((w) => w.label),
    resBtc.labeledWaves.map((w) => w.label),
  );
  assert.equal(resSub.fibScore, resBtc.fibScore);
});

test('Empty bars array returns LOW_HIST and hasInvalidLogPrices=true', () => {
  assert.equal(hasInvalidLogPrices([]), true);
  const res = analyzeElliottWave([], 'minor');
  assert.equal(res.status, 'LOW_HIST');
  assert.equal(res.validBarsCount, 0);
});

test('Hard Rule 1 (W2 never breaks below start of W1): rejects violating impulse', () => {
  const bars = buildSeriesFromWaypoints([
    [0, 100],
    [180, 100], // P0
    [200, 130], // P1
    [220, 95],  // P2 breaks below P0 (95 < 100)!
    [260, 170], // P3
    [280, 150], // P4
    [315, 205], // P5
  ]);

  const res = analyzeElliottWave(bars, 'minor');
  assert.notDeepEqual(
    res.labeledWaves.map((w) => w.label),
    ['0', '1', '2', '3', '4', '5'],
    'Impulse with W2 breaking below P0 must be rejected',
  );
});

test('Developing Wave 4 (0-1-2-3-4) partial leg detection works at right edge', () => {
  const bars = buildSeriesFromWaypoints([
    [0, 100],
    [180, 100], // 0
    [205, 132], // 1
    [225, 115], // 2 (> 100)
    [265, 185], // 3 (> 132)
    [290, 155], // 4 (developing pullback, > 132)
  ]);

  const res = analyzeElliottWave(bars, 'minor');
  assert.equal(res.status, 'OK');
  assert.equal(res.patternType, 'IMPULSE');
  assert.equal(res.direction, 'BULLISH');
  assert.equal(res.isDevelopingLeg, true);
  assert.deepEqual(
    res.labeledWaves.map((w) => w.label),
    ['0', '1', '2', '3', '4'],
  );
});

test('Bearish Impulse 1-5 passes all Hard Rules in log space', () => {
  const y0 = Math.log(200);
  const w1 = Math.log(1.25);
  const y1 = y0 - w1;
  const y2 = y1 + 0.5 * w1;
  const w3 = 1.618 * w1;
  const y3 = y2 - w3;
  const y4 = y3 + 0.382 * w3;
  const y5 = y4 - 1.0 * w1;

  const bars = buildSeriesFromWaypoints([
    [0, 200],
    [160, 200],
    [190, Math.exp(y1)],
    [215, Math.exp(y2)],
    [260, Math.exp(y3)],
    [285, Math.exp(y4)],
    [320, Math.exp(y5)],
  ]);

  const res = analyzeElliottWave(bars, 'minor');
  assert.equal(res.status, 'OK');
  assert.equal(res.patternType, 'IMPULSE');
  assert.equal(res.direction, 'BEARISH');
  assert.deepEqual(
    res.labeledWaves.map((w) => w.label),
    ['0', '1', '2', '3', '4', '5'],
  );
  assert.ok(res.hardRules.every((r) => r.passed));
});

