from datetime import datetime, timezone
import pytest

from engine.market_rules import (
    CorporateActionEvent,
    GOLD_QTY_STEP,
    GOLD_TICK_SIZE,
    calculate_position_size,
    evaluate_entry_blackout,
    floor_to_valid_tick,
    get_qty_step,
    get_tick_size,
)
from engine.run_pipeline import (
    resolve_symbol_calendar,
    should_drop_unclosed_bar,
)


def test_gold_tick_size_and_strict_floor():
    assert get_tick_size(2650.0, "GOLD") == pytest.approx(GOLD_TICK_SIZE)
    assert floor_to_valid_tick(2654.39, "GOLD") == pytest.approx(2654.30)
    assert floor_to_valid_tick(2654.30, "GOLD") == pytest.approx(2654.30)
    assert floor_to_valid_tick(-10.0, "GOLD") == pytest.approx(GOLD_TICK_SIZE)


def test_gold_qty_step_and_position_sizing():
    assert get_qty_step(2650.0, "GOLD") == pytest.approx(GOLD_QTY_STEP)
    # $10,000 wallet, 1.5% risk ($150), 20% max pos ($2,000), stop distance $100/oz
    res = calculate_position_size(
        raw_entry_price=2650.0,
        raw_stop_loss=2550.04,  # strictly floored to 2550.00
        portfolio_capital=10_000.0,
        risk_per_trade_pct=1.5,
        max_position_pct=20.0,
        market="GOLD",
    )
    assert res.stop_loss == pytest.approx(2550.0)
    # Max position cap = $2,000 / 2650 = 0.7547... -> floored to 0.01 oz = 0.75 oz
    assert res.recommended_shares == pytest.approx(0.75)
    assert res.capped_by_max_position is True
    assert res.position_value == pytest.approx(1987.5)


def test_gold_skips_corporate_action_blackout():
    actions = [CorporateActionEvent(type="XD", ex_date="2026-12-18", detail="$1.00")]
    assert evaluate_entry_blackout("2026-12-17", actions, "GOLD") is None


def test_gold_calendar_and_comex_closed_bar_guard():
    assert resolve_symbol_calendar("GC=F", "GOLD", "USD") == ("GOLD", "USD", False)
    # 21:30 UTC (before 22:15 UTC settle guard) -> drop today's unclosed bar
    before_close = datetime(2026, 12, 17, 21, 30, tzinfo=timezone.utc)
    assert should_drop_unclosed_bar("2026-12-17", "GOLD", before_close) is True
    # 22:30 UTC (after 22:15 UTC settle guard) -> keep today's closed bar
    after_close = datetime(2026, 12, 17, 22, 30, tzinfo=timezone.utc)
    assert should_drop_unclosed_bar("2026-12-17", "GOLD", after_close) is False
