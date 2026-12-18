from dataclasses import dataclass
from typing import Optional
import pytest

from engine.market_rules import CorporateActionEvent
from engine.paper_trader import PaperSettings, compute_position_qty
from engine.run_pipeline import (
    PipelineSettings,
    build_signal_log_rows,
    evaluate_long_gate_status,
)


@dataclass(frozen=True)
class _DummyRegime:
    time: str
    chop14: Optional[float]
    er20: Optional[float]
    is_squeeze: Optional[bool]
    regime_label: Optional[str]


@dataclass(frozen=True)
class _DummyStage:
    time: str
    weekly_bar_date: Optional[str]
    weekly_stage: Optional[int]
    weekly_substage: Optional[str]
    stage_size_mult_long: Optional[float]
    stage_size_mult_short_study: Optional[float]


@dataclass(frozen=True)
class _DummySig:
    trade_date: str
    signal_type: str
    cdc_zone: str
    trigger_price: float
    suggested_stop_loss: Optional[float]
    rsi14: float
    atr14: float
    notes: str


@dataclass(frozen=True)
class _DummySnapshot:
    signals_log: list[_DummySig]


def test_per_market_default_gate_modes():
    ps = PipelineSettings()
    assert ps.gate_mode_for_market("SET") == "B"
    assert ps.gate_mode_for_market("US") == "C"
    assert ps.gate_mode_for_market("CRYPTO") == "A"
    assert ps.gate_mode_for_market("GOLD") == "B"

    paper = PaperSettings()
    assert paper.gate_mode_for("SET") == "B"
    assert paper.uses_stage_sizing("SET") is True
    assert paper.gate_mode_for("US") == "C"
    assert paper.uses_stage_sizing("US") is False
    assert paper.gate_mode_for("CRYPTO") == "A"
    assert paper.uses_stage_sizing("CRYPTO") is False
    assert paper.gate_mode_for("GOLD") == "B"
    assert paper.uses_stage_sizing("GOLD") is True


def test_evaluate_long_gate_status_all_modes_stage4_chop():
    regime_chop = _DummyRegime("2026-12-17", 65.0, 0.15, False, "CHOP")
    stage4_veto = _DummyStage("2026-12-17", "2026-12-11", 4, "4", 0.0, 1.0)
    stage2_ok = _DummyStage("2026-12-17", "2026-12-11", 2, "2A", 1.0, 0.0)
    regime_trend = _DummyRegime("2026-12-17", 40.0, 0.45, False, "TREND")

    # Stage 4 + CHOP:
    assert evaluate_long_gate_status("2026-12-17", "CRYPTO", regime_chop, stage4_veto, (), gate_mode="A") == "PASS"
    assert evaluate_long_gate_status("2026-12-17", "SET", regime_chop, stage4_veto, (), gate_mode="B") == "STAGE_VETO"
    assert evaluate_long_gate_status("2026-12-17", "US", regime_chop, stage4_veto, (), gate_mode="C") == "CHOP_GATED"
    assert evaluate_long_gate_status("2026-12-17", "SET", regime_chop, stage4_veto, (), gate_mode="D") == "STAGE_VETO"

    # Stage 2A + CHOP: Mode B passes (ignores CHOP), Mode C/D block CHOP
    assert evaluate_long_gate_status("2026-12-17", "SET", regime_chop, stage2_ok, (), gate_mode="B") == "PASS"
    assert evaluate_long_gate_status("2026-12-17", "US", regime_chop, stage2_ok, (), gate_mode="C") == "CHOP_GATED"
    assert evaluate_long_gate_status("2026-12-17", "SET", regime_chop, stage2_ok, (), gate_mode="D") == "CHOP_GATED"

    # Stage 4 + TREND: Mode C passes (ignores Stage), Mode B/D block Stage
    assert evaluate_long_gate_status("2026-12-17", "US", regime_trend, stage4_veto, (), gate_mode="C") == "PASS"
    assert evaluate_long_gate_status("2026-12-17", "SET", regime_trend, stage4_veto, (), gate_mode="B") == "STAGE_VETO"
    assert evaluate_long_gate_status("2026-12-17", "SET", regime_trend, stage4_veto, (), gate_mode="D") == "STAGE_VETO"


