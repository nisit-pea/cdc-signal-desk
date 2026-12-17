import type { CorporateActionGuard, CorporateActionItem, MarketCode } from './types';

export const CRYPTO_TICK_SIZE = 1e-8;
export const GOLD_TICK_SIZE = 0.1; // COMEX Gold (GC=F) $0.10/oz tick
export const US_QTY_STEP = 0.000001; // 6 decimal places (Dime! fractional)
export const CRYPTO_QTY_STEP = 0.00000001; // 8 decimal places
export const GOLD_QTY_STEP = 0.01; // 0.01 oz step for spot/cash sizing

/**
 * ตาราง Tick Size ใหม่ ตลท. (SET) มีผล 16 พฤศจิกายน 2569 (16 Nov 2026):
 * - < 2.00:          0.01
 * - 2.00 – < 5.00:   0.02
 * - 5.00 – < 10.00:  0.02  (เกณฑ์ใหม่)
 * - 10.00 – < 25.00: 0.05  (เกณฑ์ใหม่)
 * - 25.00 – < 50.00: 0.10  (เกณฑ์ใหม่)
 * - 50.00 – < 100:   0.25
 * - 100 – < 200:     0.50
 * - 200 – < 400:     1.00
 * - >= 400:          2.00
 * US Equities:       0.01
 * CRYPTO:            0.00000001 (NUMERIC(18, 8), minimum floor 1e-8)
 */
export function getSetTickSize2026(price: number): number {
  if (price < 2.0) return 0.01;
  if (price < 5.0) return 0.02;
  if (price < 10.0) return 0.02;
  if (price < 25.0) return 0.05;
  if (price < 50.0) return 0.1;
  if (price < 100.0) return 0.25;
  if (price < 200.0) return 0.5;
  if (price < 400.0) return 1.0;
  return 2.0;
}

export function getTickSize(price: number, market: MarketCode): number {
  if (market === 'CRYPTO') return CRYPTO_TICK_SIZE;
  if (market === 'GOLD') return GOLD_TICK_SIZE;
  if (market === 'US') return 0.01;
  return getSetTickSize2026(price);
}

/**
 * Strictly floor a price (e.g., Stop Loss) to the nearest valid market tick.
 * Exact parity with `engine/market_rules.py`:
 * - CRYPTO uses 1e-8 scaling (never clamped to 0.01).
 * - SET/US use integer scaling (x10,000) to avoid IEEE-754 float drift.
 */
export function floorToValidTick(price: number, market: MarketCode): number {
  if (market === 'CRYPTO') {
    if (!Number.isFinite(price) || price <= 0) return CRYPTO_TICK_SIZE;
    const scaled = Math.floor(Number((price * 1e8).toPrecision(15)));
    return Math.max(CRYPTO_TICK_SIZE, Number((scaled / 1e8).toFixed(8)));
  }

  const minFloor = market === 'GOLD' ? GOLD_TICK_SIZE : 0.01;
  if (!Number.isFinite(price) || price <= 0) return minFloor;
  const tick = getTickSize(price, market);
  const scale = 10_000;
  const scaledPrice = Math.floor(price * scale + 1e-9);
  const scaledTick = Math.round(tick * scale);
  const floored = Math.floor(scaledPrice / scaledTick) * scaledTick;
  return Math.max(minFloor, Number((floored / scale).toFixed(2)));
}

export function getQtyStep(rawPrice: number, market: MarketCode): number {
  if (market === 'CRYPTO') return CRYPTO_QTY_STEP;
  if (market === 'GOLD') return GOLD_QTY_STEP;
  if (market === 'US') return US_QTY_STEP;
  return rawPrice >= 500.0 ? 50 : 100;
}

/**
 * Board Lot / qty_step:
 * - SET < 500 THB  -> 100 shares (dynamic)
 * - SET >= 500 THB -> 50 shares (dynamic)
 * - US             -> 0.000001 (fractional)
 * - CRYPTO         -> 0.00000001
 */
export function getBoardLotSize(rawPrice: number, market: MarketCode): number {
  return getQtyStep(rawPrice, market);
}

export function floorToQtyStep(rawQty: number, step: number): number {
  if (!Number.isFinite(rawQty) || rawQty <= 0 || !Number.isFinite(step) || step <= 0) {
    return 0;
  }
  const units = Math.floor(Number((rawQty / step).toPrecision(15)));
  return Number((units * step).toFixed(8));
}

