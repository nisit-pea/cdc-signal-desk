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
    set_capital_thb             NUMERIC(16, 2) NOT NULL DEFAULT 566000.00,
    us_capital_usd              NUMERIC(16, 2) NOT NULL DEFAULT 18350.00,
    usd_thb_rate                NUMERIC(8, 4) NOT NULL DEFAULT 34.5000,
    risk_per_trade_pct          NUMERIC(5, 2) NOT NULL DEFAULT 1.00,
    max_position_pct            NUMERIC(5, 2) NOT NULL DEFAULT 20.00,
    set_commission_pct          NUMERIC(6, 4) NOT NULL DEFAULT 0.0750,
    us_commission_pct           NUMERIC(6, 4) NOT NULL DEFAULT 0.1500,
    round_set_lot               BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Phase 1 Additions
    crypto_capital_usd          NUMERIC(16, 2) NOT NULL DEFAULT 4780.00
                                    CHECK (crypto_capital_usd >= 0),
    crypto_commission_pct       NUMERIC(6, 4) NOT NULL DEFAULT 0.2500
                                    CHECK (crypto_commission_pct >= 0),
    set_dividend_wht_pct        NUMERIC(5, 2) NOT NULL DEFAULT 10.00
                                    CHECK (set_dividend_wht_pct BETWEEN 0 AND 100),
    us_dividend_wht_pct         NUMERIC(5, 2) NOT NULL DEFAULT 15.00
                                    CHECK (us_dividend_wht_pct BETWEEN 0 AND 100),
    slippage_bps_set            INTEGER NOT NULL DEFAULT 5 CHECK (slippage_bps_set >= 0),
    slippage_bps_us             INTEGER NOT NULL DEFAULT 5 CHECK (slippage_bps_us >= 0),
    slippage_bps_crypto         INTEGER NOT NULL DEFAULT 10 CHECK (slippage_bps_crypto >= 0),
    -- Phase 4.3 Additions (Gold Spot / Cash Long-Only)
    gold_capital_usd            NUMERIC(16, 2) NOT NULL DEFAULT 19460.00
                                    CHECK (gold_capital_usd >= 0),
    gold_commission_pct         NUMERIC(6, 4) NOT NULL DEFAULT 0.1000
                                    CHECK (gold_commission_pct >= 0),
    slippage_bps_gold           INTEGER NOT NULL DEFAULT 5 CHECK (slippage_bps_gold >= 0),
    -- Phase 4.4 Additions (Per-Market Entry Gate Policy: A / B / C / D)
    set_gate_mode               TEXT NOT NULL DEFAULT 'B'
                                    CHECK (set_gate_mode IN ('A', 'B', 'C', 'D')),
    us_gate_mode                TEXT NOT NULL DEFAULT 'C'
                                    CHECK (us_gate_mode IN ('A', 'B', 'C', 'D')),
    crypto_gate_mode            TEXT NOT NULL DEFAULT 'A'
                                    CHECK (crypto_gate_mode IN ('A', 'B', 'C', 'D')),
    gold_gate_mode              TEXT NOT NULL DEFAULT 'B'
                                    CHECK (gold_gate_mode IN ('A', 'B', 'C', 'D')),
    -- Phase 5.2 Additions (Portfolio Heat Cap)
    max_portfolio_risk_pct      NUMERIC(5, 2) NOT NULL DEFAULT 6.00
                                    CHECK (max_portfolio_risk_pct BETWEEN 1.00 AND 25.00),
    -- Phase 5.4 Additions (Per-Market Risk/Trade & ATR Stop Multiplier)
    set_risk_per_trade_pct      NUMERIC(5, 2) NOT NULL DEFAULT 1.00
                                    CHECK (set_risk_per_trade_pct BETWEEN 0.10 AND 5.00),
    us_risk_per_trade_pct       NUMERIC(5, 2) NOT NULL DEFAULT 1.00
                                    CHECK (us_risk_per_trade_pct BETWEEN 0.10 AND 5.00),
    crypto_risk_per_trade_pct   NUMERIC(5, 2) NOT NULL DEFAULT 0.50
                                    CHECK (crypto_risk_per_trade_pct BETWEEN 0.10 AND 5.00),
    gold_risk_per_trade_pct     NUMERIC(5, 2) NOT NULL DEFAULT 1.00
                                    CHECK (gold_risk_per_trade_pct BETWEEN 0.10 AND 5.00),
    set_atr_stop_multiplier     NUMERIC(5, 2) NOT NULL DEFAULT 2.50
                                    CHECK (set_atr_stop_multiplier BETWEEN 0.50 AND 5.00),
    us_atr_stop_multiplier      NUMERIC(5, 2) NOT NULL DEFAULT 2.50
                                    CHECK (us_atr_stop_multiplier BETWEEN 0.50 AND 5.00),
    crypto_atr_stop_multiplier  NUMERIC(5, 2) NOT NULL DEFAULT 2.00
                                    CHECK (crypto_atr_stop_multiplier BETWEEN 0.50 AND 5.00),
    gold_atr_stop_multiplier    NUMERIC(5, 2) NOT NULL DEFAULT 2.00
                                    CHECK (gold_atr_stop_multiplier BETWEEN 0.50 AND 5.00)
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
        CHECK (market IN ('SET', 'US', 'CRYPTO', 'GOLD', 'INDEX'))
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
                                    )),
    -- Phase 3: Weekly Mansfield Relative Strength (52W vs Market Benchmark)
    mansfield_rs                NUMERIC(10, 4),
    mansfield_rs_benchmark      TEXT
);

