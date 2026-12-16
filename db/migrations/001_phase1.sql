-- ============================================================================
-- Migration 001: Phase 1 — 5Y History, CRYPTO Support, Regime Gate & Weekly Stage
-- Target: PostgreSQL (Neon / Supabase) — Safe to re-run (idempotent)
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. user_settings: อัปเดตค่าตั้งต้น (1-way commission) + เพิ่มคอลัมน์ CRYPTO/WHT/Slippage
-- ----------------------------------------------------------------------------
ALTER TABLE user_settings
    ALTER COLUMN us_capital_usd     SET DEFAULT 10000.00,
    ALTER COLUMN set_commission_pct SET DEFAULT 0.0750,
    ALTER COLUMN us_commission_pct  SET DEFAULT 0.1500,
    ADD COLUMN IF NOT EXISTS crypto_capital_usd    NUMERIC(16, 2) NOT NULL DEFAULT 10000.00
        CHECK (crypto_capital_usd >= 0),
    ADD COLUMN IF NOT EXISTS crypto_commission_pct NUMERIC(6, 4)  NOT NULL DEFAULT 0.2500
        CHECK (crypto_commission_pct >= 0),
    ADD COLUMN IF NOT EXISTS set_dividend_wht_pct  NUMERIC(5, 2)  NOT NULL DEFAULT 10.00
        CHECK (set_dividend_wht_pct BETWEEN 0 AND 100),
    ADD COLUMN IF NOT EXISTS us_dividend_wht_pct   NUMERIC(5, 2)  NOT NULL DEFAULT 15.00
        CHECK (us_dividend_wht_pct BETWEEN 0 AND 100),
    ADD COLUMN IF NOT EXISTS slippage_bps_set      INTEGER        NOT NULL DEFAULT 5
        CHECK (slippage_bps_set >= 0),
    ADD COLUMN IF NOT EXISTS slippage_bps_us       INTEGER        NOT NULL DEFAULT 5
        CHECK (slippage_bps_us >= 0),
    ADD COLUMN IF NOT EXISTS slippage_bps_crypto   INTEGER        NOT NULL DEFAULT 10
        CHECK (slippage_bps_crypto >= 0);

INSERT INTO user_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ปรับแถว id = 1 ให้ตรงสเปก Phase 1 ที่ล็อกไว้
-- (หมายเหตุ: หากรันซ้ำหลังผู้ใช้แก้ไขค่าเองผ่านหน้าเว็บ ค่า 3 ช่องนี้จะถูกตั้งกลับตามสเปก)
UPDATE user_settings
SET us_capital_usd     = 10000.00,
    set_commission_pct = 0.0750,
    us_commission_pct  = 0.1500,
    updated_at         = NOW()
WHERE id = 1;

-- ----------------------------------------------------------------------------
-- 2. watchlist_symbols: ขยาย market รองรับ CRYPTO + เพิ่ม is_tradable & qty_step
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT con.conname
        FROM pg_constraint con
        JOIN pg_attribute att
          ON att.attrelid = con.conrelid
         AND att.attnum = ANY(con.conkey)
        WHERE con.conrelid = 'watchlist_symbols'::regclass
          AND con.contype = 'c'
          AND att.attname = 'market'
          AND array_length(con.conkey, 1) = 1
    LOOP
        EXECUTE format('ALTER TABLE watchlist_symbols DROP CONSTRAINT %I', r.conname);
    END LOOP;
END $$;

ALTER TABLE watchlist_symbols
    ADD CONSTRAINT watchlist_symbols_market_check
        CHECK (market IN ('SET', 'US', 'CRYPTO', 'INDEX')),
    ADD COLUMN IF NOT EXISTS is_tradable BOOLEAN        NOT NULL DEFAULT TRUE,
    -- SET ใช้ dynamic board lot ใน market_rules (100 ถ้า < 500, 50 ถ้า >= 500) ไม่ยึดค่าคงที่ช่องนี้
    ADD COLUMN IF NOT EXISTS qty_step    NUMERIC(18, 8) NOT NULL DEFAULT 1
        CHECK (qty_step > 0);