export function floorToBoardLot(
  rawShares: number,
  rawPrice: number,
  market: MarketCode,
  enforceSetLot = true,
  qtyStep?: number,
): number {
  if (market === 'SET') {
    if (!Number.isFinite(rawShares) || rawShares <= 0) return 0;
    const safeShares = Math.floor(rawShares);
    if (!enforceSetLot) return safeShares;
    const lot = rawPrice >= 500.0 ? 50 : 100;
    return Math.floor(safeShares / lot) * lot;
  }

  const resolvedStep =
    qtyStep !== undefined && Number.isFinite(qtyStep) && qtyStep > 0
      ? qtyStep
      : getQtyStep(rawPrice, market);
  return floorToQtyStep(rawShares, resolvedStep);
}

export interface PositionSizingInput {
  entryPrice: number;
  stopLossPrice: number;
  portfolioCapital: number;
  riskPerTradePct: number;
  maxPositionPct: number;
  commissionPct: number; // Net one-way commission % (per-side, parity with Python engine)
  market: MarketCode;
  enforceSetLot: boolean;
  scaleInBlocked: boolean;
  qtyStep?: number;
}

export interface PositionSizingOutput {
  entryPrice: number;
  stopLoss: number; // Strictly tick-floored
  entryTick: number;
  stopTick: number;
  boardLot: number;
  shares: number;
  positionValue: number;
  maxRiskBudget: number;
  priceRiskAmount: number;
  roundTripFeeAmount: number;
  totalRiskWithFees: number;
  actualRiskPct: number;
  portfolioWeightPct: number;
  cappedByMaxPosition: boolean;
  stopDistancePct: number;
  riskPerShare: number;
  breakEvenPrice: number;
  target2R: number;
  target3R: number;
  netProfit2R: number;
  netProfit3R: number;
  isValid: boolean;
  scaleInBlocked: boolean;
}

/**
 * Full client-side ATR Position Sizing Calculator with parity to `engine/market_rules.py`,
 * plus round-trip net one-way commission accounting.
 */