ALTER TABLE indicator_states
    ADD COLUMN IF NOT EXISTS mansfield_rs NUMERIC(10, 4),
    ADD COLUMN IF NOT EXISTS mansfield_rs_benchmark TEXT;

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

-- ============================================================================
-- Phase 2: Auto Paper-Trading Portfolio (SET / US / CRYPTO Forward-Only)
-- ============================================================================

CREATE TABLE IF NOT EXISTS demo_accounts (
    account_id      TEXT PRIMARY KEY CHECK (account_id IN ('SET', 'US', 'CRYPTO', 'GOLD')),
    market          TEXT NOT NULL CHECK (market IN ('SET', 'US', 'CRYPTO', 'GOLD')),
    currency        TEXT NOT NULL CHECK (currency IN ('THB', 'USD')),
    initial_capital NUMERIC(18, 4) NOT NULL CHECK (initial_capital > 0),
    cash_balance    NUMERIC(18, 4) NOT NULL CHECK (cash_balance >= 0),
    started_at      DATE NOT NULL DEFAULT CURRENT_DATE,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS demo_trades (
    id                  BIGSERIAL PRIMARY KEY,
    account_id          TEXT NOT NULL REFERENCES demo_accounts (account_id) ON DELETE CASCADE,
    symbol              TEXT NOT NULL,
    market              TEXT NOT NULL CHECK (market IN ('SET', 'US', 'CRYPTO', 'GOLD')),
    currency            TEXT NOT NULL CHECK (currency IN ('THB', 'USD')),
    status              TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
    signal_tag          TEXT NOT NULL,
    entry_date          DATE NOT NULL,
    entry_price         NUMERIC(18, 8) NOT NULL,
    initial_stop_loss   NUMERIC(18, 8) NOT NULL,
    current_stop_loss   NUMERIC(18, 8) NOT NULL,
    qty                 NUMERIC(18, 8) NOT NULL CHECK (qty > 0),
    initial_risk_amount NUMERIC(18, 4) NOT NULL DEFAULT 0,
    entry_fee           NUMERIC(18, 4) NOT NULL DEFAULT 0,
    stage_size_mult     NUMERIC(6, 4),
    weekly_substage     TEXT,
    regime_label        TEXT,
    exit_date           DATE,
    exit_price          NUMERIC(18, 8),
    exit_reason         TEXT,
    exit_fee            NUMERIC(18, 4) DEFAULT 0,
    realized_pnl        NUMERIC(18, 4),
    r_multiple          NUMERIC(10, 4),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_demo_trades_open_symbol
    ON demo_trades (account_id, symbol)
    WHERE status = 'OPEN';

CREATE INDEX IF NOT EXISTS idx_demo_trades_account_status
    ON demo_trades (account_id, status, entry_date DESC);

CREATE TABLE IF NOT EXISTS demo_transactions (
    id            BIGSERIAL PRIMARY KEY,
    account_id    TEXT NOT NULL REFERENCES demo_accounts (account_id) ON DELETE CASCADE,
    trade_id      BIGINT REFERENCES demo_trades (id) ON DELETE SET NULL,
    symbol        TEXT NOT NULL,
    tx_date       DATE NOT NULL,
    side          TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
    qty           NUMERIC(18, 8) NOT NULL CHECK (qty > 0),
    raw_price     NUMERIC(18, 8) NOT NULL,
    exec_price    NUMERIC(18, 8) NOT NULL,
    slippage_bps  INTEGER NOT NULL DEFAULT 0,
    fee           NUMERIC(18, 4) NOT NULL DEFAULT 0,
    gross_amount  NUMERIC(18, 4) NOT NULL,
    net_amount    NUMERIC(18, 4) NOT NULL,
    signal_type   TEXT NOT NULL,
    notes         TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_demo_transactions_account_date
    ON demo_transactions (account_id, tx_date DESC, id DESC);

CREATE TABLE IF NOT EXISTS demo_equity_snapshots (
    account_id       TEXT NOT NULL REFERENCES demo_accounts (account_id) ON DELETE CASCADE,
    snapshot_date    DATE NOT NULL,
    cash_balance     NUMERIC(18, 4) NOT NULL,
    market_value     NUMERIC(18, 4) NOT NULL DEFAULT 0,
    total_equity     NUMERIC(18, 4) NOT NULL,
    realized_pnl_cum NUMERIC(18, 4) NOT NULL DEFAULT 0,
    unrealized_pnl   NUMERIC(18, 4) NOT NULL DEFAULT 0,
    open_positions   INTEGER NOT NULL DEFAULT 0,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (account_id, snapshot_date)
);

INSERT INTO demo_accounts (account_id, market, currency, initial_capital, cash_balance, started_at)
SELECT 'SET', 'SET', 'THB',
       COALESCE((SELECT set_capital_thb FROM user_settings WHERE id = 1), 566000),
       COALESCE((SELECT set_capital_thb FROM user_settings WHERE id = 1), 566000),
       CURRENT_DATE
ON CONFLICT (account_id) DO NOTHING;

INSERT INTO demo_accounts (account_id, market, currency, initial_capital, cash_balance, started_at)
SELECT 'US', 'US', 'USD',
       COALESCE((SELECT us_capital_usd FROM user_settings WHERE id = 1), 18350),
       COALESCE((SELECT us_capital_usd FROM user_settings WHERE id = 1), 18350),
       CURRENT_DATE
ON CONFLICT (account_id) DO NOTHING;

INSERT INTO demo_accounts (account_id, market, currency, initial_capital, cash_balance, started_at)
SELECT 'CRYPTO', 'CRYPTO', 'USD',
       COALESCE((SELECT crypto_capital_usd FROM user_settings WHERE id = 1), 4780),
       COALESCE((SELECT crypto_capital_usd FROM user_settings WHERE id = 1), 4780),
       CURRENT_DATE
ON CONFLICT (account_id) DO NOTHING;

-- ============================================================================
-- Phase 3: Weekly Strategy Backtest Persistence (A / B / C / D)
-- ============================================================================

CREATE TABLE IF NOT EXISTS backtest_runs (
    id                     BIGSERIAL PRIMARY KEY,
    ran_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    source                 TEXT NOT NULL,
    market_filter          TEXT NOT NULL,
    warmup_bars            INTEGER NOT NULL,
    apply_blackout         BOOLEAN NOT NULL DEFAULT FALSE,
    set_commission_pct     NUMERIC(8, 4),
    us_commission_pct      NUMERIC(8, 4),
    crypto_commission_pct  NUMERIC(8, 4),
    slippage_bps_set       INTEGER,
    slippage_bps_us        INTEGER,
    slippage_bps_crypto    INTEGER,
    gold_commission_pct    NUMERIC(8, 4),
    slippage_bps_gold      INTEGER
);

CREATE TABLE IF NOT EXISTS backtest_results (
    id                 BIGSERIAL PRIMARY KEY,
    run_id             BIGINT NOT NULL REFERENCES backtest_runs (id) ON DELETE CASCADE,
    market             TEXT NOT NULL CHECK (market IN ('SET', 'US', 'CRYPTO', 'GOLD')),
    currency           TEXT NOT NULL CHECK (currency IN ('THB', 'USD')),
    variant            TEXT NOT NULL CHECK (variant IN ('A', 'B', 'C', 'D')),
    label              TEXT NOT NULL,
    symbols_count      INTEGER NOT NULL,
    trades             INTEGER NOT NULL,
    open_positions     INTEGER NOT NULL,
    win_rate_pct       NUMERIC(8, 2) NOT NULL,
    profit_factor      NUMERIC(12, 2),
    expectancy_r       NUMERIC(10, 4) NOT NULL,
    net_return_pct     NUMERIC(12, 2) NOT NULL,
    max_drawdown_pct   NUMERIC(8, 2) NOT NULL,
    blocked_stage      INTEGER NOT NULL DEFAULT 0,
    blocked_chop       INTEGER NOT NULL DEFAULT 0,
    blocked_history    INTEGER NOT NULL DEFAULT 0,
    blocked_blackout   INTEGER NOT NULL DEFAULT 0,
    short_study_count  INTEGER NOT NULL DEFAULT 0,
    UNIQUE (run_id, market, variant)
);

CREATE INDEX IF NOT EXISTS idx_backtest_results_run_market
    ON backtest_results (run_id, market, variant);

INSERT INTO demo_accounts (account_id, market, currency, initial_capital, cash_balance, started_at)
SELECT 'GOLD', 'GOLD', 'USD',
       COALESCE((SELECT gold_capital_usd FROM user_settings WHERE id = 1), 19460),
       COALESCE((SELECT gold_capital_usd FROM user_settings WHERE id = 1), 19460),
       CURRENT_DATE
ON CONFLICT (account_id) DO NOTHING;

INSERT INTO watchlist_symbols (
    symbol, name, thai_name, market, sector, currency, is_active, is_tradable, qty_step
) VALUES (
    'GC=F', 'COMEX Gold Futures', 'ทองคำโลก (COMEX Gold)', 'GOLD',
    'Gold & Commodities', 'USD', TRUE, TRUE, 0.01
)
ON CONFLICT (symbol) DO NOTHING;

-- ============================================================================
-- Read-Only / Info-Only Equity Fundamentals Cache (SET & US only)
-- ============================================================================

CREATE TABLE IF NOT EXISTS symbol_fundamentals (
    symbol                  TEXT PRIMARY KEY REFERENCES watchlist_symbols (symbol) ON DELETE CASCADE,
    market                  TEXT NOT NULL CHECK (market IN ('SET', 'US')),
    price_currency          TEXT,
    financial_currency      TEXT,
    most_recent_quarter     DATE,
    fiscal_year_end         DATE,
    -- Valuation
    market_cap              NUMERIC(24, 2),
    trailing_pe             NUMERIC(14, 4),
    forward_pe              NUMERIC(14, 4),
    price_to_book           NUMERIC(14, 4),
    ev_to_ebitda            NUMERIC(14, 4),
    ev_to_revenue           NUMERIC(14, 4),
    -- Profitability (decimal fraction)
    operating_margin        NUMERIC(12, 6),
    profit_margin           NUMERIC(12, 6),
    roe                     NUMERIC(12, 6),
    roa                     NUMERIC(12, 6),
    -- Growth (decimal fraction)
    revenue_growth_yoy      NUMERIC(12, 6),
    earnings_growth_yoy     NUMERIC(12, 6),
    -- Financial Health & Cash Flow
    total_cash              NUMERIC(24, 2),
    total_debt              NUMERIC(24, 2),
    debt_to_equity          NUMERIC(14, 4),
    current_ratio           NUMERIC(14, 4),
    operating_cash_flow     NUMERIC(24, 2),
    free_cash_flow          NUMERIC(24, 2),
    dividend_yield          NUMERIC(12, 6),
    -- Metadata
    first_synced_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    fetch_status            TEXT NOT NULL DEFAULT 'OK'
                                CHECK (fetch_status IN ('OK', 'EMPTY', 'ERROR')),
    error_message           TEXT
);

CREATE INDEX IF NOT EXISTS idx_symbol_fundamentals_market_updated
    ON symbol_fundamentals (market, updated_at);