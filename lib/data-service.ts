import { computeFullSymbolBundle, type RawBarInput } from './cdc-engine';
import { dbQueryStrict, hasDatabaseUrl } from './db';
import {
  addFallbackSymbol,
  computeFallbackBundles,
  getFallbackSettings,
  removeFallbackSymbol,
  updateFallbackSettings,
} from './fallback-data';
import {
  CRYPTO_QTY_STEP,
  CRYPTO_TICK_SIZE,
  GOLD_QTY_STEP,
  GOLD_TICK_SIZE,
  US_QTY_STEP,
  evaluateCorporateActionGuard,
  floorToValidTick,
  getBoardLotSize,
  getTickSize,
} from './market-rules';
import type {
  ActiveSignal,
  CDCZone,
  CorporateActionItem,
  CorporateActionSource,
  DashboardPayload,
  GateMode,
  GateStatus,
  MarketCode,
  MarketIndexSummary,
  RegimeLabel,
  RegimeState,
  SignalDirection,
  SignalLogRow,
  StockDeepDivePayload,
  SymbolFundamentals,
  UserSettings,
  WatchlistItemState,
  WatchlistMarket,
  WeeklySubstage,
} from './types';
import { CDC_ZONE_ORDER, DEFAULT_USER_SETTINGS } from './zones';

function toIsoDate(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'string') return val.slice(0, 10);
  return new Date().toISOString().slice(0, 10);
}

function toNullableNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function toGateMode(val: unknown, fallback: GateMode): GateMode {
  const s = typeof val === 'string' ? val.trim().toUpperCase() : '';
  if (s === 'A' || s === 'B' || s === 'C' || s === 'D') return s;
  return fallback;
}

function getMarketRiskPerTradePct(settings: UserSettings, market: MarketCode): number {
  const base = settings.riskPerTradePct ?? 1.0;
  if (market === 'SET') return settings.setRiskPerTradePct ?? base;
  if (market === 'CRYPTO') return settings.cryptoRiskPerTradePct ?? 0.5;
  if (market === 'GOLD') return settings.goldRiskPerTradePct ?? base;
  return settings.usRiskPerTradePct ?? base;
}

function getMarketAtrStopMultiplier(settings: UserSettings, market: MarketCode): number {
  const base = settings.atrStopMultiplier ?? 2.0;
  if (market === 'SET') return settings.setAtrStopMultiplier ?? 2.5;
  if (market === 'US') return settings.usAtrStopMultiplier ?? 2.5;
  if (market === 'CRYPTO') return settings.cryptoAtrStopMultiplier ?? base;
  return settings.goldAtrStopMultiplier ?? base;
}

export async function getSettings(): Promise<{
  source: 'postgres' | 'fallback';
  settings: UserSettings;
}> {
  if (!hasDatabaseUrl()) {
    return { source: 'fallback', settings: getFallbackSettings() };
  }

  const res = await dbQueryStrict<{
    buy_trigger_mode: string;
    pivot_lbl: number;
    pivot_lbr: number;
    bull_memory_bars: number;
    use_rsi_zone_filter: boolean;
    atr_stop_multiplier: string;
    atr_caution_multiplier: string;
    corp_action_guard_enabled: boolean;
    set_capital_thb: string;
    us_capital_usd: string;
    usd_thb_rate: string;
    risk_per_trade_pct: string;
    max_position_pct: string;
    set_commission_pct: string;
    us_commission_pct: string;
    round_set_lot: boolean;
    updated_at: Date;
    crypto_capital_usd?: string | null;
    crypto_commission_pct?: string | null;
    set_dividend_wht_pct?: string | null;
    us_dividend_wht_pct?: string | null;
    slippage_bps_set?: number | null;
    slippage_bps_us?: number | null;
    slippage_bps_crypto?: number | null;
    gold_capital_usd?: string | null;
    gold_commission_pct?: string | null;
    slippage_bps_gold?: number | null;
    set_gate_mode?: string | null;
    us_gate_mode?: string | null;
    crypto_gate_mode?: string | null;
    gold_gate_mode?: string | null;
    max_portfolio_risk_pct?: string | null;
    set_risk_per_trade_pct?: string | null;
    us_risk_per_trade_pct?: string | null;
    crypto_risk_per_trade_pct?: string | null;
    gold_risk_per_trade_pct?: string | null;
    set_atr_stop_multiplier?: string | null;
    us_atr_stop_multiplier?: string | null;
    crypto_atr_stop_multiplier?: string | null;
    gold_atr_stop_multiplier?: string | null;
  }>('SELECT * FROM user_settings WHERE id = 1 LIMIT 1');

  if (res.rows.length > 0) {
    const r = res.rows[0];
    return {
      source: 'postgres',
      settings: {
        buyTriggerMode: r.buy_trigger_mode === 'AGGRESSIVE' ? 'AGGRESSIVE' : 'CONSERVATIVE',
        pivotLbL: Number(r.pivot_lbl ?? DEFAULT_USER_SETTINGS.pivotLbL),
        pivotLbR: Number(r.pivot_lbr ?? DEFAULT_USER_SETTINGS.pivotLbR),
        bullMemoryBars: Number(r.bull_memory_bars ?? DEFAULT_USER_SETTINGS.bullMemoryBars),
        useRsiZoneFilter: Boolean(r.use_rsi_zone_filter ?? true),
        atrStopMultiplier: Number(r.atr_stop_multiplier ?? 2.0),
        atrCautionMultiplier: Number(r.atr_caution_multiplier ?? 1.5),
        corpActionGuardEnabled: Boolean(r.corp_action_guard_enabled ?? true),
        setCapitalThb: Number(r.set_capital_thb ?? 566000),
        usCapitalUsd: Number(r.us_capital_usd ?? 18350),
        usdThbRate: Number(r.usd_thb_rate ?? DEFAULT_USER_SETTINGS.usdThbRate),
        riskPerTradePct: Number(r.risk_per_trade_pct ?? 1.0),
        maxPositionPct: Number(r.max_position_pct ?? DEFAULT_USER_SETTINGS.maxPositionPct),
        setCommissionPct: Number(r.set_commission_pct ?? 0.075),
        usCommissionPct: Number(r.us_commission_pct ?? 0.15),
        roundSetLot: Boolean(r.round_set_lot ?? true),
        updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
        cryptoCapitalUsd: Number(r.crypto_capital_usd ?? 4780),
        cryptoCommissionPct: Number(r.crypto_commission_pct ?? 0.25),
        setDividendWhtPct: Number(r.set_dividend_wht_pct ?? 10),
        usDividendWhtPct: Number(r.us_dividend_wht_pct ?? 15),
        slippageBpsSet: Number(r.slippage_bps_set ?? 5),
        slippageBpsUs: Number(r.slippage_bps_us ?? 5),
        slippageBpsCrypto: Number(r.slippage_bps_crypto ?? 10),
        goldCapitalUsd: Number(r.gold_capital_usd ?? 19460),
        goldCommissionPct: Number(r.gold_commission_pct ?? 0.1),
        slippageBpsGold: Number(r.slippage_bps_gold ?? 5),
        setGateMode: toGateMode(r.set_gate_mode, 'B'),
        usGateMode: toGateMode(r.us_gate_mode, 'C'),
        cryptoGateMode: toGateMode(r.crypto_gate_mode, 'A'),
        goldGateMode: toGateMode(r.gold_gate_mode, 'B'),
        maxPortfolioRiskPct: Number(r.max_portfolio_risk_pct ?? 6.0),
        setRiskPerTradePct: Number(r.set_risk_per_trade_pct ?? r.risk_per_trade_pct ?? 1.0),
        usRiskPerTradePct: Number(r.us_risk_per_trade_pct ?? r.risk_per_trade_pct ?? 1.0),
        cryptoRiskPerTradePct: Number(r.crypto_risk_per_trade_pct ?? 0.5),
        goldRiskPerTradePct: Number(r.gold_risk_per_trade_pct ?? r.risk_per_trade_pct ?? 1.0),
        setAtrStopMultiplier: Number(r.set_atr_stop_multiplier ?? 2.5),
        usAtrStopMultiplier: Number(r.us_atr_stop_multiplier ?? 2.5),
        cryptoAtrStopMultiplier: Number(r.crypto_atr_stop_multiplier ?? r.atr_stop_multiplier ?? 2.0),
        goldAtrStopMultiplier: Number(r.gold_atr_stop_multiplier ?? r.atr_stop_multiplier ?? 2.0),
      },
    };
  }

  return {
    source: 'postgres',
    settings: {
      ...DEFAULT_USER_SETTINGS,
      setCapitalThb: 566000,
      usCapitalUsd: 18350,
      riskPerTradePct: 1.0,
      setCommissionPct: 0.075,
      usCommissionPct: 0.15,
      cryptoCapitalUsd: 4780,
      cryptoCommissionPct: 0.25,
      setDividendWhtPct: 10,
      usDividendWhtPct: 15,
      slippageBpsSet: 5,
      slippageBpsUs: 5,
      slippageBpsCrypto: 10,
      goldCapitalUsd: 19460,
      goldCommissionPct: 0.1,
      slippageBpsGold: 5,
      setGateMode: 'B',
      usGateMode: 'C',
      cryptoGateMode: 'A',
      goldGateMode: 'B',
      maxPortfolioRiskPct: 6.0,
      setRiskPerTradePct: 1.0,
      usRiskPerTradePct: 1.0,
      cryptoRiskPerTradePct: 0.5,
      goldRiskPerTradePct: 1.0,
      setAtrStopMultiplier: 2.5,
      usAtrStopMultiplier: 2.5,
      cryptoAtrStopMultiplier: 2.0,
      goldAtrStopMultiplier: 2.0,
    },
  };
}