UPDATE watchlist_symbols
SET is_tradable = FALSE,
    qty_step    = 1
WHERE market = 'INDEX';

UPDATE watchlist_symbols
SET qty_step = 0.000001
WHERE market = 'US';

UPDATE watchlist_symbols
SET qty_step = 0.00000001
WHERE market = 'CRYPTO';

-- ----------------------------------------------------------------------------
-- 3. corporate_actions: เพิ่มคอลัมน์ source (MANUAL ชนะ YFINANCE เมื่อวันซ้ำ)
-- ----------------------------------------------------------------------------
ALTER TABLE corporate_actions
    ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'YFINANCE'
        CHECK (source IN ('YFINANCE', 'MANUAL'));

-- ----------------------------------------------------------------------------
-- 4. daily_ohlcv: ขยายความละเอียดราคาเป็น NUMERIC(18, 8) และ volume เป็น NUMERIC(24, 4)
-- ----------------------------------------------------------------------------
ALTER TABLE daily_ohlcv
    ALTER COLUMN raw_open  TYPE NUMERIC(18, 8),
    ALTER COLUMN raw_high  TYPE NUMERIC(18, 8),
    ALTER COLUMN raw_low   TYPE NUMERIC(18, 8),
    ALTER COLUMN raw_close TYPE NUMERIC(18, 8),
    ALTER COLUMN adj_close TYPE NUMERIC(18, 8),
    ALTER COLUMN volume    TYPE NUMERIC(24, 4);

-- ----------------------------------------------------------------------------
-- 5. indicator_states: ขยาย 5 คอลัมน์ราคา/อินดิเคเตอร์ + เพิ่ม Regime, Weekly Stage & Gate
-- ----------------------------------------------------------------------------
ALTER TABLE indicator_states
    ALTER COLUMN last_raw_close  TYPE NUMERIC(18, 8),
    ALTER COLUMN ema12           TYPE NUMERIC(18, 8),
    ALTER COLUMN ema26           TYPE NUMERIC(18, 8),
    ALTER COLUMN atr14           TYPE NUMERIC(18, 8),
    ALTER COLUMN pivot_low_price TYPE NUMERIC(18, 8),
    -- Phase 1: Regime Gate (adj_* OHLC)
    ADD COLUMN IF NOT EXISTS chop14                      NUMERIC(10, 4) CHECK (chop14 BETWEEN 0 AND 100),
    ADD COLUMN IF NOT EXISTS er20                        NUMERIC(10, 6) CHECK (er20 BETWEEN 0 AND 1),
    ADD COLUMN IF NOT EXISTS is_squeeze                  BOOLEAN,
    ADD COLUMN IF NOT EXISTS regime_label                TEXT
        CHECK (regime_label IN ('TREND', 'CHOP', 'NEUTRAL')),
    -- Phase 1: Weekly Stage Analysis (EMA 30W only; NULL เมื่อข้อมูล < 34 สัปดาห์)
    ADD COLUMN IF NOT EXISTS weekly_bar_date             DATE,
    ADD COLUMN IF NOT EXISTS weekly_stage                INTEGER
        CHECK (weekly_stage IN (1, 2, 3, 4)),
    ADD COLUMN IF NOT EXISTS weekly_substage             TEXT
        CHECK (weekly_substage IN ('1A', '1', '1B', '2A', '2', '2B', '3A', '3', '3B', '4')),
    ADD COLUMN IF NOT EXISTS ema30_w                     NUMERIC(18, 8),
    ADD COLUMN IF NOT EXISTS ema30_slope_pct             NUMERIC(10, 4),
    ADD COLUMN IF NOT EXISTS dist_from_ma30_pct          NUMERIC(10, 4),
    ADD COLUMN IF NOT EXISTS s3_support_floor            NUMERIC(18, 8),
    ADD COLUMN IF NOT EXISTS intraweek_floor_breach      BOOLEAN        NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS vol_ratio_w                 NUMERIC(10, 4) CHECK (vol_ratio_w >= 0),
    ADD COLUMN IF NOT EXISTS stage_size_mult_long        NUMERIC(5, 2)  CHECK (stage_size_mult_long BETWEEN 0 AND 1),
    ADD COLUMN IF NOT EXISTS stage_size_mult_short_study NUMERIC(5, 2)  CHECK (stage_size_mult_short_study BETWEEN 0 AND 1),
    -- Phase 1: Combined Entry Gate Status
    ADD COLUMN IF NOT EXISTS gate_status                 TEXT
        CHECK (gate_status IN (
            'PASS', 'CHOP_GATED', 'STAGE_VETO', 'BLACKOUT_XD', 'BLACKOUT_SPLIT', 'INSUFFICIENT_HISTORY'
        ));

