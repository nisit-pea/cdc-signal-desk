-- ============================================================================
-- CDC Signal Desk — PostgreSQL Schema (Supabase & Neon Compatible)
-- Web-Only Decision Support (NO real-money auto-trade, NO LINE/Email/Web Push)
-- ============================================================================

CREATE TABLE IF NOT EXISTS user_settings (
    id                          INTEGER PRIMARY KEY CHECK (id = 1),
    buy_trigger_mode            TEXT NOT NULL DEFAULT 'CONSERVATIVE'
                                    CHECK (buy_trigger_mode IN ('CONSERVATIVE', 'AGGRESSIVE')),
    pivot_lbl                   INTEGER NOT NULL DEFAULT 5 CHECK (pivot_lbl BETWEEN 2 AND 12),
    pivot_lbr                   INTEGER NOT NULL DEFAULT 5 CHECK (pivot_lbr BETWEEN 2 AND 10),
    bull_memory_bars            INTEGER NOT NULL DEFAULT 15 CHECK (bull_memory_bars BETWEEN 3 AND 60),
    use_rsi_zone_filter         BOOLEAN NOT NULL DEFAULT TRUE,
    atr_stop_multiplier         NUMERIC(5, 2) NOT NULL DEFAULT 2.00,
    atr_caution_multiplier      NUMERIC(5, 2) NOT NULL DEFAULT 1.50,
    corp_action_guard_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
    -- Portfolio & Risk Management Settings (commission_pct = 1-way / per-side)
    set_capital_thb             NUMERIC(16, 2) NOT NULL DEFAULT 1000000.00,
    us_capital_usd              NUMERIC(16, 2) NOT NULL DEFAULT 10000.00,
    usd_thb_rate                NUMERIC(8, 4) NOT NULL DEFAULT 34.5000,
    risk_per_trade_pct          NUMERIC(5, 2) NOT NULL DEFAULT 1.50,
    max_position_pct            NUMERIC(5, 2) NOT NULL DEFAULT 20.00,
    set_commission_pct          NUMERIC(6, 4) NOT NULL DEFAULT 0.0750,
    us_commission_pct           NUMERIC(6, 4) NOT NULL DEFAULT 0.1500,
    round_set_lot               BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Phase 1 Additions
    crypto_capital_usd          NUMERIC(16, 2) NOT NULL DEFAULT 10000.00
                                    CHECK (crypto_capital_usd >= 0),
    crypto_commission_pct       NUMERIC(6, 4) NOT NULL DEFAULT 0.2500
                                    CHECK (crypto_commission_pct >= 0),
    set_dividend_wht_pct        NUMERIC(5, 2) NOT NULL DEFAULT 10.00
                                    CHECK (set_dividend_wht_pct BETWEEN 0 AND 100),
    us_dividend_wht_pct         NUMERIC(5, 2) NOT NULL DEFAULT 15.00
                                    CHECK (us_dividend_wht_pct BETWEEN 0 AND 100),
    slippage_bps_set            INTEGER NOT NULL DEFAULT 5 CHECK (slippage_bps_set >= 0),
    slippage_bps_us             INTEGER NOT NULL DEFAULT 5 CHECK (slippage_bps_us >= 0),
    slippage_bps_crypto         INTEGER NOT NULL DEFAULT 10 CHECK (slippage_bps_crypto >= 0)
);

INSERT INTO user_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS watchlist_symbols (
    symbol          TEXT PRIMARY KEY,
    name            TEXT NOT NULL DEFAULT '',
    thai_name       TEXT NOT NULL DEFAULT '',
    market          TEXT NOT NULL,
    sector          TEXT NOT NULL DEFAULT 'General',
    currency        TEXT NOT NULL DEFAULT 'THB' CHECK (currency IN ('THB', 'USD')),
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Phase 1 Additions (SET computes dynamic board lot in market_rules)
    is_tradable     BOOLEAN NOT NULL DEFAULT TRUE,
    qty_step        NUMERIC(18, 8) NOT NULL DEFAULT 1 CHECK (qty_step > 0),
    CONSTRAINT watchlist_symbols_market_check
        CHECK (market IN ('SET', 'US', 'CRYPTO', 'INDEX'))
);

