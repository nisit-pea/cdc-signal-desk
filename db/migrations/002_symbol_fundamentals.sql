-- ============================================================================
-- Migration 002: symbol_fundamentals (Read-Only / Info Only Fundamentals Cache)
-- Strictly independent table — does NOT alter any existing table.
-- Only populated for SET and US equities (skips GOLD, CRYPTO, INDEX).
--
-- Unit conventions (normalized from yfinance):
--   * market_cap                           : in `price_currency`
--   * total_cash, total_debt,
--     operating_cash_flow, free_cash_flow  : in `financial_currency`
--   * operating_margin, profit_margin,
--     roe, roa, revenue_growth_yoy,
--     earnings_growth_yoy, dividend_yield  : decimal fraction (e.g. 0.0513 = 5.13%)
--   * debt_to_equity                       : ratio x (e.g. 0.4968 = 0.50x / 49.68%)
--   * current_ratio, trailing_pe,
--     forward_pe, price_to_book,
--     ev_to_ebitda, ev_to_revenue          : multiple / ratio x
-- ============================================================================

CREATE TABLE IF NOT EXISTS symbol_fundamentals (
    symbol                  TEXT PRIMARY KEY REFERENCES watchlist_symbols (symbol) ON DELETE CASCADE,
    market                  TEXT NOT NULL CHECK (market IN ('SET', 'US')),
    price_currency          TEXT,
    financial_currency      TEXT,
    most_recent_quarter     DATE,
    fiscal_year_end         DATE,

    -- 1. Valuation (6)
    market_cap              NUMERIC(24, 2),
    trailing_pe             NUMERIC(14, 4),
    forward_pe              NUMERIC(14, 4),
    price_to_book           NUMERIC(14, 4),
    ev_to_ebitda            NUMERIC(14, 4),
    ev_to_revenue           NUMERIC(14, 4),

    -- 2. Profitability (4, decimal fraction)
    operating_margin        NUMERIC(12, 6),
    profit_margin           NUMERIC(12, 6),
    roe                     NUMERIC(12, 6),
    roa                     NUMERIC(12, 6),

    -- 3. Growth (2, decimal fraction)
    revenue_growth_yoy      NUMERIC(12, 6),
    earnings_growth_yoy     NUMERIC(12, 6),

    -- 4. Financial Health & Cash Flow (7)
    total_cash              NUMERIC(24, 2),
    total_debt              NUMERIC(24, 2),
    debt_to_equity          NUMERIC(14, 4),
    current_ratio           NUMERIC(14, 4),
    operating_cash_flow     NUMERIC(24, 2),
    free_cash_flow          NUMERIC(24, 2),
    dividend_yield          NUMERIC(12, 6),

    -- Sync Metadata
    first_synced_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    fetch_status            TEXT NOT NULL DEFAULT 'OK'
                                CHECK (fetch_status IN ('OK', 'EMPTY', 'ERROR')),
    error_message           TEXT
);

CREATE INDEX IF NOT EXISTS idx_symbol_fundamentals_market_updated
    ON symbol_fundamentals (market, updated_at);