export function calculatePositionSizeWithFees(
  input: PositionSizingInput,
): PositionSizingOutput {
  const isCrypto = input.market === 'CRYPTO';
  const floorMin = isCrypto ? CRYPTO_TICK_SIZE : input.market === 'GOLD' ? GOLD_TICK_SIZE : 0.01;
  const priceDecimals = isCrypto ? 8 : 2;
  const riskDecimals = isCrypto ? 8 : 4;

  const entry = Math.max(floorMin, input.entryPrice);
  const stop = floorToValidTick(input.stopLossPrice, input.market);
  const entryTick = getTickSize(entry, input.market);
  const stopTick = getTickSize(stop, input.market);
  const boardLot =
    input.market !== 'SET' && input.qtyStep !== undefined && input.qtyStep > 0
      ? input.qtyStep
      : getBoardLotSize(entry, input.market);

  const riskPerShare = entry - stop;
  const isValid =
    Number.isFinite(riskPerShare) &&
    riskPerShare > 0 &&
    input.portfolioCapital > 0 &&
    input.riskPerTradePct > 0 &&
    input.maxPositionPct > 0;
  const maxRiskBudget = Math.max(
    0,
    (input.portfolioCapital * input.riskPerTradePct) / 100,
  );

  // `*_commission_pct` in user_settings is already net 1-way (per-side)
  const oneWayFeeRate = Math.max(0, input.commissionPct) / 100;
  const roundTripFeePerShareAtStop = (entry + stop) * oneWayFeeRate;

  if (!isValid || input.scaleInBlocked) {
    return {
      entryPrice: Number(entry.toFixed(priceDecimals)),
      stopLoss: stop,
      entryTick,
      stopTick,
      boardLot,
      shares: 0,
      positionValue: 0,
      maxRiskBudget: Number(maxRiskBudget.toFixed(2)),
      priceRiskAmount: 0,
      roundTripFeeAmount: 0,
      totalRiskWithFees: 0,
      actualRiskPct: 0,
      portfolioWeightPct: 0,
      cappedByMaxPosition: false,
      stopDistancePct: entry > 0 ? Number((((entry - stop) / entry) * 100).toFixed(2)) : 0,
      riskPerShare: Number(Math.max(0, riskPerShare).toFixed(riskDecimals)),
      breakEvenPrice: Number((entry * (1 + oneWayFeeRate * 2)).toFixed(priceDecimals)),
      target2R: Number((entry + Math.max(0, riskPerShare) * 2).toFixed(priceDecimals)),
      target3R: Number((entry + Math.max(0, riskPerShare) * 3).toFixed(priceDecimals)),
      netProfit2R: 0,
      netProfit3R: 0,
      isValid,
      scaleInBlocked: input.scaleInBlocked,
    };
  }

  // Account for round-trip fee per unit when sizing risk so net loss never exceeds 1R budget
  const effectiveRiskPerShare = riskPerShare + roundTripFeePerShareAtStop;
  const sharesByRisk = maxRiskBudget / effectiveRiskPerShare;
  const maxPosBudget =
    input.portfolioCapital * (Math.min(input.maxPositionPct, 100) / 100);
  const sharesByCap = maxPosBudget / entry;
  const cappedByMaxPosition = sharesByCap < sharesByRisk;

  const shares = floorToBoardLot(
    Math.min(sharesByRisk, sharesByCap),
    entry,
    input.market,
    input.enforceSetLot,
    input.qtyStep,
  );

  const positionValue = shares * entry;
  const priceRiskAmount = shares * riskPerShare;
  const roundTripFeeAmount = shares * roundTripFeePerShareAtStop;
  const totalRiskWithFees = priceRiskAmount + roundTripFeeAmount;

  const target2R = entry + riskPerShare * 2;
  const target3R = entry + riskPerShare * 3;
  const feeAt2R = shares * (entry + target2R) * oneWayFeeRate;
  const feeAt3R = shares * (entry + target3R) * oneWayFeeRate;

  return {
    entryPrice: Number(entry.toFixed(priceDecimals)),
    stopLoss: stop,
    entryTick,
    stopTick,
    boardLot,
    shares,
    positionValue: Number(positionValue.toFixed(2)),
    maxRiskBudget: Number(maxRiskBudget.toFixed(2)),
    priceRiskAmount: Number(priceRiskAmount.toFixed(2)),
    roundTripFeeAmount: Number(roundTripFeeAmount.toFixed(2)),
    totalRiskWithFees: Number(totalRiskWithFees.toFixed(2)),
    actualRiskPct: Number(((totalRiskWithFees / input.portfolioCapital) * 100).toFixed(2)),
    portfolioWeightPct: Number(((positionValue / input.portfolioCapital) * 100).toFixed(2)),
    cappedByMaxPosition,
    stopDistancePct: Number((((entry - stop) / entry) * 100).toFixed(2)),
    riskPerShare: Number(riskPerShare.toFixed(riskDecimals)),
    breakEvenPrice: Number((entry * (1 + oneWayFeeRate * 2)).toFixed(priceDecimals)),
    target2R: Number(target2R.toFixed(priceDecimals)),
    target3R: Number(target3R.toFixed(priceDecimals)),
    netProfit2R: Number((shares * (target2R - entry) - feeAt2R).toFixed(2)),
    netProfit3R: Number((shares * (target3R - entry) - feeAt3R).toFixed(2)),
    isValid: true,
    scaleInBlocked: false,
  };
}

export function calendarDaysBetween(refIso: string, targetIso: string): number {
  const refMs = Date.parse(`${refIso}T00:00:00Z`);
  const tgtMs = Date.parse(`${targetIso}T00:00:00Z`);
  if (Number.isNaN(refMs) || Number.isNaN(tgtMs)) return 999;
  return Math.round((tgtMs - refMs) / (24 * 60 * 60 * 1000));
}

export function evaluateCorporateActionGuard(
  latestDate: string,
  actions: CorporateActionItem[] | undefined,
  enabled = true,
): CorporateActionGuard {
  if (!enabled || !actions || actions.length === 0) {
    return {
      flaggedWithin14Days: false,
      isExDateToday: false,
      daysUntilExDate: null,
      action: null,
      suppressStopAlert: false,
      badgeText: null,
    };
  }

  let closest: { action: CorporateActionItem; days: number } | null = null;
  for (const act of actions) {
    const days = calendarDaysBetween(latestDate, act.exDate);
    if (days >= 0 && days <= 14) {
      if (!closest || days < closest.days) {
        closest = { action: act, days };
      }
    }
  }

  if (!closest) {
    return {
      flaggedWithin14Days: false,
      isExDateToday: false,
      daysUntilExDate: null,
      action: null,
      suppressStopAlert: false,
      badgeText: null,
    };
  }

  const isExDateToday = closest.days === 0;
  const shortDate = closest.action.exDate.slice(5);
  return {
    flaggedWithin14Days: true,
    isExDateToday,
    daysUntilExDate: closest.days,
    action: closest.action,
    suppressStopAlert: isExDateToday,
    badgeText: isExDateToday
      ? `${closest.action.actionType} Today (${closest.action.detail})`
      : `${closest.action.actionType} in ${closest.days}d (${shortDate})`,
  };
}