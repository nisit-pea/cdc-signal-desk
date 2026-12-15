export type MarketCode = 'SET' | 'US';
export type WatchlistMarket = 'SET' | 'US' | 'INDEX';

export type CDCZone =
  | 'GREEN'
  | 'YELLOW'
  | 'ORANGE'
  | 'RED'
  | 'LIGHT_BLUE'
  | 'BLUE';

export type RegimeState = 'BULLISH' | 'BEARISH';
export type BuyTriggerMode = 'CONSERVATIVE' | 'AGGRESSIVE';

export type ActiveSignal =
  | 'BUY_SIGNAL'
  | 'FIRST_GREEN_BUY'
  | 'RE_ENTRY'
  | 'WATCHING_BULL_DIV'
  | 'DIP_WATCHING'
  | 'BEAR_CAUTION'
  | 'EXIT_SIGNAL'
  | 'NEUTRAL';

export interface UserSettings {
  buyTriggerMode: BuyTriggerMode;
  pivotLbL: number;
  pivotLbR: number;
  bullMemoryBars: number;
  useRsiZoneFilter: boolean;
  atrStopMultiplier: number;
  atrCautionMultiplier: number;
  corpActionGuardEnabled: boolean;
  setCapitalThb: number;
  usCapitalUsd: number;
  usdThbRate: number;
  riskPerTradePct: number;
  maxPositionPct: number;
  setCommissionPct: number;
  usCommissionPct: number;
  roundSetLot: boolean;
  updatedAt?: string;
}

export interface CorporateActionItem {
  symbol: string;
  exDate: string; // YYYY-MM-DD
  actionType: 'XD' | 'SPLIT';
  detail: string;
  rawDropAmount?: number | null;
  splitFactor?: number | null;
}

export interface CorporateActionGuard {
  flaggedWithin14Days: boolean;
  isExDateToday: boolean;
  daysUntilExDate: number | null;
  action: CorporateActionItem | null;
  suppressStopAlert: boolean;
  badgeText: string | null;
}

export interface WatchlistItemState {
  symbol: string;
  name: string;
  thaiName: string;
  market: WatchlistMarket;
  sector: string;
  currency: 'THB' | 'USD';
  lastTradeDate: string;
  lastRawClose: number;
  pctChange: number;
  ema12: number;
  ema26: number;
  cdcZone: CDCZone;
  regimeState: RegimeState;
  rsi14: number;
  atr14: number;
  bullDivMemory: boolean;
  pivotLowPrice: number | null;
  memoryBarsRemaining: number;
  hiddenBullDetected: boolean;
  bearDivCaution: boolean;
  activeSignal: ActiveSignal;
  suggestedStopLoss: number;
  effectiveTickSize: number;
  boardLotSize: number;
  corporateActionGuard: CorporateActionGuard;
}

export interface OHLCVBarPoint {
  time: string; // YYYY-MM-DD
  open: number;
  high: number;
  low: number;
  close: number;
  adjClose: number;
  volume: number;
  ema12: number | null;
  ema26: number | null;
  rsi14: number | null;
  atr14: number | null;
  cdcZone: CDCZone;
  isFirstGreen: boolean;
  isFirstRed: boolean;
}

export interface DivergenceMarker {
  id: string;
  type: 'regular_bull' | 'hidden_bull' | 'regular_bear';
  label: 'Bull Div Confirmed' | 'Hidden Bull Div' | 'Bear Div Caution';
  pivot1Time: string;
  pivot2Time: string;
  confirmTime: string;
  pivot1RawPrice: number;
  pivot2RawPrice: number;
  pivot1Rsi: number;
  pivot2Rsi: number;
  barsBetween: number;
}

export interface SignalLogRow {
  id: string;
  symbol: string;
  market: WatchlistMarket;
  currency: 'THB' | 'USD';
  tradeDate: string;
  signalType: string;
  cdcZone: CDCZone;
  triggerPrice: number;
  suggestedStopLoss: number | null;
  rsi14: number;
  atr14: number;
  notes: string;
}

export interface MarketIndexSummary {
  symbol: string;
  label: string;
  marketLabel: string;
  lastTradeDate: string;
  lastRawClose: number;
  pctChange: number;
  ema12: number;
  ema26: number;
  cdcZone: CDCZone;
  regimeState: RegimeState;
  rsi14: number;
}

export interface DashboardPayload {
  source: 'postgres' | 'fallback';
  lastUpdated: string;
  indices: {
    setIndex: MarketIndexSummary;
    sp500: MarketIndexSummary;
  };
  kpis: {
    buySignalCount: number;
    watchingBullDivCount: number;
    bearCautionCount: number;
    exitSignalCount: number;
  };
  zoneDistribution: Array<{
    zone: CDCZone;
    count: number;
  }>;
  actionableFeed: WatchlistItemState[];
  totalSymbols: number;
}

export interface StockDeepDivePayload {
  source: 'postgres' | 'fallback';
  stock: WatchlistItemState;
  bars: OHLCVBarPoint[];
  divergences: DivergenceMarker[];
  recentSignals: SignalLogRow[];
  settings: UserSettings;
  allSymbols: Array<{
    symbol: string;
    market: WatchlistMarket;
    cdcZone: CDCZone;
  }>;
}
