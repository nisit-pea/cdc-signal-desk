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
  evaluateCorporateActionGuard,
  floorToValidTick,
  getBoardLotSize,
  getTickSize,
} from './market-rules';
import type {
  ActiveSignal,
  CDCZone,
  CorporateActionItem,
  DashboardPayload,
  MarketCode,
  MarketIndexSummary,
  RegimeState,
  SignalLogRow,
  StockDeepDivePayload,
  UserSettings,
  WatchlistItemState,
  WatchlistMarket,
} from './types';
import { CDC_ZONE_ORDER, DEFAULT_USER_SETTINGS } from './zones';

function toIsoDate(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'string') return val.slice(0, 10);
  return new Date().toISOString().slice(0, 10);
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
        setCapitalThb: Number(r.set_capital_thb ?? DEFAULT_USER_SETTINGS.setCapitalThb),
        usCapitalUsd: Number(r.us_capital_usd ?? DEFAULT_USER_SETTINGS.usCapitalUsd),
        usdThbRate: Number(r.usd_thb_rate ?? DEFAULT_USER_SETTINGS.usdThbRate),
        riskPerTradePct: Number(r.risk_per_trade_pct ?? DEFAULT_USER_SETTINGS.riskPerTradePct),
        maxPositionPct: Number(r.max_position_pct ?? DEFAULT_USER_SETTINGS.maxPositionPct),
        setCommissionPct: Number(r.set_commission_pct ?? DEFAULT_USER_SETTINGS.setCommissionPct),
        usCommissionPct: Number(r.us_commission_pct ?? DEFAULT_USER_SETTINGS.usCommissionPct),
        roundSetLot: Boolean(r.round_set_lot ?? true),
        updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
      },
    };
  }

  return { source: 'postgres', settings: DEFAULT_USER_SETTINGS };
}

