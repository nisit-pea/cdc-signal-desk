-- ============================================================================
-- CDC Signal Desk — PostgreSQL Schema (Supabase & Neon Compatible)
-- Strictly Web-Only Decision Support (NO auto-trade, NO LINE/Email/Web Push)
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
    atr_caution_multiplier      NUMERIC(5, 2) NOT NULL DEFAULT 1.25,
    corp_action_guard_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
    -- Portfolio & Risk Management Settings
    set_capital_thb             NUMERIC(16, 2) NOT NULL DEFAULT 1000000.00,
    us_capital_usd              NUMERIC(16, 2) NOT NULL DEFAULT 50000.00,
    usd_thb_rate                NUMERIC(8, 4) NOT NULL DEFAULT 34.5000,
    risk_per_trade_pct          NUMERIC(5, 2) NOT NULL DEFAULT 1.50,
    max_position_pct            NUMERIC(5, 2) NOT NULL DEFAULT 20.00,
    set_commission_pct          NUMERIC(6, 4) NOT NULL DEFAULT 0.1570,
    us_commission_pct           NUMERIC(6, 4) NOT NULL DEFAULT 0.1000,
    round_set_lot               BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO user_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS watchlist_symbols (
    symbol          TEXT PRIMARY KEY,
    name            TEXT NOT NULL DEFAULT '',
    thai_name       TEXT NOT NULL DEFAULT '',
    market          TEXT NOT NULL CHECK (market IN ('SET', 'US', 'INDEX')),
    sector          TEXT NOT NULL DEFAULT 'General',
    currency        TEXT NOT NULL DEFAULT 'THB' CHECK (currency IN ('THB', 'USD')),
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
    UNIQUE (symbol, ex_date, action_type)
);

CREATE INDEX IF NOT EXISTS idx_corp_actions_symbol_date
    ON corporate_actions (symbol, ex_date);

CREATE TABLE IF NOT EXISTS daily_ohlcv (
    symbol          TEXT NOT NULL REFERENCES watchlist_symbols (symbol) ON DELETE CASCADE,
    trade_date      DATE NOT NULL,
    raw_open        NUMERIC(14, 4) NOT NULL,
    raw_high        NUMERIC(14, 4) NOT NULL,
    raw_low         NUMERIC(14, 4) NOT NULL,
    raw_close       NUMERIC(14, 4) NOT NULL,
    adj_close       NUMERIC(14, 4) NOT NULL,
    volume          BIGINT NOT NULL DEFAULT 0,
    is_finalized    BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (symbol, trade_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_ohlcv_symbol_desc
    ON daily_ohlcv (symbol, trade_date DESC);

CREATE TABLE IF NOT EXISTS indicator_states (
    symbol                  TEXT PRIMARY KEY REFERENCES watchlist_symbols (symbol) ON DELETE CASCADE,
    last_trade_date         DATE NOT NULL,
    last_raw_close          NUMERIC(14, 4) NOT NULL,
    pct_change              NUMERIC(10, 4) NOT NULL DEFAULT 0,
    ema12                   NUMERIC(14, 6) NOT NULL,
    ema26                   NUMERIC(14, 6) NOT NULL,
    cdc_zone                TEXT NOT NULL
                                CHECK (cdc_zone IN ('GREEN', 'YELLOW', 'ORANGE', 'RED', 'LIGHT_BLUE', 'BLUE')),
    regime_state            TEXT NOT NULL DEFAULT 'BEARISH'
                                CHECK (regime_state IN ('BULLISH', 'BEARISH')),
    rsi14                   NUMERIC(10, 4) NOT NULL,
    atr14                   NUMERIC(14, 6) NOT NULL,
    bull_div_memory         BOOLEAN NOT NULL DEFAULT FALSE,
    pivot_low_price         NUMERIC(14, 4),
    memory_bars_remaining   INTEGER NOT NULL DEFAULT 0,
    hidden_bull_detected    BOOLEAN NOT NULL DEFAULT FALSE,
    bear_div_caution        BOOLEAN NOT NULL DEFAULT FALSE,
    active_signal           TEXT NOT NULL DEFAULT 'NEUTRAL',
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS signals_log (
    id                  BIGSERIAL PRIMARY KEY,
    symbol              TEXT NOT NULL REFERENCES watchlist_symbols (symbol) ON DELETE CASCADE,
    trade_date          DATE NOT NULL,
    signal_type         TEXT NOT NULL,
    cdc_zone            TEXT NOT NULL
                            CHECK (cdc_zone IN ('GREEN', 'YELLOW', 'ORANGE', 'RED', 'LIGHT_BLUE', 'BLUE')),
    trigger_price       NUMERIC(14, 4) NOT NULL,
    suggested_stop_loss NUMERIC(14, 4),
    rsi14               NUMERIC(10, 4) NOT NULL,
    atr14               NUMERIC(14, 6) NOT NULL,
    notes               TEXT NOT NULL DEFAULT '',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (symbol, trade_date, signal_type)
);

CREATE INDEX IF NOT EXISTS idx_signals_log_date_desc
    ON signals_log (trade_date DESC, id DESC);