export async function saveSettings(
  partial: Partial<UserSettings>,
): Promise<{ source: 'postgres' | 'fallback'; settings: UserSettings }> {
  const { settings: current } = await getSettings();
  const next: UserSettings = { ...current, ...partial };
  const minStopMult = Math.min(
    next.atrStopMultiplier,
    next.setAtrStopMultiplier ?? 2.5,
    next.usAtrStopMultiplier ?? 2.5,
    next.cryptoAtrStopMultiplier ?? next.atrStopMultiplier,
    next.goldAtrStopMultiplier ?? next.atrStopMultiplier,
  );
  if (next.atrCautionMultiplier >= minStopMult) {
    next.atrCautionMultiplier = Math.max(
      0.5,
      Number((minStopMult * 0.65).toFixed(2)),
    );
  }

  if (!hasDatabaseUrl()) {
    return { source: 'fallback', settings: updateFallbackSettings(next) };
  }

  await dbQueryStrict(
    `
    INSERT INTO user_settings (
      id, buy_trigger_mode, pivot_lbl, pivot_lbr, bull_memory_bars,
      use_rsi_zone_filter, atr_stop_multiplier, atr_caution_multiplier,
      corp_action_guard_enabled, set_capital_thb, us_capital_usd, usd_thb_rate,
      risk_per_trade_pct, max_position_pct, set_commission_pct, us_commission_pct,
      round_set_lot, crypto_capital_usd, crypto_commission_pct,
      set_dividend_wht_pct, us_dividend_wht_pct,
      slippage_bps_set, slippage_bps_us, slippage_bps_crypto,
      gold_capital_usd, gold_commission_pct, slippage_bps_gold,
      set_gate_mode, us_gate_mode, crypto_gate_mode, gold_gate_mode,
      max_portfolio_risk_pct,
      set_risk_per_trade_pct, us_risk_per_trade_pct, crypto_risk_per_trade_pct, gold_risk_per_trade_pct,
      set_atr_stop_multiplier, us_atr_stop_multiplier, crypto_atr_stop_multiplier, gold_atr_stop_multiplier,
      updated_at
    ) VALUES (
      1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
      $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31,
      $32, $33, $34, $35, $36, $37, $38, $39, NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      buy_trigger_mode = EXCLUDED.buy_trigger_mode,
      pivot_lbl = EXCLUDED.pivot_lbl,
      pivot_lbr = EXCLUDED.pivot_lbr,
      bull_memory_bars = EXCLUDED.bull_memory_bars,
      use_rsi_zone_filter = EXCLUDED.use_rsi_zone_filter,
      atr_stop_multiplier = EXCLUDED.atr_stop_multiplier,
      atr_caution_multiplier = EXCLUDED.atr_caution_multiplier,
      corp_action_guard_enabled = EXCLUDED.corp_action_guard_enabled,
      set_capital_thb = EXCLUDED.set_capital_thb,
      us_capital_usd = EXCLUDED.us_capital_usd,
      usd_thb_rate = EXCLUDED.usd_thb_rate,
      risk_per_trade_pct = EXCLUDED.risk_per_trade_pct,
      max_position_pct = EXCLUDED.max_position_pct,
      set_commission_pct = EXCLUDED.set_commission_pct,
      us_commission_pct = EXCLUDED.us_commission_pct,
      round_set_lot = EXCLUDED.round_set_lot,
      crypto_capital_usd = EXCLUDED.crypto_capital_usd,
      crypto_commission_pct = EXCLUDED.crypto_commission_pct,
      set_dividend_wht_pct = EXCLUDED.set_dividend_wht_pct,
      us_dividend_wht_pct = EXCLUDED.us_dividend_wht_pct,
      slippage_bps_set = EXCLUDED.slippage_bps_set,
      slippage_bps_us = EXCLUDED.slippage_bps_us,
      slippage_bps_crypto = EXCLUDED.slippage_bps_crypto,
      gold_capital_usd = EXCLUDED.gold_capital_usd,
      gold_commission_pct = EXCLUDED.gold_commission_pct,
      slippage_bps_gold = EXCLUDED.slippage_bps_gold,
      set_gate_mode = EXCLUDED.set_gate_mode,
      us_gate_mode = EXCLUDED.us_gate_mode,
      crypto_gate_mode = EXCLUDED.crypto_gate_mode,
      gold_gate_mode = EXCLUDED.gold_gate_mode,
      max_portfolio_risk_pct = EXCLUDED.max_portfolio_risk_pct,
      set_risk_per_trade_pct = EXCLUDED.set_risk_per_trade_pct,
      us_risk_per_trade_pct = EXCLUDED.us_risk_per_trade_pct,
      crypto_risk_per_trade_pct = EXCLUDED.crypto_risk_per_trade_pct,
      gold_risk_per_trade_pct = EXCLUDED.gold_risk_per_trade_pct,
      set_atr_stop_multiplier = EXCLUDED.set_atr_stop_multiplier,
      us_atr_stop_multiplier = EXCLUDED.us_atr_stop_multiplier,
      crypto_atr_stop_multiplier = EXCLUDED.crypto_atr_stop_multiplier,
      gold_atr_stop_multiplier = EXCLUDED.gold_atr_stop_multiplier,
      updated_at = NOW()
    `,
    [
      next.buyTriggerMode,
      next.pivotLbL,
      next.pivotLbR,
      next.bullMemoryBars,
      next.useRsiZoneFilter,
      next.atrStopMultiplier,
      next.atrCautionMultiplier,
      next.corpActionGuardEnabled,
      next.setCapitalThb,
      next.usCapitalUsd,
      next.usdThbRate,
      next.riskPerTradePct,
      next.maxPositionPct,
      next.setCommissionPct,
      next.usCommissionPct,
      next.roundSetLot,
      next.cryptoCapitalUsd ?? 4780,
      next.cryptoCommissionPct ?? 0.25,
      next.setDividendWhtPct ?? 10,
      next.usDividendWhtPct ?? 15,
      next.slippageBpsSet ?? 5,
      next.slippageBpsUs ?? 5,
      next.slippageBpsCrypto ?? 10,
      next.goldCapitalUsd ?? 19460,
      next.goldCommissionPct ?? 0.1,
      next.slippageBpsGold ?? 5,
      toGateMode(next.setGateMode, 'B'),
      toGateMode(next.usGateMode, 'C'),
      toGateMode(next.cryptoGateMode, 'A'),
      toGateMode(next.goldGateMode, 'B'),
      next.maxPortfolioRiskPct ?? 6.0,
      next.setRiskPerTradePct ?? next.riskPerTradePct ?? 1.0,
      next.usRiskPerTradePct ?? next.riskPerTradePct ?? 1.0,
      next.cryptoRiskPerTradePct ?? 0.5,
      next.goldRiskPerTradePct ?? next.riskPerTradePct ?? 1.0,
      next.setAtrStopMultiplier ?? 2.5,
      next.usAtrStopMultiplier ?? 2.5,
      next.cryptoAtrStopMultiplier ?? next.atrStopMultiplier ?? 2.0,
      next.goldAtrStopMultiplier ?? next.atrStopMultiplier ?? 2.0,
    ],
  );

  return { source: 'postgres', settings: { ...next, updatedAt: new Date().toISOString() } };
}

