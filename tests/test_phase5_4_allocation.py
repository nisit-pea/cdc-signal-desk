"""Unit tests for Phase 5.4 Inverse-Volatility Allocation, Per-Market Risk (2B), and Per-Market ATR Stop."""

from __future__ import annotations

from datetime import date
from typing import Any
import pytest

from engine.paper_trader import PaperSettings, _load_settings, run_paper_trading_for_market
from engine.run_pipeline import PipelineSettings


def test_inverse_volatility_defaults_and_weights_sum_to_100():
    cfg = PipelineSettings()
    assert cfg.set_capital_thb == pytest.approx(566_000.0)
    assert cfg.us_capital_usd == pytest.approx(18_350.0)
    assert cfg.crypto_capital_usd == pytest.approx(4_780.0)
    assert cfg.gold_capital_usd == pytest.approx(19_460.0)

    fx = cfg.usd_thb_rate  # 34.5
    thb_vals = {
        "SET": cfg.set_capital_thb,
        "US": cfg.us_capital_usd * fx,
        "CRYPTO": cfg.crypto_capital_usd * fx,
        "GOLD": cfg.gold_capital_usd * fx,
    }
    total = sum(thb_vals.values())
    assert total == pytest.approx(2_035_355.0, abs=1.0)
    assert thb_vals["SET"] / total * 100 == pytest.approx(27.81, abs=0.05)
    assert thb_vals["US"] / total * 100 == pytest.approx(31.10, abs=0.05)
    assert thb_vals["CRYPTO"] / total * 100 == pytest.approx(8.10, abs=0.05)
    assert thb_vals["GOLD"] / total * 100 == pytest.approx(32.99, abs=0.05)


def test_pipeline_per_market_risk_and_atr_helpers():
    cfg = PipelineSettings()
    assert cfg.risk_per_trade_pct_for_market("SET") == pytest.approx(1.0)
    assert cfg.risk_per_trade_pct_for_market("US") == pytest.approx(1.0)
    assert cfg.risk_per_trade_pct_for_market("CRYPTO") == pytest.approx(0.5)
    assert cfg.risk_per_trade_pct_for_market("GOLD") == pytest.approx(1.0)

    assert cfg.atr_stop_multiplier_for_market("SET") == pytest.approx(2.5)
    assert cfg.atr_stop_multiplier_for_market("US") == pytest.approx(2.5)
    assert cfg.atr_stop_multiplier_for_market("CRYPTO") == pytest.approx(2.0)
    assert cfg.atr_stop_multiplier_for_market("GOLD") == pytest.approx(2.0)

    us_role = cfg.role_config_for_market("US")
    assert us_role.atr_multiplier == pytest.approx(2.5)
    assert us_role.bear_caution_atr_multiplier < us_role.atr_multiplier

    tight_cfg = PipelineSettings(crypto_atr_stop_multiplier=1.2)
    cr_role = tight_cfg.role_config_for_market("CRYPTO")
    assert cr_role.atr_multiplier == pytest.approx(1.2)
    assert cr_role.bear_caution_atr_multiplier == pytest.approx(0.78)


def test_paper_settings_load_backward_compat_and_phase54_columns():
    class _Cur:
        def __init__(self, row: tuple[Any, ...]) -> None:
            self._row = row

        def execute(self, sql: str, params: Any = None) -> None:
            return None

        def fetchone(self) -> tuple[Any, ...]:
            return self._row

    # Legacy 19-column row falls back cleanly to base risk_per_trade_pct & atr_stop_multiplier
    legacy_row = (1.5, 20.0, True, True, 2.0, 1.5, 0.075, 0.15, 0.25, 5, 5, 10, 0.10, 5, "B", "C", "A", "B", 6.0)
    s_leg = _load_settings(_Cur(legacy_row))
    assert s_leg.risk_per_trade_pct_for("CRYPTO") == pytest.approx(1.5)
    assert s_leg.atr_stop_multiplier_for("US") == pytest.approx(2.0)

    # Full 27-column Phase 5.4 row
    p54_row = legacy_row + (1.0, 1.0, 0.5, 1.0, 2.5, 2.5, 2.0, 2.0)
    s_p54 = _load_settings(_Cur(p54_row))
    assert s_p54.risk_per_trade_pct_for("SET") == pytest.approx(1.0)
    assert s_p54.risk_per_trade_pct_for("US") == pytest.approx(1.0)
    assert s_p54.risk_per_trade_pct_for("CRYPTO") == pytest.approx(0.5)
    assert s_p54.risk_per_trade_pct_for("GOLD") == pytest.approx(1.0)
    assert s_p54.atr_stop_multiplier_for("SET") == pytest.approx(2.5)
    assert s_p54.atr_stop_multiplier_for("US") == pytest.approx(2.5)
    assert s_p54.atr_stop_multiplier_for("CRYPTO") == pytest.approx(2.0)
    assert s_p54.atr_stop_multiplier_for("GOLD") == pytest.approx(2.0)
    assert s_p54.atr_caution_multiplier_for("US") == pytest.approx(1.5)


