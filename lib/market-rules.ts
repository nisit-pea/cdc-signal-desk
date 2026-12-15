import type { CorporateActionGuard, CorporateActionItem, MarketCode } from './types';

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
  if (market === 'US') return 0.01;
  return getSetTickSize2026(price);
}

/**
 * Strictly floor a price (e.g., Stop Loss) to the nearest valid market tick.
 * Exact parity with `engine/market_rules.py` using integer scaling (x10,000)
 * to avoid IEEE-754 float division drift (e.g., 2.26 / 0.02).
 */
export function floorToValidTick(price: number, market: MarketCode): number {
  if (!Number.isFinite(price) || price <= 0) return 0.01;
  const tick = getTickSize(price, market);
  const scale = 10_000;
  const scaledPrice = Math.floor(price * scale + 1e-9);
  const scaledTick = Math.round(tick * scale);
  const floored = Math.floor(scaledPrice / scaledTick) * scaledTick;
  return Math.max(0.01, Number((floored / scale).toFixed(2)));
}

/**
 * Board Lot Size:
 * - SET < 500 THB  -> 100 shares
 * - SET >= 500 THB -> 50 shares
 * - US             -> 1 share
 */
export function getBoardLotSize(rawPrice: number, market: MarketCode): number {
  if (market === 'US') return 1;
  return rawPrice >= 500.0 ? 50 : 100;
}

export function floorToBoardLot(
  rawShares: number,
  rawPrice: number,
  market: MarketCode,
  enforceSetLot = true,
): number {
  const safeShares = Math.max(0, Math.floor(rawShares));
  if (market === 'US' || !enforceSetLot) return safeShares;
  const lot = getBoardLotSize(rawPrice, market);
  return Math.floor(safeShares / lot) * lot;
}

export interface PositionSizingInput {
  entryPrice: number;
  stopLossPrice: number;
  portfolioCapital: number;
  riskPerTradePct: number;
  maxPositionPct: number;
  commissionPct: number; // One-way commission % (SET adds 7% VAT automatically)
  market: MarketCode;
  enforceSetLot: boolean;
  scaleInBlocked: boolean;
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
 * Full client-side ATR Position Sizing Calculator with exact parity to `engine/market_rules.py`,
 * plus round-trip commission & SET 7% VAT fee accounting.
 */
export function calculatePositionSizeWithFees(
  input: PositionSizingInput,
): PositionSizingOutput {
  const entry = Math.max(0.01, input.entryPrice);
  const stop = floorToValidTick(input.stopLossPrice, input.market);
  const entryTick = getTickSize(entry, input.market);
  const stopTick = getTickSize(stop, input.market);
  const boardLot = getBoardLotSize(entry, input.market);

  const riskPerShare = entry - stop;
  const isValid =
    riskPerShare > 0 &&
    input.portfolioCapital > 0 &&
    input.riskPerTradePct > 0 &&
    input.maxPositionPct > 0;
  const maxRiskBudget = Math.max(
    0,
    (input.portfolioCapital * input.riskPerTradePct) / 100,
  );

  // One-way effective fee rate: SET adds 7% VAT on broker commission
  const vatMult = input.market === 'SET' ? 1.07 : 1.0;
  const oneWayFeeRate = (Math.max(0, input.commissionPct) / 100) * vatMult;
  const roundTripFeePerShareAtStop = (entry + stop) * oneWayFeeRate;

  if (!isValid || input.scaleInBlocked) {
    return {
      entryPrice: Number(entry.toFixed(2)),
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
      riskPerShare: Number(Math.max(0, riskPerShare).toFixed(4)),
      breakEvenPrice: Number((entry * (1 + oneWayFeeRate * 2)).toFixed(2)),
      target2R: Number((entry + Math.max(0, riskPerShare) * 2).toFixed(2)),
      target3R: Number((entry + Math.max(0, riskPerShare) * 3).toFixed(2)),
      netProfit2R: 0,
      netProfit3R: 0,
      isValid,
      scaleInBlocked: input.scaleInBlocked,
    };
  }

  // Account for round-trip fee per share when sizing risk so net loss never exceeds 1R budget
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
    entryPrice: Number(entry.toFixed(2)),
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
    riskPerShare: Number(riskPerShare.toFixed(4)),
    breakEvenPrice: Number((entry * (1 + oneWayFeeRate * 2)).toFixed(2)),
    target2R: Number(target2R.toFixed(2)),
    target3R: Number(target3R.toFixed(2)),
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