export async function getWatchlistStates(): Promise<{
  source: 'postgres' | 'fallback';
  items: WatchlistItemState[];
  indices: MarketIndexSummary[];
}> {
  const { settings } = await getSettings();

  if (!hasDatabaseUrl()) {
    const bundles = computeFallbackBundles(settings);
    const items: WatchlistItemState[] = [];
    const indices: MarketIndexSummary[] = [];

    for (const b of bundles) {
      if (b.state.market === 'INDEX') {
        indices.push({
          symbol: b.state.symbol,
          label: b.state.name,
          marketLabel: (b.state.symbol.includes('SET') || b.state.symbol.includes('TDEX')) ? 'ตลาดหุ้นไทย (SET)' : 'ตลาดหุ้นสหรัฐฯ (US)',
          lastTradeDate: b.state.lastTradeDate,
          lastRawClose: b.state.lastRawClose,
          pctChange: b.state.pctChange,
          ema12: b.state.ema12,
          ema26: b.state.ema26,
          cdcZone: b.state.cdcZone,
          regimeState: b.state.regimeState,
          rsi14: b.state.rsi14,
        });
      } else {
        items.push(b.state);
      }
    }

    return { source: 'fallback', items, indices };
  }

  const stateRes = await dbQueryStrict<{
    symbol: string;
    name: string;
    thai_name: string;
    market: WatchlistMarket;
    sector: string;
    currency: 'THB' | 'USD';
    is_tradable: boolean | null;
    qty_step: string | null;
    last_trade_date: Date | string | null;
    last_raw_close: string | null;
    pct_change: string | null;
    ema12: string | null;
    ema26: string | null;
    cdc_zone: CDCZone | null;
    regime_state: RegimeState | null;
    rsi14: string | null;
    atr14: string | null;
    bull_div_memory: boolean | null;
    pivot_low_price: string | null;
    memory_bars_remaining: number | null;
    hidden_bull_detected: boolean | null;
    bear_div_caution: boolean | null;
    active_signal: ActiveSignal | null;
    chop14: string | null;
    er20: string | null;
    is_squeeze: boolean | null;
    regime_label: RegimeLabel | null;
    weekly_bar_date: Date | string | null;
    weekly_stage: number | null;
    weekly_substage: WeeklySubstage | null;
    ema30_w: string | null;
    ema30_slope_pct: string | null;
    dist_from_ma30_pct: string | null;
    s3_support_floor: string | null;
    intraweek_floor_breach: boolean | null;
    vol_ratio_w: string | null;
    stage_size_mult_long: string | null;
    stage_size_mult_short_study: string | null;
    gate_status: GateStatus | null;
    mansfield_rs: string | null;
    mansfield_rs_benchmark: string | null;
  }>(
    `
    SELECT w.symbol, w.name, w.thai_name, w.market, w.sector, w.currency,
           w.is_tradable, w.qty_step,
           s.last_trade_date, s.last_raw_close, s.pct_change, s.ema12, s.ema26,
           s.cdc_zone, s.regime_state, s.rsi14, s.atr14, s.bull_div_memory,
           s.pivot_low_price, s.memory_bars_remaining, s.hidden_bull_detected,
           s.bear_div_caution, s.active_signal,
           s.chop14, s.er20, s.is_squeeze, s.regime_label,
           s.weekly_bar_date, s.weekly_stage, s.weekly_substage,
           s.ema30_w, s.ema30_slope_pct, s.dist_from_ma30_pct,
           s.s3_support_floor, s.intraweek_floor_breach, s.vol_ratio_w,
           s.stage_size_mult_long, s.stage_size_mult_short_study, s.gate_status,
           s.mansfield_rs, s.mansfield_rs_benchmark
    FROM watchlist_symbols w
    LEFT JOIN indicator_states s ON s.symbol = w.symbol
    WHERE w.is_active = TRUE
    ORDER BY w.market ASC, w.symbol ASC
    `,
  );

  const caRes = await dbQueryStrict<{
    symbol: string;
    ex_date: Date | string;
    action_type: 'XD' | 'SPLIT';
    detail: string;
    raw_drop_amount: string | null;
    split_factor: string | null;
    source: CorporateActionSource | null;
  }>(
    'SELECT symbol, ex_date, action_type, detail, raw_drop_amount, split_factor, source FROM corporate_actions',
  );

  const caMap = new Map<string, CorporateActionItem[]>();
  for (const r of caRes.rows) {
    const list = caMap.get(r.symbol) ?? [];
    list.push({
      symbol: r.symbol,
      exDate: toIsoDate(r.ex_date),
      actionType: r.action_type,
      detail: r.detail,
      rawDropAmount: toNullableNumber(r.raw_drop_amount),
      splitFactor: toNullableNumber(r.split_factor),
      source: r.source ?? 'YFINANCE',
    });
    caMap.set(r.symbol, list);
  }

  // For IPO / short-history symbols (< 250 bars) that have bars in `daily_ohlcv`
  // but no `indicator_states` row yet, load their bars in 1 batched query so the
  // Watchlist scanner displays real prices/CDC/RSI/ATR instead of $0.00.
  const unsyncedSymbols = stateRes.rows
    .filter((r) => r.market !== 'INDEX' && (r.last_trade_date === null || r.last_raw_close === null))
    .map((r) => r.symbol);

  const unsyncedOhlcvMap = new Map<string, RawBarInput[]>();
  if (unsyncedSymbols.length > 0) {
    const ohlcvRes = await dbQueryStrict<{
      symbol: string;
      trade_date: Date | string;
      raw_open: string;
      raw_high: string;
      raw_low: string;
      raw_close: string;
      adj_close: string;
      volume: string;
    }>(
      `
      SELECT symbol, trade_date, raw_open, raw_high, raw_low, raw_close, adj_close, volume
      FROM (
        SELECT symbol, trade_date, raw_open, raw_high, raw_low, raw_close, adj_close, volume,
               ROW_NUMBER() OVER (PARTITION BY symbol ORDER BY trade_date DESC) AS rn
        FROM daily_ohlcv
        WHERE symbol = ANY($1::text[])
      ) sub
      WHERE rn <= 400
      ORDER BY symbol ASC, trade_date ASC
      `,
      [unsyncedSymbols],
    );

    for (const row of ohlcvRes.rows) {
      const o = Number(row.raw_open);
      const h = Number(row.raw_high);
      const l = Number(row.raw_low);
      const c = Number(row.raw_close);
      const ac = Number(row.adj_close);
      const ratio = c > 0 ? ac / c : 1;
      const list = unsyncedOhlcvMap.get(row.symbol) ?? [];
      list.push({
        time: toIsoDate(row.trade_date),
        open: o,
        high: h,
        low: l,
        close: c,
        adjOpen: o * ratio,
        adjHigh: h * ratio,
        adjLow: l * ratio,
        adjClose: ac,
        volume: Number(row.volume ?? 0),
      });
      unsyncedOhlcvMap.set(row.symbol, list);
    }
  }

  const items: WatchlistItemState[] = [];
  const indices: MarketIndexSummary[] = [];

  for (const r of stateRes.rows) {
    const isSynced = r.last_trade_date !== null && r.last_raw_close !== null;
    const lastDate = isSynced ? toIsoDate(r.last_trade_date) : toIsoDate(new Date());
    const rawClose = isSynced ? Number(r.last_raw_close) : 0;
    const atr14 = isSynced ? Number(r.atr14 ?? 0) : 0;
    const cdcZone: CDCZone = r.cdc_zone ?? 'LIGHT_BLUE';
    const regimeState: RegimeState = r.regime_state ?? 'BEARISH';

    if (r.market === 'INDEX') {
      indices.push({
        symbol: r.symbol,
        label: r.name || r.symbol,
        marketLabel: (r.symbol.includes('SET') || r.symbol.includes('TDEX')) ? 'ตลาดหุ้นไทย (SET)' : 'ตลาดหุ้นสหรัฐฯ (US)',
        lastTradeDate: lastDate,
        lastRawClose: rawClose,
        pctChange: Number(r.pct_change ?? 0),
        ema12: Number(r.ema12 ?? 0),
        ema26: Number(r.ema26 ?? 0),
        cdcZone,
        regimeState,
        rsi14: Number(r.rsi14 ?? 50),
      });
      continue;
    }

    const mkt: MarketCode =
      r.market === 'SET' ? 'SET' : r.market === 'CRYPTO' ? 'CRYPTO' : r.market === 'GOLD' ? 'GOLD' : 'US';
    const dbQtyStep = toNullableNumber(r.qty_step);

    const unsyncedBars = !isSynced ? unsyncedOhlcvMap.get(r.symbol) : undefined;
    if (unsyncedBars && unsyncedBars.length > 0) {
      const effectiveSettings: UserSettings = {
        ...settings,
        riskPerTradePct: getMarketRiskPerTradePct(settings, mkt),
        atrStopMultiplier: getMarketAtrStopMultiplier(settings, mkt),
      };
      const bundle = computeFullSymbolBundle({
        symbol: r.symbol,
        name: r.name || r.symbol,
        thaiName: r.thai_name || r.name || r.symbol,
        market: r.market,
        sector: r.sector || (mkt === 'CRYPTO' ? 'Crypto' : mkt === 'GOLD' ? 'Gold & Commodities' : 'General'),
        currency: r.currency || (mkt === 'SET' ? 'THB' : 'USD'),
        rawBars: unsyncedBars,
        corporateActions: mkt === 'CRYPTO' || mkt === 'GOLD' ? [] : (caMap.get(r.symbol) ?? []),
        settings: effectiveSettings,
      });
      const resolvedQtyStep =
        mkt !== 'SET' && dbQtyStep !== null && dbQtyStep > 0
          ? dbQtyStep
          : bundle.state.boardLotSize;

      items.push({
        ...bundle.state,
        isTradable: r.is_tradable ?? true,
        qtyStep: resolvedQtyStep,
        boardLotSize: resolvedQtyStep,
        // Keep IPO (< 250 bars) blocked from active signals & entry gates
        activeSignal: 'NEUTRAL',
        bullDivMemory: false,
        pivotLowPrice: null,
        memoryBarsRemaining: 0,
        hiddenBullDetected: false,
        bearDivCaution: false,
        chop14: null,
        er20: null,
        isSqueeze: null,
        regimeLabel: null,
        weeklyBarDate: null,
        weeklyStage: null,
        weeklySubstage: null,
        ema30W: null,
        ema30SlopePct: null,
        distFromMa30Pct: null,
        s3SupportFloor: null,
        intraweekFloorBreach: false,
        volRatioW: null,
        stageSizeMultLong: null,
        stageSizeMultShortStudy: null,
        gateStatus: 'INSUFFICIENT_HISTORY',
        mansfieldRs: null,
        mansfieldRsBenchmark: null,
      });
      continue;
    }

    const minFloor = mkt === 'CRYPTO' ? CRYPTO_TICK_SIZE : mkt === 'GOLD' ? GOLD_TICK_SIZE : 0.01;
    const bearDivCaution = Boolean(r.bear_div_caution);
    const mktAtrStop = getMarketAtrStopMultiplier(settings, mkt);
    const mult = bearDivCaution
      ? Math.min(settings.atrCautionMultiplier, mktAtrStop)
      : mktAtrStop;
    const stop =
      isSynced && rawClose > 0
        ? floorToValidTick(Math.max(minFloor, rawClose - atr14 * mult), mkt)
        : 0;
    const safePriceForRules = rawClose > 0 ? rawClose : 1;
    const resolvedQtyStep =
      mkt !== 'SET' && dbQtyStep !== null && dbQtyStep > 0
        ? dbQtyStep
        : getBoardLotSize(safePriceForRules, mkt);

    items.push({
      symbol: r.symbol,
      name: r.name || r.symbol,
      thaiName: r.thai_name || r.name || r.symbol,
      market: r.market,
      sector: r.sector || (mkt === 'CRYPTO' ? 'Crypto' : mkt === 'GOLD' ? 'Gold & Commodities' : 'General'),
      currency: r.currency || (mkt === 'SET' ? 'THB' : 'USD'),
      isTradable: r.is_tradable ?? true,
      qtyStep: resolvedQtyStep,
      lastTradeDate: lastDate,
      lastRawClose: rawClose,
      pctChange: Number(r.pct_change ?? 0),
      ema12: Number(r.ema12 ?? 0),
      ema26: Number(r.ema26 ?? 0),
      cdcZone,
      regimeState,
      rsi14: Number(r.rsi14 ?? 50),
      atr14,
      bullDivMemory: Boolean(r.bull_div_memory),
      pivotLowPrice: toNullableNumber(r.pivot_low_price),
      memoryBarsRemaining: Number(r.memory_bars_remaining ?? 0),
      hiddenBullDetected: Boolean(r.hidden_bull_detected),
      bearDivCaution,
      activeSignal: r.active_signal ?? 'NEUTRAL',
      suggestedStopLoss: stop,
      effectiveTickSize: getTickSize(safePriceForRules, mkt),
      boardLotSize: resolvedQtyStep,
      corporateActionGuard: evaluateCorporateActionGuard(
        lastDate,
        mkt === 'CRYPTO' || mkt === 'GOLD' ? undefined : caMap.get(r.symbol),
        settings.corpActionGuardEnabled && mkt !== 'CRYPTO' && mkt !== 'GOLD',
      ),
      chop14: toNullableNumber(r.chop14),
      er20: toNullableNumber(r.er20),
      isSqueeze: r.is_squeeze ?? null,
      regimeLabel: r.regime_label ?? null,
      weeklyBarDate: r.weekly_bar_date ? toIsoDate(r.weekly_bar_date) : null,
      weeklyStage: r.weekly_stage ?? null,
      weeklySubstage: r.weekly_substage ?? null,
      ema30W: toNullableNumber(r.ema30_w),
      ema30SlopePct: toNullableNumber(r.ema30_slope_pct),
      distFromMa30Pct: toNullableNumber(r.dist_from_ma30_pct),
      s3SupportFloor: toNullableNumber(r.s3_support_floor),
      intraweekFloorBreach: Boolean(r.intraweek_floor_breach ?? false),
      volRatioW: toNullableNumber(r.vol_ratio_w),
      stageSizeMultLong: toNullableNumber(r.stage_size_mult_long),
      stageSizeMultShortStudy: toNullableNumber(r.stage_size_mult_short_study),
      gateStatus: r.gate_status ?? null,
      mansfieldRs: toNullableNumber(r.mansfield_rs),
      mansfieldRsBenchmark: r.mansfield_rs_benchmark ?? null,
    });
  }

  return { source: 'postgres', items, indices };
}