def test_paper_trader_crypto_uses_0_5_pct_risk_and_2x_atr_on_inverse_vol_wallet():
    class _CryptoMockCursor:
        def __init__(self) -> None:
            self.last_rows: list[Any] = []
            self.inserted_trades: list[tuple[Any, ...]] = []
            self.open_trades: list[tuple[Any, ...]] = []

        def __enter__(self) -> "_CryptoMockCursor":
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def execute(self, sql: str, params: Any = None) -> None:
            q = " ".join(sql.split()).upper()
            self.last_rows = []
            if "FROM DEMO_ACCOUNTS" in q:
                self.last_rows = [("CRYPTO", "USD", 4_780.0, 4_780.0, date(2026, 12, 1))]
            elif "FROM USER_SETTINGS" in q:
                # 27-col Phase 5.4 row: CRYPTO risk=0.50%, ATR=2.0x, zero fee/slip for exact math check
                self.last_rows = [
                    (
                        1.0, 20.0, True, True, 2.0, 1.5,
                        0.0, 0.0, 0.0, 0, 0, 0, 0.0, 0,
                        "B", "C", "A", "B", 6.0,
                        1.0, 1.0, 0.5, 1.0,
                        2.5, 2.5, 2.0, 2.0,
                    )
                ]
            elif "FROM WATCHLIST_SYMBOLS W" in q:
                self.last_rows = [
                    ("BTC-USD", 0.000001, date(2026, 12, 18), 51_000.0, 2_000.0, "NEUTRAL", False, "2A", "TREND", 1.0),
                ]
            elif "FROM DAILY_OHLCV" in q:
                self.last_rows = [
                    (date(2026, 12, 18), 50_000.0, 49_500.0, 51_000.0),
                    (date(2026, 12, 17), 49_000.0, 48_500.0, 49_800.0),
                ]
            elif "FROM DEMO_TRADES" in q and "SELECT ID, SYMBOL" in q:
                self.last_rows = list(self.open_trades)
            elif "FROM DEMO_TRADES" in q and "SELECT SYMBOL, ENTRY_PRICE" in q:
                self.last_rows = [(t[1], t[3], t[4], t[5]) for t in self.open_trades]
            elif "FROM DEMO_TRADES" in q and "SELECT SYMBOL, QTY, ENTRY_PRICE" in q:
                self.last_rows = [(t[1], t[5], t[3], t[7]) for t in self.open_trades]
            elif "COALESCE(SUM(REALIZED_PNL)" in q:
                self.last_rows = [(0.0,)]
            elif "FROM SIGNALS_LOG" in q and "IS_EXECUTABLE = TRUE" in q:
                # No precomputed suggested_stop_loss -> falls back to sig_atr * crypto_atr_stop (2000 * 2.0 = 4000)
                if params[0] == "BTC-USD" and params[1] == date(2026, 12, 17):
                    self.last_rows = [("FIRST_GREEN_BUY", 49_800.0, None, 2_000.0, 1.0, "2A", "TREND")]
            elif q.startswith("INSERT INTO DEMO_TRADES"):
                self.inserted_trades.append(params)
                self.open_trades.append((1, params[1], params[5], params[6], params[8], params[9], params[10], params[11]))
                self.last_rows = [(1,)]

        def fetchone(self) -> Any:
            return self.last_rows[0] if self.last_rows else None

        def fetchall(self) -> list[Any]:
            return list(self.last_rows)

    class _Conn:
        def __init__(self) -> None:
            self.cur = _CryptoMockCursor()
            self.committed = False

        def cursor(self) -> _CryptoMockCursor:
            return self.cur

        def commit(self) -> None:
            self.committed = True

    conn = _Conn()
    res = run_paper_trading_for_market(conn, "CRYPTO")
    assert conn.committed is True
    assert res["entries"] == 1

    # Equity = $4,780, CRYPTO risk = 0.50% -> risk budget = $23.90
    # Entry = $50,000, r_dist = 2.0 * $2,000 = $4,000 -> stop = $46,000
    # Qty = 23.90 / 4,000 = 0.005975 BTC (value $298.75 < 20% cap $956)
    tr = conn.cur.inserted_trades[0]
    assert tr[6] == pytest.approx(50_000.0)
    assert tr[7] == pytest.approx(46_000.0)
    assert tr[9] == pytest.approx(0.005975)
    assert tr[10] == pytest.approx(23.90, abs=0.01)