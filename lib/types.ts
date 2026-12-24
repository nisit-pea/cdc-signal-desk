export type MarketCode = 'SET' | 'US' | 'CRYPTO' | 'GOLD';
export type WatchlistMarket = 'SET' | 'US' | 'CRYPTO' | 'GOLD' | 'INDEX';

export type CDCZone =
  | 'GREEN'
  | 'YELLOW'
  | 'ORANGE'
  | 'RED'
  | 'LIGHT_BLUE'
  | 'BLUE';

export type RegimeState = 'BULLISH' | 'BEARISH';
export type BuyTriggerMode = 'CONSERVATIVE' | 'AGGRESSIVE';
export type GateMode = 'A' | 'B' | 'C' | 'D';

// Phase 1 Types
export type RegimeLabel = 'TREND' | 'CHOP' | 'NEUTRAL';
export type WeeklySubstage =
  | '1A'
  | '1'
  | '1B'
  | '2A'
  | '2'
  | '2B'
  | '3A'
  | '3'
  | '3B'
  | '4';
export type GateStatus =
  | 'PASS'
  | 'CHOP_GATED'
  | 'STAGE_VETO'
  | 'BLACKOUT_XD'
  | 'BLACKOUT_SPLIT'
  | 'INSUFFICIENT_HISTORY';
export type SignalDirection = 'LONG' | 'SHORT' | 'NEUTRAL';
export type CorporateActionSource = 'YFINANCE' | 'MANUAL';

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
  // Phase 1 Additions (optional to keep fallback defaults compatible)
  cryptoCapitalUsd?: number;
  cryptoCommissionPct?: number;
  setDividendWhtPct?: number;
  usDividendWhtPct?: number;
  slippageBpsSet?: number;
  slippageBpsUs?: number;
  slippageBpsCrypto?: number;
  // Phase 4.3 Additions (Gold Spot / Cash Long-Only)
  goldCapitalUsd?: number;
  goldCommissionPct?: number;
  slippageBpsGold?: number;
  // Phase 4.4 Additions (Per-Market Entry Gate Policy)
  setGateMode?: GateMode;
  usGateMode?: GateMode;
  cryptoGateMode?: GateMode;
  goldGateMode?: GateMode;
  // Phase 5.2 Additions (Portfolio Heat Cap)
  maxPortfolioRiskPct?: number;
  // Phase 5.4 Additions (Per-Market Risk/Trade & ATR Stop Multiplier)
  setRiskPerTradePct?: number;
  usRiskPerTradePct?: number;
  cryptoRiskPerTradePct?: number;
  goldRiskPerTradePct?: number;
  setAtrStopMultiplier?: number;
  usAtrStopMultiplier?: number;
  cryptoAtrStopMultiplier?: number;
  goldAtrStopMultiplier?: number;
}

export interface CorporateActionItem {
  symbol: string;
  exDate: string; // YYYY-MM-DD
  actionType: 'XD' | 'SPLIT';
  detail: string;
  rawDropAmount?: number | null;
  splitFactor?: number | null;
  source?: CorporateActionSource;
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
  // Phase 1 Additions (read directly from PostgreSQL — Python is single source of truth)
  isTradable?: boolean;
  qtyStep?: number;
  chop14?: number | null;
  er20?: number | null;
  isSqueeze?: boolean | null;
  regimeLabel?: RegimeLabel | null;
  weeklyBarDate?: string | null;
  weeklyStage?: number | null;
  weeklySubstage?: WeeklySubstage | null;
  ema30W?: number | null;
  ema30SlopePct?: number | null;
  distFromMa30Pct?: number | null;
  s3SupportFloor?: number | null;
  intraweekFloorBreach?: boolean;
  volRatioW?: number | null;
  stageSizeMultLong?: number | null;
  stageSizeMultShortStudy?: number | null;
  gateStatus?: GateStatus | null;
  // Phase 3 Additions
  mansfieldRs?: number | null;
  mansfieldRsBenchmark?: string | null;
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
  // Phase 1 Additions
  direction?: SignalDirection | null;
  isExecutable?: boolean;
  blockReason?: string | null;
  weeklyStage?: number | null;
  weeklySubstage?: WeeklySubstage | null;
  stageSizeMult?: number | null;
  regimeLabel?: RegimeLabel | null;
  chop14?: number | null;
  er20?: number | null;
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

export interface SymbolFundamentals {
  symbol: string;
  market: 'SET' | 'US';
  priceCurrency: string;
  financialCurrency: string;
  mostRecentQuarter: string | null;
  fiscalYearEnd: string | null;
  // Valuation (6)
  marketCap: number | null;
  trailingPe: number | null;
  forwardPe: number | null;
  priceToBook: number | null;
  evToEbitda: number | null;
  evToRevenue: number | null;
  // Profitability (4, decimal fraction)
  operatingMargin: number | null;
  profitMargin: number | null;
  roe: number | null;
  roa: number | null;
  // Growth (2, decimal fraction)
  revenueGrowthYoy: number | null;
  earningsGrowthYoy: number | null;
  // Financial Health & Cash Flow (7)
  totalCash: number | null;
  totalDebt: number | null;
  debtToEquity: number | null;
  currentRatio: number | null;
  operatingCashFlow: number | null;
  freeCashFlow: number | null;
  dividendYield: number | null;
  // Metadata
  firstSyncedAt: string | null;
  updatedAt: string | null;
  fetchStatus: 'OK' | 'EMPTY' | 'ERROR';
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
  fundamentals?: SymbolFundamentals | null;
}