export async function getDashboardData(): Promise<DashboardPayload> {
  const { source, items, indices } = await getWatchlistStates();

  const fallbackBundles = indices.length < 2 ? computeFallbackBundles() : [];
  const findIdx = (matcher: (s: string) => boolean, fallbackSym: string): MarketIndexSummary => {
    const found = indices.find((x) => matcher(x.symbol));
    if (found) return found;
    const fb = fallbackBundles.find((b) => b.state.symbol === fallbackSym)?.state;
    return {
      symbol: fb?.symbol ?? fallbackSym,
      label: fb?.name ?? (fallbackSym.includes('SET') ? 'SET Index' : 'S&P 500'),
      marketLabel: (fallbackSym.includes('SET') || fallbackSym.includes('TDEX')) ? 'ตลาดหุ้นไทย (SET)' : 'ตลาดหุ้นสหรัฐฯ (US)',
      lastTradeDate: fb?.lastTradeDate ?? toIsoDate(new Date()),
      lastRawClose: fb?.lastRawClose ?? 0,
      pctChange: fb?.pctChange ?? 0,
      ema12: fb?.ema12 ?? 0,
      ema26: fb?.ema26 ?? 0,
      cdcZone: fb?.cdcZone ?? 'LIGHT_BLUE',
      regimeState: fb?.regimeState ?? 'BEARISH',
      rsi14: fb?.rsi14 ?? 50,
    };
  };

  const setIndex = findIdx((s) => s.includes('SET') || s.includes('TDEX'), 'TDEX.BK');
  const sp500 = findIdx((s) => s.includes('GSPC') || s.includes('SPX'), '^GSPC');

  const counts = new Map<CDCZone, number>(CDC_ZONE_ORDER.map((z) => [z, 0]));
  let buySignalCount = 0;
  let watchingBullDivCount = 0;
  let bearCautionCount = 0;
  let exitSignalCount = 0;

  for (const s of items) {
    counts.set(s.cdcZone, (counts.get(s.cdcZone) ?? 0) + 1);
    if (
      s.activeSignal === 'BUY_SIGNAL' ||
      s.activeSignal === 'FIRST_GREEN_BUY' ||
      s.activeSignal === 'RE_ENTRY'
    ) {
      buySignalCount++;
    }
    if (s.activeSignal === 'WATCHING_BULL_DIV' || s.bullDivMemory) {
      watchingBullDivCount++;
    }
    if (s.activeSignal === 'BEAR_CAUTION' || s.bearDivCaution) {
      bearCautionCount++;
    }
    if (s.activeSignal === 'EXIT_SIGNAL' || s.cdcZone === 'RED') {
      exitSignalCount++;
    }
  }

  const priority = (s: WatchlistItemState): number => {
    switch (s.activeSignal) {
      case 'BUY_SIGNAL':
        return 1;
      case 'FIRST_GREEN_BUY':
        return 2;
      case 'RE_ENTRY':
        return 3;
      case 'WATCHING_BULL_DIV':
        return 4;
      case 'BEAR_CAUTION':
        return 5;
      case 'EXIT_SIGNAL':
        return 6;
      case 'DIP_WATCHING':
        return 7;
      default:
        return s.cdcZone === 'BLUE' ? 8 : 9;
    }
  };

  const actionableFeed = [...items].sort((a, b) => priority(a) - priority(b));

  const syncedDates = [
    ...items.filter((s) => s.lastRawClose > 0).map((s) => s.lastTradeDate),
    ...(setIndex.lastRawClose > 0 ? [setIndex.lastTradeDate] : []),
    ...(sp500.lastRawClose > 0 ? [sp500.lastTradeDate] : []),
  ]
    .filter((d): d is string => Boolean(d))
    .sort();
  const latestUpdated =
    syncedDates.length > 0
      ? syncedDates[syncedDates.length - 1]
      : (items[0]?.lastTradeDate ?? setIndex.lastTradeDate);

  return {
    source,
    lastUpdated: latestUpdated,
    indices: { setIndex, sp500 },
    kpis: {
      buySignalCount,
      watchingBullDivCount,
      bearCautionCount,
      exitSignalCount,
    },
    zoneDistribution: CDC_ZONE_ORDER.map((zone) => ({
      zone,
      count: counts.get(zone) ?? 0,
    })),
    actionableFeed,
    totalSymbols: items.length,
  };
}