def test_history_and_blackout_respect_gate_mode():
    missing_stage = _DummyStage("2026-12-17", None, None, None, None, None)
    missing_regime = _DummyRegime("2026-12-17", None, None, None, None)
    regime_trend = _DummyRegime("2026-12-17", 40.0, 0.45, False, "TREND")
    stage2_ok = _DummyStage("2026-12-17", "2026-12-11", 2, "2A", 1.0, 0.0)

    # Mode A requires neither weekly stage nor regime
    assert evaluate_long_gate_status("2026-12-17", "CRYPTO", missing_regime, missing_stage, (), gate_mode="A") == "PASS"
    # Mode B needs stage only
    assert evaluate_long_gate_status("2026-12-17", "SET", missing_regime, stage2_ok, (), gate_mode="B") == "PASS"
    assert evaluate_long_gate_status("2026-12-17", "SET", regime_trend, missing_stage, (), gate_mode="B") == "INSUFFICIENT_HISTORY"
    # Mode C needs regime only
    assert evaluate_long_gate_status("2026-12-17", "US", regime_trend, missing_stage, (), gate_mode="C") == "PASS"
    assert evaluate_long_gate_status("2026-12-17", "US", missing_regime, stage2_ok, (), gate_mode="C") == "INSUFFICIENT_HISTORY"

    # Corporate action blackout still blocks SET/US even in Mode A
    xd = [CorporateActionEvent(type="XD", ex_date="2026-12-18", detail="฿1.00/sh")]
    assert evaluate_long_gate_status("2026-12-17", "SET", regime_trend, stage2_ok, xd, gate_mode="A") == "BLACKOUT_XD"


def test_build_signal_log_rows_sets_full_size_mult_when_stage_disabled():
    snap = _DummySnapshot(
        signals_log=[
            _DummySig(
                trade_date="2026-12-17",
                signal_type="FIRST_GREEN_BUY",
                cdc_zone="GREEN",
                trigger_price=100.0,
                suggested_stop_loss=95.0,
                rsi14=55.0,
                atr14=2.5,
                notes="First green",
            )
        ]
    )
    regime = [_DummyRegime("2026-12-17", 40.0, 0.45, False, "TREND")]
    stage4 = [_DummyStage("2026-12-17", "2026-12-11", 4, "4", 0.0, 1.0)]

    # Mode C (US): executable despite Stage 4, and stage_size_mult MUST be 1.0 (not 0.0)
    rows_c = build_signal_log_rows("NVDA", "US", True, snap, regime, stage4, (), gate_mode="C")
    assert len(rows_c) == 1
    assert rows_c[0].is_executable is True
    assert rows_c[0].block_reason is None
    assert rows_c[0].stage_size_mult == pytest.approx(1.0)

    # Confirm paper trader sizes non-zero qty with stage_size_mult=1.0
    qty = compute_position_qty(
        equity=10_000.0,
        cash_balance=10_000.0,
        exec_price=100.0,
        stop_loss=95.0,
        risk_per_trade_pct=1.5,
        max_position_pct=20.0,
        stage_size_mult=rows_c[0].stage_size_mult,
        commission_pct=0.15,
        qty_step=0.0001,
    )
    assert qty > 0.0

    # Mode B (SET): blocked by STAGE_VETO with stage_size_mult = 0.0
    rows_b = build_signal_log_rows("PTT.BK", "SET", True, snap, regime, stage4, (), gate_mode="B")
    assert rows_b[0].is_executable is False
    assert rows_b[0].block_reason == "STAGE_VETO"
    assert rows_b[0].stage_size_mult == pytest.approx(0.0)
