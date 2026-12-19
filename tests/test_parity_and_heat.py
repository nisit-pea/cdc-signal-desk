"""Unit tests for Phase 5.2 Parity Upgrade, Portfolio Heat Cap, and PF/ExpR Audit."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Optional
import csv
import pytest

from engine.backtest_phase1 import (
    ClosedTradeRecord,
    SymbolBacktestInput,
    VariantMetrics,
    export_trades_ledger,
    format_pf_expectancy_audit,
    run_market_backtest_with_trades,
)
from engine.paper_trader import (
    PaperSettings,
    compute_open_portfolio_heat,
    compute_position_qty,
    compute_position_qty_with_heat,
    compute_remaining_portfolio_heat,
    compute_stop_exit_raw_price,
    evaluate_exit_condition,
    floor_to_step,
    get_qty_step,
    run_paper_trading_for_market,
)
from engine.run_pipeline import PipelineSettings


def test_default_portfolio_heat_cap_is_6_pct():
    assert PipelineSettings().max_portfolio_risk_pct == pytest.approx(6.0)
    assert PaperSettings().max_portfolio_risk_pct == pytest.approx(6.0)


def test_open_portfolio_heat_excludes_profit_locked_trailing_stops():
    # Pos 1: entry 100, stop 95, qty 100 -> open heat = 500
    # Pos 2: entry 50, stop 55 (trailing stop above entry!), qty 200 -> open heat = 0
    # Pos 3: entry 20, stop 18, qty 500 -> open heat = 1,000
    open_heat = compute_open_portfolio_heat([
        (100.0, 95.0, 100.0),
        (50.0, 55.0, 200.0),
        (20.0, 18.0, 500.0),
    ])
    assert open_heat == pytest.approx(1500.0)

    # Equity 100,000, cap 6.0% -> max heat 6,000 -> remaining = 4,500
    rem = compute_remaining_portfolio_heat(100_000.0, 6.0, open_heat)
    assert rem == pytest.approx(4500.0)

    # Over-heated portfolio clamps to 0.0
    assert compute_remaining_portfolio_heat(100_000.0, 6.0, 7200.0) == pytest.approx(0.0)


def test_position_sizing_scales_down_to_remaining_heat_and_blocks_when_zero():
    # Equity = 1,000,000 THB, risk_per_trade = 1.5% (15,000 THB), max_pos = 50%
    # Entry = 100, Stop = 90 (risk/unit = 10), SET board lot = 100
    # Unheated qty = 15,000 / 10 = 1,500 shares
    qty_full, scaled_full = compute_position_qty_with_heat(
        equity=1_000_000.0,
        cash_balance=1_000_000.0,
        exec_price=100.0,
        stop_loss=90.0,
        risk_per_trade_pct=1.5,
        max_position_pct=50.0,
        stage_size_mult=1.0,
        commission_pct=0.075,
        qty_step=100.0,
        remaining_heat=60_000.0,
    )
    assert qty_full == pytest.approx(1500.0)
    assert scaled_full is False

    # Remaining heat = 6,500 THB -> raw_qty = 650 -> floored to SET lot 100 -> 600 shares (scaled=True)
    qty_scaled, scaled_flag = compute_position_qty_with_heat(
        equity=1_000_000.0,
        cash_balance=1_000_000.0,
        exec_price=100.0,
        stop_loss=90.0,
        risk_per_trade_pct=1.5,
        max_position_pct=50.0,
        stage_size_mult=1.0,
        commission_pct=0.075,
        qty_step=100.0,
        remaining_heat=6_500.0,
    )
    assert qty_scaled == pytest.approx(600.0)
    assert scaled_flag is True

    # Remaining heat = 500 THB -> raw_qty = 50 < SET lot 100 -> blocked (0.0)
    qty_tiny, tiny_scaled = compute_position_qty_with_heat(
        equity=1_000_000.0,
        cash_balance=1_000_000.0,
        exec_price=100.0,
        stop_loss=90.0,
        risk_per_trade_pct=1.5,
        max_position_pct=50.0,
        stage_size_mult=1.0,
        commission_pct=0.075,
        qty_step=100.0,
        remaining_heat=500.0,
    )
    assert qty_tiny == 0.0
    assert tiny_scaled is True

    # Remaining heat = 0 -> strictly blocked
    assert (
        compute_position_qty(
            equity=1_000_000.0,
            cash_balance=1_000_000.0,
            exec_price=100.0,
            stop_loss=90.0,
            risk_per_trade_pct=1.5,
            max_position_pct=50.0,
            stage_size_mult=1.0,
            commission_pct=0.075,
            qty_step=100.0,
            remaining_heat=0.0,
        )
        == 0.0
    )


def test_intraday_stop_gap_down_and_xd_guard_parity():
    # Intraday wick drops below stop (94.0 <= 95.0) even though close rebounds to 98.0
    reason = evaluate_exit_condition(
        raw_close=98.0,
        raw_low=94.0,
        current_stop_loss=95.0,
        active_signal="NEUTRAL",
        has_exit_signal_today=False,
        is_ex_date_today=False,
        corp_action_guard_enabled=True,
    )
    assert reason == "ATR_TRAILING_STOP"

    # Normal intraday stop (open 97.0 > stop 95.0) fills at stop 95.0
    assert compute_stop_exit_raw_price(
        raw_open=97.0, raw_close=98.0, current_stop_loss=95.0, intraday=True
    ) == pytest.approx(95.0)

    # Gap-down open (open 91.0 < stop 95.0) fills conservatively at open 91.0
    assert compute_stop_exit_raw_price(
        raw_open=91.0, raw_close=92.0, current_stop_loss=95.0, intraday=True
    ) == pytest.approx(91.0)

    # XD Guard suppresses intraday stop on ex-date when enabled
    reason_xd = evaluate_exit_condition(
        raw_close=94.0,
        raw_low=93.0,
        current_stop_loss=95.0,
        active_signal="NEUTRAL",
        has_exit_signal_today=False,
        is_ex_date_today=True,
        corp_action_guard_enabled=True,
    )
    assert reason_xd is None

    # Backward compatibility: without raw_low, evaluates raw_close only
    reason_legacy = evaluate_exit_condition(
        raw_close=98.0,
        current_stop_loss=95.0,
        active_signal="NEUTRAL",
        has_exit_signal_today=False,
        is_ex_date_today=False,
        corp_action_guard_enabled=True,
    )
    assert reason_legacy is None


def test_board_lot_and_qty_step_parity():
    assert get_qty_step(15.0, "SET", round_set_lot=True) == 100.0
    assert get_qty_step(520.0, "SET", round_set_lot=True) == 50.0
    assert get_qty_step(15.0, "SET", round_set_lot=False) == 1.0
    assert get_qty_step(2650.0, "GOLD") == pytest.approx(0.01)
    assert floor_to_step(1275.4, 100.0) == pytest.approx(1200.0)
    assert floor_to_step(0.539, 0.01) == pytest.approx(0.53)


def test_pf_vs_expectancy_audit_and_trade_ledger_export(tmp_path: Path):
    # Demonstrate Dollar PF vs Unweighted R-PF divergence:
    # Trade 1 (stage_mult=1.0, risk=1000): wins +2.0R (+2000$)
    # Trade 2 (stage_mult=0.5, risk=500):  loses -0.8R (-400$, early EXIT_SIGNAL)
    # Trade 3 (stage_mult=0.5, risk=500):  loses -0.6R (-300$, early EXIT_SIGNAL)
    # Dollar PF = 2000 / 700 = 2.86, while R-PF = 2.0 / 1.4 = 1.43, ExpR = +0.20R
    trades = [
        ClosedTradeRecord(
            market="SET", variant="B", symbol="AAA.BK",
            entry_date="2026-01-05", exit_date="2026-02-05", holding_bars=22,
            entry_fill=100.0, exit_fill=120.0, qty=100.0, stage_size_mult=1.0,
            scaled_by_heat=False, initial_stop=90.0, final_stop=112.0,
            initial_risk_amount=1000.0, entry_comm=10.0, exit_comm=10.0,
            realized_pnl=2000.0, r_multiple=2.0, exit_reason="EXIT_SIGNAL",
        ),
        ClosedTradeRecord(
            market="SET", variant="B", symbol="BBB.BK",
            entry_date="2026-03-02", exit_date="2026-03-10", holding_bars=6,
            entry_fill=50.0, exit_fill=46.0, qty=100.0, stage_size_mult=0.5,
            scaled_by_heat=True, initial_stop=45.0, final_stop=45.0,
            initial_risk_amount=500.0, entry_comm=4.0, exit_comm=4.0,
            realized_pnl=-400.0, r_multiple=-0.8, exit_reason="EXIT_SIGNAL",
        ),
        ClosedTradeRecord(
            market="SET", variant="B", symbol="CCC.BK",
            entry_date="2026-04-01", exit_date="2026-04-08", holding_bars=5,
            entry_fill=50.0, exit_fill=47.0, qty=100.0, stage_size_mult=0.5,
            scaled_by_heat=False, initial_stop=45.0, final_stop=45.0,
            initial_risk_amount=500.0, entry_comm=4.0, exit_comm=4.0,
            realized_pnl=-300.0, r_multiple=-0.6, exit_reason="EXIT_SIGNAL",
        ),
    ]
    vm = VariantMetrics(
        market="SET", currency="THB", variant="B", label="+Weekly Stage",
        symbols_count=3, trades=3, open_positions=0, win_rate_pct=33.33,
        profit_factor=2.86, expectancy_r=0.200, net_return_pct=1.30,
        max_drawdown_pct=0.70, blocked_stage=0, blocked_chop=0,
        blocked_history=0, blocked_blackout=0, short_study_count=3,
        r_profit_factor=1.43, avg_win_r=2.0, avg_loss_r=0.70, median_r=-0.6,
        time_in_market_pct=18.5, blocked_heat=0, scaled_by_heat=1,
        exits_by_stop=0, exits_by_signal=3,
    )
    audit_txt = format_pf_expectancy_audit([vm], {("SET", "B"): trades})
    assert "Size/Stage-Weight Gap" in audit_txt
    assert "EarlyExit(AvgL=0.70R)" in audit_txt

    csv_path = tmp_path / "ledger.csv"
    export_trades_ledger(csv_path, trades)
    with csv_path.open("r", encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))
    assert len(rows) == 3
    assert rows[1]["scaled_by_heat"] == "True"
    assert rows[0]["exit_reason"] == "EXIT_SIGNAL"


class _MockCursor:
    """Minimal DB cursor mock verifying T+1 Open entry + Heat scaling + Intraday Stop."""

    def __init__(self) -> None:
        self.last_rows: list[Any] = []
        self.inserted_trades: list[tuple[Any, ...]] = []
        self.inserted_txs: list[tuple[Any, ...]] = []
        self.closed_trades: list[tuple[Any, ...]] = []
        self.open_trades: list[tuple[Any, ...]] = [
            # Existing open trade consuming 5,200 USD heat out of 6,000 USD cap (equity=100,000 * 6%)
            # Entry=100, Stop=74, qty=200 -> open heat = (100 - 74) * 200 = 5,200 USD
            (1, "OLD", date(2026, 12, 10), 100.0, 74.0, 200.0, 5200.0, 30.0),
        ]

    def __enter__(self) -> "_MockCursor":
        return self

    def __exit__(self, *args: Any) -> None:
        return None

    def execute(self, sql: str, params: Any = None) -> None:
        q = " ".join(sql.split()).upper()
        self.last_rows = []
        if "FROM DEMO_ACCOUNTS" in q:
            self.last_rows = [("US", "USD", 100_000.0, 80_000.0, date(2026, 12, 1))]
        elif "FROM USER_SETTINGS" in q:
            # risk=1.5%, max_pos=50%, max_portfolio_risk_pct=6.0%, us_gate_mode='C'
            self.last_rows = [(1.5, 50.0, True, True, 2.0, 1.5, 0.075, 0.0, 0.25, 0, 0, 0, 0.1, 0, "B", "C", "A", "B", 6.0)]
        elif "FROM WATCHLIST_SYMBOLS W" in q:
            self.last_rows = [
                ("OLD", 0.0001, date(2026, 12, 17), 100.0, 5.0, "NEUTRAL", False, "2", "TREND", 1.0),
                ("NEW", 0.0001, date(2026, 12, 17), 52.0, 2.0, "NEUTRAL", False, "2A", "TREND", 1.0),
            ]
        elif "FROM DAILY_OHLCV" in q:
            sym = params[0]
            if sym == "OLD":
                self.last_rows = [
                    (date(2026, 12, 17), 100.0, 99.0, 100.0),
                    (date(2026, 12, 16), 100.0, 99.0, 100.0),
                ]
            else:
                # NEW opens at 50.0 (T+1 Open) and stays above stop (low=49.0 > stop=46.0)
                self.last_rows = [
                    (date(2026, 12, 17), 50.0, 49.0, 52.0),
                    (date(2026, 12, 16), 48.0, 47.0, 49.0),
                ]
        elif "FROM DEMO_TRADES" in q and "SELECT ID, SYMBOL" in q:
            self.last_rows = list(self.open_trades)
        elif "FROM DEMO_TRADES" in q and "SELECT SYMBOL, ENTRY_PRICE" in q:
            self.last_rows = [(t[1], t[3], t[4], t[5]) for t in self.open_trades]
        elif "FROM DEMO_TRADES" in q and "SELECT SYMBOL, QTY, ENTRY_PRICE" in q:
            self.last_rows = [(t[1], t[5], t[3], t[7]) for t in self.open_trades]
        elif "COALESCE(SUM(REALIZED_PNL)" in q:
            self.last_rows = [(0.0,)]
        elif "FROM SIGNALS_LOG" in q and "SIGNAL_TYPE = 'EXIT_SIGNAL'" in q:
            self.last_rows = []
        elif "FROM SIGNALS_LOG" in q and "IS_EXECUTABLE = TRUE" in q:
            sym, dt = params[0], params[1]
            # Executable LONG signal was logged on T = 2026-12-16 -> fills at T+1 Open = 50.0
            if sym == "NEW" and dt == date(2026, 12, 16):
                # trigger=49.0, suggested_stop=45.0 -> r_dist = 4.0 -> stop = 50.0 - 4.0 = 46.0
                self.last_rows = [("FIRST_GREEN_BUY", 49.0, 45.0, 2.0, 1.0, "2A", "TREND")]
        elif "FROM DEMO_TRANSACTIONS" in q:
            self.last_rows = []
        elif "FROM CORPORATE_ACTIONS" in q:
            self.last_rows = []
        elif q.startswith("INSERT INTO DEMO_TRADES"):
            self.inserted_trades.append(params)
            # Add to open_trades so Step 3 intraday check evaluates it
            self.open_trades.append((2, params[1], params[5], params[6], params[8], params[9], params[10], params[11]))
            self.last_rows = [(2,)]
        elif q.startswith("INSERT INTO DEMO_TRANSACTIONS"):
            self.inserted_txs.append(params)
        elif q.startswith("UPDATE DEMO_TRADES SET STATUS = 'CLOSED'"):
            self.closed_trades.append(params)

    def fetchone(self) -> Any:
        return self.last_rows[0] if self.last_rows else None

    def fetchall(self) -> list[Any]:
        return list(self.last_rows)


class _MockConn:
    def __init__(self) -> None:
        self.cur = _MockCursor()
        self.committed = False

    def cursor(self) -> _MockCursor:
        return self.cur

    def commit(self) -> None:
        self.committed = True


def test_paper_trader_t1_open_and_heat_scaling_end_to_end():
    conn = _MockConn()
    res = run_paper_trading_for_market(conn, "US")
    assert conn.committed is True
    assert res["entries"] == 1
    assert res["scaled_by_heat"] == 1
    assert res["blocked_heat"] == 0

    # Verify T+1 Open fill (50.0, not EOD close 52.0) and heat-scaled qty:
    # Equity = 80,000 + 200*100 = 100,000 -> Max heat (6%) = 6,000
    # Existing open heat = 5,200 -> Remaining heat = 800
    # Normal 1.5% risk = 1,500, trimmed to Remaining Heat = 800
    # Risk/unit = 50.0 - 46.0 = 4.0 -> qty = 800 / 4.0 = 200.0 shares!
    trade_params = conn.cur.inserted_trades[0]
    assert trade_params[1] == "NEW"
    assert trade_params[6] == pytest.approx(50.0)   # entry_price = T+1 Open
    assert trade_params[7] == pytest.approx(46.0)   # initial_stop_loss = 50 - 4
    assert trade_params[9] == pytest.approx(200.0)  # heat-scaled qty
    assert trade_params[10] == pytest.approx(800.0) # initial_risk_amount == Remaining Heat

    tx_params = conn.cur.inserted_txs[0]
    assert tx_params[5] == pytest.approx(50.0)      # raw_price = raw_open
    assert "[heat-scaled]" in tx_params[12]
    assert "T+1 Open" in tx_params[12]