export async function saveSettings(
  partial: Partial<UserSettings>,
): Promise<{ source: 'postgres' | 'fallback'; settings: UserSettings }> {
  const { settings: current } = await getSettings();
  const next: UserSettings = { ...current, ...partial };
  if (next.atrCautionMultiplier >= next.atrStopMultiplier) {
    next.atrCautionMultiplier = Math.max(
      0.5,
      Number((next.atrStopMultiplier * 0.65).toFixed(2)),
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
      round_set_lot, updated_at
    ) VALUES (
      1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW()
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
          marketLabel: b.state.symbol.includes('SET') ? 'ตลาดหุ้นไทย (SET)' : 'ตลาดหุ้นสหรัฐฯ (US)',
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
  }>(
    `
    SELECT w.symbol, w.name, w.thai_name, w.market, w.sector, w.currency,
           s.last_trade_date, s.last_raw_close, s.pct_change, s.ema12, s.ema26,
           s.cdc_zone, s.regime_state, s.rsi14, s.atr14, s.bull_div_memory,
           s.pivot_low_price, s.memory_bars_remaining, s.hidden_bull_detected,
           s.bear_div_caution, s.active_signal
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
  }>('SELECT symbol, ex_date, action_type, detail, raw_drop_amount, split_factor FROM corporate_actions');

  const caMap = new Map<string, CorporateActionItem[]>();
  for (const r of caRes.rows) {
    const list = caMap.get(r.symbol) ?? [];
    list.push({
      symbol: r.symbol,
      exDate: toIsoDate(r.ex_date),
      actionType: r.action_type,
      detail: r.detail,
      rawDropAmount: r.raw_drop_amount ? Number(r.raw_drop_amount) : null,
      splitFactor: r.split_factor ? Number(r.split_factor) : null,
    });
    caMap.set(r.symbol, list);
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
        marketLabel: r.symbol.includes('SET') ? 'ตลาดหุ้นไทย (SET)' : 'ตลาดหุ้นสหรัฐฯ (US)',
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

    const mkt: MarketCode = r.market === 'SET' ? 'SET' : 'US';
    const bearDivCaution = Boolean(r.bear_div_caution);
    const mult = bearDivCaution
      ? settings.atrCautionMultiplier
      : settings.atrStopMultiplier;
    const stop =
      isSynced && rawClose > 0
        ? floorToValidTick(Math.max(0.01, rawClose - atr14 * mult), mkt)
        : 0;
    const safePriceForRules = rawClose > 0 ? rawClose : 1;

    items.push({
      symbol: r.symbol,
      name: r.name || r.symbol,
      thaiName: r.thai_name || r.name || r.symbol,
      market: r.market,
      sector: r.sector || 'General',
      currency: r.currency || (mkt === 'SET' ? 'THB' : 'USD'),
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
      pivotLowPrice: r.pivot_low_price !== null ? Number(r.pivot_low_price) : null,
      memoryBarsRemaining: Number(r.memory_bars_remaining ?? 0),
      hiddenBullDetected: Boolean(r.hidden_bull_detected),
      bearDivCaution,
      activeSignal: r.active_signal ?? 'NEUTRAL',
      suggestedStopLoss: stop,
      effectiveTickSize: getTickSize(safePriceForRules, mkt),
      boardLotSize: getBoardLotSize(safePriceForRules, mkt),
      corporateActionGuard: evaluateCorporateActionGuard(
        lastDate,
        caMap.get(r.symbol),
        settings.corpActionGuardEnabled,
      ),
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
      marketLabel: fallbackSym.includes('SET') ? 'ตลาดหุ้นไทย (SET)' : 'ตลาดหุ้นสหรัฐฯ (US)',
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

  const setIndex = findIdx((s) => s.includes('SET'), '^SET.BK');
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

  return {
    source,
    lastUpdated: items[0]?.lastTradeDate ?? setIndex.lastTradeDate,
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
    const meta = items.find((s) => s.symbol === symbol);
    if (!meta) return null;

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
      FROM daily_ohlcv
      WHERE symbol = $1
      ORDER BY trade_date ASC
      LIMIT 400
      `,
      [symbol],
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
      settings,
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
    }>(
      `
      SELECT id, symbol, trade_date, signal_type, cdc_zone,
             trigger_price, suggested_stop_loss, rsi14, atr14, notes
      FROM signals_log
      WHERE symbol = $1
      ORDER BY trade_date DESC
      LIMIT 15
      `,
      [symbol],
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
          suggestedStopLoss: r.suggested_stop_loss ? Number(r.suggested_stop_loss) : null,
          rsi14: Number(r.rsi14),
          atr14: Number(r.atr14),
          notes: r.notes,
        }))
        : bundle.signalsLog.slice(-15).reverse();

    return {
      source: 'postgres',
      stock: meta,
      bars: bundle.bars,
      divergences: bundle.divergences,
      recentSignals,
      settings,
      allSymbols,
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
  }>(
    `
    SELECT l.id, l.symbol, COALESCE(w.market, 'SET') AS market,
           COALESCE(w.currency, 'THB') AS currency,
           l.trade_date, l.signal_type, l.cdc_zone, l.trigger_price,
           l.suggested_stop_loss, l.rsi14, l.atr14, l.notes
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
      suggestedStopLoss: r.suggested_stop_loss ? Number(r.suggested_stop_loss) : null,
      rsi14: Number(r.rsi14),
      atr14: Number(r.atr14),
      notes: r.notes,
    })),
  };
}

export async function addWatchlistSymbol(input: {
  symbol: string;
  market: MarketCode;
  name?: string;
  thaiName?: string;
  sector?: string;
}): Promise<{ source: 'postgres' | 'fallback'; symbol: string }> {
  const clean = input.symbol.trim().toUpperCase().replace(/[^A-Z0-9.^_-]/g, '');
  if (!clean) throw new Error('Invalid stock symbol');
  const currency = input.market === 'SET' ? 'THB' : 'USD';
  const name = input.name?.trim() || clean;
  const thaiName = input.thaiName?.trim() || name;
  const sector = input.sector?.trim() || 'Watchlist';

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
    INSERT INTO watchlist_symbols (symbol, name, thai_name, market, sector, currency, is_active)
    VALUES ($1, $2, $3, $4, $5, $6, TRUE)
    ON CONFLICT (symbol) DO UPDATE SET
      name = EXCLUDED.name,
      thai_name = EXCLUDED.thai_name,
      market = EXCLUDED.market,
      sector = EXCLUDED.sector,
      currency = EXCLUDED.currency,
      is_active = TRUE
    `,
    [clean, name, thaiName, input.market, sector, currency],
  );

  return { source: 'postgres', symbol: clean };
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