-- ----------------------------------------------------------------------------
-- 6. signals_log: ขยาย 3 คอลัมน์ราคา/ATR + เพิ่มฟิลด์ Phase 1 & สแน็ปช็อต
--    (signal_type คงแบบไม่มี CHECK เดิม เพื่อรองรับ FIRST_RED_SHORT_STUDY และเฟสถัดไป)
-- ----------------------------------------------------------------------------
ALTER TABLE signals_log
    ALTER COLUMN trigger_price       TYPE NUMERIC(18, 8),
    ALTER COLUMN suggested_stop_loss TYPE NUMERIC(18, 8),
    ALTER COLUMN atr14               TYPE NUMERIC(18, 8),
    ADD COLUMN IF NOT EXISTS direction       TEXT
        CHECK (direction IN ('LONG', 'SHORT', 'NEUTRAL')),
    ADD COLUMN IF NOT EXISTS is_executable   BOOLEAN        NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS block_reason    TEXT,
    ADD COLUMN IF NOT EXISTS weekly_stage    INTEGER
        CHECK (weekly_stage IN (1, 2, 3, 4)),
    ADD COLUMN IF NOT EXISTS weekly_substage TEXT
        CHECK (weekly_substage IN ('1A', '1', '1B', '2A', '2', '2B', '3A', '3', '3B', '4')),
    ADD COLUMN IF NOT EXISTS stage_size_mult NUMERIC(5, 2)  CHECK (stage_size_mult BETWEEN 0 AND 1),
    ADD COLUMN IF NOT EXISTS regime_label    TEXT
        CHECK (regime_label IN ('TREND', 'CHOP', 'NEUTRAL')),
    ADD COLUMN IF NOT EXISTS chop14          NUMERIC(10, 4) CHECK (chop14 BETWEEN 0 AND 100),
    ADD COLUMN IF NOT EXISTS er20            NUMERIC(10, 6) CHECK (er20 BETWEEN 0 AND 1);

-- บังคับระดับฐานข้อมูล: สัญญาณ SHORT (Study-Only) ห้ามเป็น executable
ALTER TABLE signals_log
    DROP CONSTRAINT IF EXISTS signals_log_short_non_executable_check;
ALTER TABLE signals_log
    ADD CONSTRAINT signals_log_short_non_executable_check
        CHECK (direction <> 'SHORT' OR is_executable = FALSE);

UPDATE signals_log
SET direction = CASE
    WHEN signal_type IN ('BUY_SIGNAL', 'FIRST_GREEN_BUY', 'RE_ENTRY', 'EXIT_SIGNAL') THEN 'LONG'
    WHEN signal_type = 'FIRST_RED_SHORT_STUDY' THEN 'SHORT'
    WHEN signal_type = 'BEAR_CAUTION' THEN 'NEUTRAL'
    ELSE NULL
END
WHERE direction IS NULL;

COMMIT;
