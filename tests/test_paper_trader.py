import pytest
from engine.paper_trader import (
    apply_slippage,
    compute_closed_trade_metrics,
    compute_position_qty,
    evaluate_exit_condition,
    floor_to_step,
    get_qty_step,
    ratchet_stop_loss,
)


def test_apply_slippage_buy_and_sell():
    assert apply_slippage(100.0, "BUY", 5) == pytest.approx(100.05)
    assert apply_slippage(100.0, "SELL", 5) == pytest.approx(99.95)
    assert apply_slippage(100.0, "BUY", 0) == pytest.approx(100.0)


def test_get_qty_step_rules():
    assert get_qty_step(120.0, "SET", round_set_lot=True) == 100.0
    assert get_qty_step(520.0, "SET", round_set_lot=True) == 50.0
    assert get_qty_step(120.0, "SET", round_set_lot=False) == 1.0
    assert get_qty_step(150.0, "US", db_qty_step=0.001) == 0.001
    assert get_qty_step(50000.0, "CRYPTO") == 0.000001


def test_floor_to_step():
    assert floor_to_step(299.9, 100.0) == 200.0
    assert floor_to_step(99.9, 100.0) == 0.0
    assert floor_to_step(0.1234567, 0.0001) == pytest.approx(0.1234)


def test_compute_position_qty_set_with_stage_mult():
    # Equity 1,000,000 THB, risk 1% = 10,000, mult 0.5 -> risk budget 5,000
    # Entry 100, Stop 95 -> risk/share = 5 -> qty_by_risk = 1,000
    qty = compute_position_qty(
        equity=1_000_000.0,
        cash_balance=1_000_000.0,
        exec_price=100.0,
        stop_loss=95.0,
        risk_per_trade_pct=1.0,
        max_position_pct=20.0,
        stage_size_mult=0.5,
        commission_pct=0.075,
        qty_step=100.0,
    )
    assert qty == 1000.0


def test_compute_position_qty_capped_by_cash():
    # Cash only 25,000 THB, price 100, comm 0.075% -> max ~249.8 -> floored to 200 shares
    qty = compute_position_qty(
        equity=1_000_000.0,
        cash_balance=25_000.0,
        exec_price=100.0,
        stop_loss=95.0,
        risk_per_trade_pct=1.0,
        max_position_pct=20.0,
        stage_size_mult=1.0,
        commission_pct=0.075,
        qty_step=100.0,
    )
    assert qty == 200.0


def test_compute_position_qty_skips_when_below_one_lot():
    qty = compute_position_qty(
        equity=1_000_000.0,
        cash_balance=5_000.0,
        exec_price=100.0,
        stop_loss=95.0,
        risk_per_trade_pct=1.0,
        max_position_pct=20.0,
        stage_size_mult=1.0,
        commission_pct=0.075,
        qty_step=100.0,
    )
    assert qty == 0.0


def test_evaluate_exit_condition_and_xd_guard():
    assert (
        evaluate_exit_condition(
            raw_close=105.0,
            current_stop_loss=95.0,
            active_signal="EXIT_SIGNAL",
            has_exit_signal_today=False,
            is_ex_date_today=False,
            corp_action_guard_enabled=True,
        )
        == "EXIT_SIGNAL"
    )
    # Stop hit on normal day -> exit
    assert (
        evaluate_exit_condition(
            raw_close=94.0,
            current_stop_loss=95.0,
            active_signal="NEUTRAL",
            has_exit_signal_today=False,
            is_ex_date_today=False,
            corp_action_guard_enabled=True,
        )
        == "ATR_TRAILING_STOP"
    )
    # Stop hit on XD day with guard enabled -> hold
    assert (
        evaluate_exit_condition(
            raw_close=94.0,
            current_stop_loss=95.0,
            active_signal="NEUTRAL",
            has_exit_signal_today=False,
            is_ex_date_today=True,
            corp_action_guard_enabled=True,
        )
        is None
    )


def test_ratchet_stop_loss_only_moves_up():
    assert ratchet_stop_loss(95.0, 98.5) == 98.5
    assert ratchet_stop_loss(98.5, 96.0) == 98.5


def test_compute_closed_trade_metrics():
    pnl, r_mult = compute_closed_trade_metrics(
        entry_price=100.0,
        exit_price=110.0,
        qty=100.0,
        entry_fee=7.5,
        exit_fee=8.25,
        initial_risk_amount=500.0,
    )
    assert pnl == pytest.approx(984.25)
    assert r_mult == pytest.approx(1.9685)