CREATE INDEX IF NOT EXISTS idx_watchlist_active_market
    ON watchlist_symbols (is_active, market);

CREATE TABLE IF NOT EXISTS corporate_actions (
    id              BIGSERIAL PRIMARY KEY,
    symbol          TEXT NOT NULL REFERENCES watchlist_symbols (symbol) ON DELETE CASCADE,
    ex_date         DATE NOT NULL,
    action_type     TEXT NOT NULL CHECK (action_type IN ('XD', 'SPLIT')),
    detail          TEXT NOT NULL DEFAULT '',
    raw_drop_amount NUMERIC(12, 4),
    split_factor    NUMERIC(10, 4),
    -- Phase 1 Additions (MANUAL overrides YFINANCE on matching date/type)
    source          TEXT NOT NULL DEFAULT 'YFINANCE'
                        CHECK (source IN ('YFINANCE', 'MANUAL')),
    UNIQUE (symbol, ex_date, action_type)
);

CREATE INDEX IF NOT EXISTS idx_corp_actions_symbol_date
    ON corporate_actions (symbol, ex_date);

CREATE TABLE IF NOT EXISTS daily_ohlcv (
    symbol          TEXT NOT NULL REFERENCES watchlist_symbols (symbol) ON DELETE CASCADE,
    trade_date      DATE NOT NULL,
    raw_open        NUMERIC(18, 8) NOT NULL,
    raw_high        NUMERIC(18, 8) NOT NULL,
    raw_low         NUMERIC(18, 8) NOT NULL,
    raw_close       NUMERIC(18, 8) NOT NULL,
    adj_close       NUMERIC(18, 8) NOT NULL,
    volume          NUMERIC(24, 4) NOT NULL DEFAULT 0,
    is_finalized    BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (symbol, trade_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_ohlcv_symbol_desc
    ON daily_ohlcv (symbol, trade_date DESC);

CREATE TABLE IF NOT EXISTS indicator_states (
    symbol                      TEXT PRIMARY KEY REFERENCES watchlist_symbols (symbol) ON DELETE CASCADE,
    last_trade_date             DATE NOT NULL,
    last_raw_close              NUMERIC(18, 8) NOT NULL,
    pct_change                  NUMERIC(10, 4) NOT NULL DEFAULT 0,
    ema12                       NUMERIC(18, 8) NOT NULL,
    ema26                       NUMERIC(18, 8) NOT NULL,
    cdc_zone                    TEXT NOT NULL
                                    CHECK (cdc_zone IN ('GREEN', 'YELLOW', 'ORANGE', 'RED', 'LIGHT_BLUE', 'BLUE')),
    regime_state                TEXT NOT NULL DEFAULT 'BEARISH'
                                    CHECK (regime_state IN ('BULLISH', 'BEARISH')),
    rsi14                       NUMERIC(10, 4) NOT NULL,
    atr14                       NUMERIC(18, 8) NOT NULL,
    bull_div_memory             BOOLEAN NOT NULL DEFAULT FALSE,
    pivot_low_price             NUMERIC(18, 8),
    memory_bars_remaining       INTEGER NOT NULL DEFAULT 0,
    hidden_bull_detected        BOOLEAN NOT NULL DEFAULT FALSE,
    bear_div_caution            BOOLEAN NOT NULL DEFAULT FALSE,
    active_signal               TEXT NOT NULL DEFAULT 'NEUTRAL',
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Phase 1: Regime Gate (adj_* OHLC)
    chop14                      NUMERIC(10, 4) CHECK (chop14 BETWEEN 0 AND 100),
    er20                        NUMERIC(10, 6) CHECK (er20 BETWEEN 0 AND 1),
    is_squeeze                  BOOLEAN,
    regime_label                TEXT CHECK (regime_label IN ('TREND', 'CHOP', 'NEUTRAL')),
    -- Phase 1: Weekly Stage Analysis (EMA 30W only; NULL when < 34 closed weeks)
    weekly_bar_date             DATE,
    weekly_stage                INTEGER CHECK (weekly_stage IN (1, 2, 3, 4)),
    weekly_substage             TEXT
                                    CHECK (weekly_substage IN ('1A', '1', '1B', '2A', '2', '2B', '3A', '3', '3B', '4')),
    ema30_w                     NUMERIC(18, 8),
    ema30_slope_pct             NUMERIC(10, 4),
    dist_from_ma30_pct          NUMERIC(10, 4),
    s3_support_floor            NUMERIC(18, 8),
    intraweek_floor_breach      BOOLEAN NOT NULL DEFAULT FALSE,
    vol_ratio_w                 NUMERIC(10, 4) CHECK (vol_ratio_w >= 0),
    stage_size_mult_long        NUMERIC(5, 2) CHECK (stage_size_mult_long BETWEEN 0 AND 1),
    stage_size_mult_short_study NUMERIC(5, 2) CHECK (stage_size_mult_short_study BETWEEN 0 AND 1),
    -- Phase 1: Combined Entry Gate Status
    gate_status                 TEXT
                                    CHECK (gate_status IN (
                                        'PASS', 'CHOP_GATED', 'STAGE_VETO', 'BLACKOUT_XD', 'BLACKOUT_SPLIT', 'INSUFFICIENT_HISTORY'
                                    ))
);

CREATE TABLE IF NOT EXISTS signals_log (
    id                  BIGSERIAL PRIMARY KEY,
    symbol              TEXT NOT NULL REFERENCES watchlist_symbols (symbol) ON DELETE CASCADE,
    trade_date          DATE NOT NULL,
    signal_type         TEXT NOT NULL,
    cdc_zone            TEXT NOT NULL
                            CHECK (cdc_zone IN ('GREEN', 'YELLOW', 'ORANGE', 'RED', 'LIGHT_BLUE', 'BLUE')),
    trigger_price       NUMERIC(18, 8) NOT NULL,
    suggested_stop_loss NUMERIC(18, 8),
    rsi14               NUMERIC(10, 4) NOT NULL,
    atr14               NUMERIC(18, 8) NOT NULL,
    notes               TEXT NOT NULL DEFAULT '',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Phase 1 Additions
    direction           TEXT CHECK (direction IN ('LONG', 'SHORT', 'NEUTRAL')),
    is_executable       BOOLEAN NOT NULL DEFAULT FALSE,
    block_reason        TEXT,
    weekly_stage        INTEGER CHECK (weekly_stage IN (1, 2, 3, 4)),
    weekly_substage     TEXT
                            CHECK (weekly_substage IN ('1A', '1', '1B', '2A', '2', '2B', '3A', '3', '3B', '4')),
    stage_size_mult     NUMERIC(5, 2) CHECK (stage_size_mult BETWEEN 0 AND 1),
    regime_label        TEXT CHECK (regime_label IN ('TREND', 'CHOP', 'NEUTRAL')),
    chop14              NUMERIC(10, 4) CHECK (chop14 BETWEEN 0 AND 100),
    er20                NUMERIC(10, 6) CHECK (er20 BETWEEN 0 AND 1),
    CONSTRAINT signals_log_short_non_executable_check
        CHECK (direction <> 'SHORT' OR is_executable = FALSE),
    UNIQUE (symbol, trade_date, signal_type)
);

CREATE INDEX IF NOT EXISTS idx_signals_log_date_desc
    ON signals_log (trade_date DESC, id DESC);