async function loadSymbolFundamentals(
  dbSymbol: string,
  market: WatchlistMarket,
  fallbackCurrency: 'THB' | 'USD',
): Promise<SymbolFundamentals | null> {
  if (market !== 'SET' && market !== 'US') return null;

  try {
    const res = await dbQueryStrict<{
      symbol: string;
      market: 'SET' | 'US';
      price_currency: string | null;
      financial_currency: string | null;
      most_recent_quarter: Date | string | null;
      fiscal_year_end: Date | string | null;
      market_cap: string | null;
      trailing_pe: string | null;
      forward_pe: string | null;
      price_to_book: string | null;
      ev_to_ebitda: string | null;
      ev_to_revenue: string | null;
      operating_margin: string | null;
      profit_margin: string | null;
      roe: string | null;
      roa: string | null;
      revenue_growth_yoy: string | null;
      earnings_growth_yoy: string | null;
      total_cash: string | null;
      total_debt: string | null;
      debt_to_equity: string | null;
      current_ratio: string | null;
      operating_cash_flow: string | null;
      free_cash_flow: string | null;
      dividend_yield: string | null;
      first_synced_at: Date | string | null;
      updated_at: Date | string | null;
      fetch_status: 'OK' | 'EMPTY' | 'ERROR';
    }>(
      `
      SELECT symbol, market, price_currency, financial_currency,
             TO_CHAR(most_recent_quarter, 'YYYY-MM-DD') AS most_recent_quarter,
             TO_CHAR(fiscal_year_end, 'YYYY-MM-DD') AS fiscal_year_end,
             market_cap, trailing_pe, forward_pe, price_to_book,
             ev_to_ebitda, ev_to_revenue,
             operating_margin, profit_margin, roe, roa,
             revenue_growth_yoy, earnings_growth_yoy,
             total_cash, total_debt, debt_to_equity, current_ratio,
             operating_cash_flow, free_cash_flow, dividend_yield,
             first_synced_at, updated_at, fetch_status
      FROM symbol_fundamentals
      WHERE symbol = $1
      LIMIT 1
      `,
      [dbSymbol],
    );

    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    const priceCurrency = (r.price_currency || fallbackCurrency).toUpperCase();
    const financialCurrency = (r.financial_currency || priceCurrency).toUpperCase();

    return {
      symbol: r.symbol,
      market: r.market,
      priceCurrency,
      financialCurrency,
      mostRecentQuarter: r.most_recent_quarter ? toIsoDate(r.most_recent_quarter) : null,
      fiscalYearEnd: r.fiscal_year_end ? toIsoDate(r.fiscal_year_end) : null,
      marketCap: toNullableNumber(r.market_cap),
      trailingPe: toNullableNumber(r.trailing_pe),
      forwardPe: toNullableNumber(r.forward_pe),
      priceToBook: toNullableNumber(r.price_to_book),
      evToEbitda: toNullableNumber(r.ev_to_ebitda),
      evToRevenue: toNullableNumber(r.ev_to_revenue),
      operatingMargin: toNullableNumber(r.operating_margin),
      profitMargin: toNullableNumber(r.profit_margin),
      roe: toNullableNumber(r.roe),
      roa: toNullableNumber(r.roa),
      revenueGrowthYoy: toNullableNumber(r.revenue_growth_yoy),
      earningsGrowthYoy: toNullableNumber(r.earnings_growth_yoy),
      totalCash: toNullableNumber(r.total_cash),
      totalDebt: toNullableNumber(r.total_debt),
      debtToEquity: toNullableNumber(r.debt_to_equity),
      currentRatio: toNullableNumber(r.current_ratio),
      operatingCashFlow: toNullableNumber(r.operating_cash_flow),
      freeCashFlow: toNullableNumber(r.free_cash_flow),
      dividendYield: toNullableNumber(r.dividend_yield),
      firstSyncedAt: r.first_synced_at ? toIsoDate(r.first_synced_at) : null,
      updatedAt: r.updated_at ? toIsoDate(r.updated_at) : null,
      fetchStatus: r.fetch_status ?? 'OK',
    };
  } catch (err) {
    console.warn(
      '[CDC Signal Desk Fundamentals Read Fallback]',
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

export async function getStockDeepDive(rawSymbol: string): Promise<StockDeepDivePayload | null> {
  const symbol = decodeURIComponent(rawSymbol).trim().toUpperCase();
  const { settings } = await getSettings();
  const { source, items } = await getWatchlistStates();

  const allSymbols = items.map((s) => ({
    symbol: s.symbol,
    market: s.market,
    cdcZone: s.cdcZone,
  }));

  if (source === 'postgres') {
    const meta = items.find(
      (s) => s.symbol === symbol || s.symbol === `${symbol}.BK`,
    );
    if (!meta) return null;
    const dbSymbol = meta.symbol;

    // Fetch the LATEST 1,000 bars (~4Y) from 5-year history, then re-sort ascending for charting & Elliott Wave Intermediate
    const ohlcvRes = await dbQueryStrict<{
      trade_date: Date | string;
      raw_open: string;
      raw_high: string;
      raw_low: string;
      raw_close: string;
      adj_close: string;
      volume: string;
    }>(
      `
      SELECT trade_date, raw_open, raw_high, raw_low, raw_close, adj_close, volume
      FROM (
        SELECT trade_date, raw_open, raw_high, raw_low, raw_close, adj_close, volume
        FROM daily_ohlcv
        WHERE symbol = $1
        ORDER BY trade_date DESC
        LIMIT 1000
      ) sub
      ORDER BY trade_date ASC
      `,
      [dbSymbol],
    );

    const fundamentalsPromise = loadSymbolFundamentals(
      dbSymbol,
      meta.market,
      meta.currency,
    );

    if (ohlcvRes.rows.length === 0) {
      return {
        source: 'postgres',
        stock: meta,
        bars: [],
        divergences: [],
        recentSignals: [],
        settings,
        allSymbols,
        fundamentals: await fundamentalsPromise,
      };
    }

    const rawBars: RawBarInput[] = ohlcvRes.rows.map((r) => {
      const o = Number(r.raw_open);
      const h = Number(r.raw_high);
      const l = Number(r.raw_low);
      const c = Number(r.raw_close);
      const ac = Number(r.adj_close);
      const ratio = c > 0 ? ac / c : 1;
      return {
        time: toIsoDate(r.trade_date),
        open: o,
        high: h,
        low: l,
        close: c,
        adjOpen: o * ratio,
        adjHigh: h * ratio,
        adjLow: l * ratio,
        adjClose: ac,
        volume: Number(r.volume ?? 0),
      };
    });

    const mktCode: MarketCode =
      meta.market === 'SET' ? 'SET' : meta.market === 'CRYPTO' ? 'CRYPTO' : meta.market === 'GOLD' ? 'GOLD' : 'US';
    const effectiveSettings: UserSettings = {
      ...settings,
      riskPerTradePct: getMarketRiskPerTradePct(settings, mktCode),
      atrStopMultiplier: getMarketAtrStopMultiplier(settings, mktCode),
    };
    const bundle = computeFullSymbolBundle({
      symbol: meta.symbol,
      name: meta.name,
      thaiName: meta.thaiName,
      market: meta.market,
      sector: meta.sector,
      currency: meta.currency,
      rawBars,
      corporateActions: meta.corporateActionGuard.action
        ? [meta.corporateActionGuard.action]
        : [],
      settings: effectiveSettings,
    });

    const sigRes = await dbQueryStrict<{
      id: string;
      symbol: string;
      trade_date: Date | string;
      signal_type: string;
      cdc_zone: CDCZone;
      trigger_price: string;
      suggested_stop_loss: string | null;
      rsi14: string;
      atr14: string;
      notes: string;
      direction: SignalDirection | null;
      is_executable: boolean | null;
      block_reason: string | null;
      weekly_stage: number | null;
      weekly_substage: WeeklySubstage | null;
      stage_size_mult: string | null;
      regime_label: RegimeLabel | null;
      chop14: string | null;
      er20: string | null;
    }>(
      `
      SELECT id, symbol, trade_date, signal_type, cdc_zone,
             trigger_price, suggested_stop_loss, rsi14, atr14, notes,
             direction, is_executable, block_reason,
             weekly_stage, weekly_substage, stage_size_mult,
             regime_label, chop14, er20
      FROM signals_log
      WHERE symbol = $1
      ORDER BY trade_date DESC, id DESC
      LIMIT 15
      `,
      [dbSymbol],
    );

    const recentSignals: SignalLogRow[] =
      sigRes.rows.length > 0
        ? sigRes.rows.map((r) => ({
          id: String(r.id),
          symbol: r.symbol,
          market: meta.market,
          currency: meta.currency,
          tradeDate: toIsoDate(r.trade_date),
          signalType: r.signal_type,
          cdcZone: r.cdc_zone,
          triggerPrice: Number(r.trigger_price),
          suggestedStopLoss: toNullableNumber(r.suggested_stop_loss),
          rsi14: Number(r.rsi14),
          atr14: Number(r.atr14),
          notes: r.notes,
          direction: r.direction ?? null,
          isExecutable: Boolean(r.is_executable ?? false),
          blockReason: r.block_reason ?? null,
          weeklyStage: r.weekly_stage ?? null,
          weeklySubstage: r.weekly_substage ?? null,
          stageSizeMult: toNullableNumber(r.stage_size_mult),
          regimeLabel: r.regime_label ?? null,
          chop14: toNullableNumber(r.chop14),
          er20: toNullableNumber(r.er20),
        }))
        : bundle.signalsLog.slice(-15).reverse();

    // For IPO / short-history symbols (< 250 bars) not yet in `indicator_states`,
    // hydrate header & position-sizing calculator fields from the computed chart bundle
    // while keeping Python (`indicator_states`) as single source of truth for synced symbols.
    const resolvedStock: WatchlistItemState =
      meta.lastRawClose > 0 || bundle.state.lastRawClose <= 0
        ? meta
        : {
          ...meta,
          ...bundle.state,
          isTradable: meta.isTradable,
          qtyStep: mktCode !== 'SET' ? (meta.qtyStep ?? bundle.state.qtyStep) : bundle.state.boardLotSize,
          boardLotSize:
            mktCode !== 'SET' ? meta.boardLotSize : bundle.state.boardLotSize,
          gateStatus: meta.gateStatus ?? 'INSUFFICIENT_HISTORY',
        };

    const fundamentals = await fundamentalsPromise;

    return {
      source: 'postgres',
      stock: resolvedStock,
      bars: bundle.bars,
      divergences: bundle.divergences,
      recentSignals,
      settings: effectiveSettings,
      allSymbols,
      fundamentals,
    };
  }

  // Fallback lookup (used only when DATABASE_URL is not set)
  const bundles = computeFallbackBundles(settings);
  const found =
    bundles.find((b) => b.state.symbol === symbol) ??
    bundles.find((b) => b.state.market !== 'INDEX');
  if (!found) return null;

  return {
    source: 'fallback',
    stock: found.state,
    bars: found.bars,
    divergences: found.divergences,
    recentSignals: [...found.signalsLog].reverse().slice(0, 15),
    settings,
    allSymbols: bundles
      .filter((b) => b.state.market !== 'INDEX')
      .map((b) => ({
        symbol: b.state.symbol,
        market: b.state.market,
        cdcZone: b.state.cdcZone,
      })),
  };
}

export async function getSignalsHistory(): Promise<{
  source: 'postgres' | 'fallback';
  logs: SignalLogRow[];
}> {
  if (!hasDatabaseUrl()) {
    const { settings } = await getSettings();
    const bundles = computeFallbackBundles(settings).filter((b) => b.state.market !== 'INDEX');
    const allLogs = bundles
      .flatMap((b) => b.signalsLog)
      .sort((a, b) => b.tradeDate.localeCompare(a.tradeDate))
      .slice(0, 60);

    return { source: 'fallback', logs: allLogs };
  }

  const res = await dbQueryStrict<{
    id: string;
    symbol: string;
    market: WatchlistMarket;
    currency: 'THB' | 'USD';
    trade_date: Date | string;
    signal_type: string;
    cdc_zone: CDCZone;
    trigger_price: string;
    suggested_stop_loss: string | null;
    rsi14: string;
    atr14: string;
    notes: string;
    direction: SignalDirection | null;
    is_executable: boolean | null;
    block_reason: string | null;
    weekly_stage: number | null;
    weekly_substage: WeeklySubstage | null;
    stage_size_mult: string | null;
    regime_label: RegimeLabel | null;
    chop14: string | null;
    er20: string | null;
  }>(
    `
    SELECT l.id, l.symbol, COALESCE(w.market, 'SET') AS market,
           COALESCE(w.currency, 'THB') AS currency,
           l.trade_date, l.signal_type, l.cdc_zone, l.trigger_price,
           l.suggested_stop_loss, l.rsi14, l.atr14, l.notes,
           l.direction, l.is_executable, l.block_reason,
           l.weekly_stage, l.weekly_substage, l.stage_size_mult,
           l.regime_label, l.chop14, l.er20
    FROM signals_log l
    LEFT JOIN watchlist_symbols w ON w.symbol = l.symbol
    ORDER BY l.trade_date DESC, l.id DESC
    LIMIT 120
    `,
  );

  return {
    source: 'postgres',
    logs: res.rows.map((r) => ({
      id: String(r.id),
      symbol: r.symbol,
      market: r.market,
      currency: r.currency,
      tradeDate: toIsoDate(r.trade_date),
      signalType: r.signal_type,
      cdcZone: r.cdc_zone,
      triggerPrice: Number(r.trigger_price),
      suggestedStopLoss: toNullableNumber(r.suggested_stop_loss),
      rsi14: Number(r.rsi14),
      atr14: Number(r.atr14),
      notes: r.notes,
      direction: r.direction ?? null,
      isExecutable: Boolean(r.is_executable ?? false),
      blockReason: r.block_reason ?? null,
      weeklyStage: r.weekly_stage ?? null,
      weeklySubstage: r.weekly_substage ?? null,
      stageSizeMult: toNullableNumber(r.stage_size_mult),
      regimeLabel: r.regime_label ?? null,
      chop14: toNullableNumber(r.chop14),
      er20: toNullableNumber(r.er20),
    })),
  };
}

function normalizeWatchlistSymbol(raw: string, market: MarketCode): string {
  let clean = raw.trim().toUpperCase().replace(/\s+/g, '');
  clean = clean.replace(/[^A-Z0-9.^_=-]/g, '');
  if (!clean) return '';

  if (market === 'SET' && !clean.startsWith('^')) {
    clean = clean.replace(/\.+$/, '');
    if (clean.endsWith('.BK')) return clean;
    if (clean.endsWith('BK') && clean.length > 2) {
      return `${clean.slice(0, -2)}.BK`;
    }
    return `${clean}.BK`;
  }

  return clean;
}

export async function addWatchlistSymbol(input: {
  symbol: string;
  market: MarketCode;
  name?: string;
  thaiName?: string;
  sector?: string;
}): Promise<{ source: 'postgres' | 'fallback'; symbol: string }> {
  const clean = normalizeWatchlistSymbol(input.symbol, input.market);
  if (!clean) throw new Error('Invalid stock symbol');
  const currency = input.market === 'SET' ? 'THB' : 'USD';
  const name = input.name?.trim() || clean;
  const thaiName = input.thaiName?.trim() || name;
  const sector =
    input.sector?.trim() ||
    (input.market === 'CRYPTO'
      ? 'Crypto'
      : input.market === 'GOLD'
        ? 'Gold & Commodities'
        : 'Watchlist');
  const qtyStep =
    input.market === 'CRYPTO'
      ? CRYPTO_QTY_STEP
      : input.market === 'GOLD'
        ? GOLD_QTY_STEP
        : input.market === 'US'
          ? US_QTY_STEP
          : 1;

  if (!hasDatabaseUrl()) {
    addFallbackSymbol({
      symbol: clean,
      market: input.market,
      name,
      thaiName,
      sector,
    });
    return { source: 'fallback', symbol: clean };
  }

  await dbQueryStrict(
    `
    INSERT INTO watchlist_symbols (
      symbol, name, thai_name, market, sector, currency, is_active, is_tradable, qty_step
    )
    VALUES ($1, $2, $3, $4, $5, $6, TRUE, TRUE, $7)
    ON CONFLICT (symbol) DO UPDATE SET
      name = EXCLUDED.name,
      thai_name = EXCLUDED.thai_name,
      market = EXCLUDED.market,
      sector = EXCLUDED.sector,
      currency = EXCLUDED.currency,
      is_active = TRUE,
      is_tradable = TRUE,
      qty_step = EXCLUDED.qty_step
    `,
    [clean, name, thaiName, input.market, sector, currency, qtyStep],
  );

  return { source: 'postgres', symbol: clean };
}

export async function updateWatchlistSymbol(input: {
  symbol: string;
  name: string;
  thaiName: string;
  sector: string;
}): Promise<{
  source: 'postgres' | 'fallback';
  updated: boolean;
  symbol: string;
}> {
  const clean = input.symbol.trim().toUpperCase();
  if (!clean) throw new Error('Invalid stock symbol');

  const name = input.name.trim() || clean;
  const thaiName = input.thaiName.trim() || name;
  const sector = input.sector.trim() || 'General';

  if (!hasDatabaseUrl()) {
    const bundles = computeFallbackBundles();
    const existing = bundles.find((b) => b.state.symbol === clean);
    if (!existing || existing.state.market === 'INDEX') {
      return { source: 'fallback', updated: false, symbol: clean };
    }
    addFallbackSymbol({
      symbol: clean,
      market: existing.state.market as MarketCode,
      name,
      thaiName,
      sector,
    });
    return { source: 'fallback', updated: true, symbol: clean };
  }

  const res = await dbQueryStrict(
    `
    UPDATE watchlist_symbols
    SET name = $2,
        thai_name = $3,
        sector = $4
    WHERE symbol = $1
    `,
    [clean, name, thaiName, sector],
  );
  return {
    source: 'postgres',
    updated: (res.rowCount ?? 0) > 0,
    symbol: clean,
  };
}

export async function removeWatchlistSymbol(symbol: string): Promise<{
  source: 'postgres' | 'fallback';
  removed: boolean;
}> {
  const clean = symbol.trim().toUpperCase();

  if (!hasDatabaseUrl()) {
    return { source: 'fallback', removed: removeFallbackSymbol(clean) };
  }

  const res = await dbQueryStrict(
    'UPDATE watchlist_symbols SET is_active = FALSE WHERE symbol = $1',
    [clean],
  );
  return { source: 'postgres', removed: (res.rowCount ?? 0) > 0 };
}