"""Phase 1 Pass Gate tests: Non-Repainting Truncation, Edge Cases, Rules & Backtest."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Sequence

import numpy as np
import pandas as pd
import pytest

from engine.backtest_phase1 import SymbolBacktestInput, run_market_backtest
from engine.indicators import OHLCVBar
from engine.market_rules import (
    CRYPTO_QTY_STEP,
    CRYPTO_TICK_SIZE,
    US_QTY_STEP,
    CorporateActionEvent,
    calculate_position_size,
    compute_raw_atr_stop,
    evaluate_entry_blackout,
    floor_to_valid_tick,
    merge_corporate_actions,
)
from engine.regime import RegimePoint, compute_regime_series
from engine.run_pipeline import (
    PipelineSettings,
    WatchlistSymbol,
    _generate_sample_bars,
    build_signal_log_rows,
    resolve_symbol_calendar,
    should_drop_unclosed_bar,
)
from engine.stage_weekly import (
    STAGE_MULT_LONG,
    STAGE_MULT_SHORT_STUDY,
    WeeklyStagePoint,
    classify_weekly_substage,
    compute_weekly_stage_series,
)
from engine.state_machine import BullDivMemoryState, RoleMachineSnapshot, SignalLogRecord


def _make_bars(
    dates: Sequence[pd.Timestamp],
    closes: Sequence[float],
    *,
    spread: float = 0.01,
    volume: float = 1_000_000.0,
) -> list[OHLCVBar]:
    out: list[OHLCVBar] = []
    for d, c in zip(dates, closes):
        hi = c * (1.0 + spread)
        lo = max(1e-8, c * (1.0 - spread))
        out.append(
            OHLCVBar(
                time=d.date().isoformat(),
                open=c,
                high=hi,
                low=lo,
                close=c,
                adj_open=c,
                adj_high=hi,
                adj_low=lo,
                adj_close=c,
                volume=volume,
            )
        )
    return out


# ---------------------------------------------------------------------------
# 1. Regime Gate: Truncation & Edge Cases
# ---------------------------------------------------------------------------


def test_regime_truncation_is_strictly_non_repainting():
    rng = np.random.default_rng(42)
    n = 120
    dates = pd.date_range("2025-01-06", periods=n, freq="B")
    closes = 100.0 + np.cumsum(rng.normal(0.05, 1.8, n))
    bars = _make_bars(dates, closes, spread=0.015)

    full = compute_regime_series(bars)
    for cutoff in (1, 14, 19, 20, 21, 35, 73, 100, n):
        part = compute_regime_series(bars[:cutoff])
        assert part == full[:cutoff], f"Regime repainted at cutoff={cutoff}"


def test_regime_flat_and_monotonic_edge_cases():
    dates = pd.date_range("2025-01-06", periods=40, freq="B")
    flat = _make_bars(dates, [100.0] * 40, spread=0.0)
    res_flat = compute_regime_series(flat)
    assert res_flat[-1].chop14 is None
    assert res_flat[-1].er20 == 0.0
    assert res_flat[-1].regime_label == "CHOP"

    up = _make_bars(dates, [100.0 + i for i in range(40)], spread=0.001)
    res_up = compute_regime_series(up)
    assert res_up[-1].er20 == 1.0
    assert res_up[-1].chop14 is not None and 0.0 <= res_up[-1].chop14 < 38.2
    assert res_up[-1].regime_label == "TREND"


# ---------------------------------------------------------------------------
# 2. Weekly Stage: Truncation (incl. Friday holiday & CRYPTO Sun) & Edge Cases
# ---------------------------------------------------------------------------


def test_weekly_stage_truncation_set_friday_holiday_and_s3_breach():
    # 90 full Mon-Fri weeks starting Monday 2025-01-06 -> 450 bars
    dates = list(pd.date_range("2025-01-06", periods=90 * 5, freq="B"))
    closes: list[float] = []
    for i in range(len(dates)):
        w = i // 5
        if w < 40:
            closes.append(100.0)
        elif w < 65:
            closes.append(100.0 + (w - 39) * 4.0)  # Strong Stage 2
        elif w == 65:
            closes.append(130.0)  # Drops below rising EMA30W -> Stage 3
        elif w == 66 and i % 5 == 2:
            closes.append(120.0)  # Intraweek dip below s3_support_floor
        elif w < 72:
            closes.append(128.0)
        else:
            closes.append(max(50.0, 128.0 - (w - 71) * 3.0))  # Stage 4

    # Remove Friday of week 50 (index 249) to simulate a market holiday
    holiday_fri = dates[249]
    assert holiday_fri.weekday() == 4
    del dates[249]
    del closes[249]

    bars = _make_bars(dates, closes, spread=0.005)
    full = compute_weekly_stage_series(bars, "SET")

    # Index 248 = Thu of week 50 -> aligns to previous Friday (week 49)
    assert full[248].weekly_bar_date == (holiday_fri - timedelta(days=7)).date().isoformat()
    # Index 249 = Mon of week 51 -> aligns to holiday Friday (week 50 closed)
    assert full[249].weekly_bar_date == holiday_fri.date().isoformat()
    # Ensure Stage 3 floor & intraweek breach are triggered and exercised
    assert any(p.weekly_stage == 3 and p.s3_support_floor is not None for p in full)
    assert any(p.intraweek_floor_breach for p in full)

    # Cutoffs across week 35, holiday Thu/Mon, normal Fri, Stage 3 breach day, Stage 4
    for cutoff in (175, 248, 249, 250, 254, 330, 332, 335, 400):
        part = compute_weekly_stage_series(bars[:cutoff], "SET")
        assert part == full[:cutoff], f"Weekly Stage repainted at cutoff={cutoff}"


def test_weekly_stage_truncation_crypto_sunday_close():
    # 40 full Mon-Sun weeks starting Monday 2025-01-06 -> 280 daily bars
    dates = pd.date_range("2025-01-06", periods=40 * 7, freq="D")
    closes = [50_000.0 + i * 50.0 for i in range(len(dates))]
    bars = _make_bars(dates, closes, spread=0.01)
    full = compute_weekly_stage_series(bars, "CRYPTO")

    sat_idx = 35 * 7 + 5  # Saturday of week 36
    sun_idx = 35 * 7 + 6  # Sunday of week 36
    assert dates[sat_idx].weekday() == 5
    assert dates[sun_idx].weekday() == 6
    assert full[sat_idx].weekly_bar_date == dates[sat_idx - 6].date().isoformat()
    assert full[sun_idx].weekly_bar_date == dates[sun_idx].date().isoformat()

    for cutoff in (sat_idx + 1, sun_idx + 1, sun_idx + 2, len(bars)):
        assert compute_weekly_stage_series(bars[:cutoff], "CRYPTO") == full[:cutoff]


def test_weekly_stage_short_history_returns_none_not_zero():
    dates = pd.date_range("2025-01-06", periods=34 * 5, freq="B")
    bars = _make_bars(dates, [100.0 + i * 0.2 for i in range(len(dates))])
    res = compute_weekly_stage_series(bars, "SET")

    for idx in (164, 168):  # Week 33 Fri and Week 34 Thu
        assert res[idx].weekly_stage is None
        assert res[idx].weekly_substage is None
        assert res[idx].stage_size_mult_long is None
        assert res[idx].stage_size_mult_short_study is None

    assert res[169].weekly_stage is not None  # Week 34 Fri


def test_weekly_stage_volume_normalization_equity_vs_crypto():
    # SET: 12 weeks of 5 days @ vol 100, drop Fri of week 12, add Mon of week 13
    eq_dates = list(pd.date_range("2025-01-06", periods=12 * 5 + 1, freq="B"))
    del eq_dates[59]
    eq_bars = _make_bars(eq_dates, [100.0] * len(eq_dates), volume=100.0)
    eq_res = compute_weekly_stage_series(eq_bars, "SET")
    assert eq_res[-1].vol_ratio_w == 1.0  # 400 * (5/4) == 500 == SMA(10)

    # CRYPTO: 12 weeks of 7 days @ vol 100, drop Sun of week 12, add Mon of week 13
    cr_dates = list(pd.date_range("2025-01-06", periods=12 * 7 + 1, freq="D"))
    del cr_dates[83]
    cr_bars = _make_bars(cr_dates, [100.0] * len(cr_dates), volume=100.0)
    cr_res = compute_weekly_stage_series(cr_bars, "CRYPTO")
    assert cr_res[-1].vol_ratio_w == 0.8696  # 600 / ((9*700 + 600)/10), unnormalized


def test_classify_all_ten_substages_and_locked_multipliers():
    assert classify_weekly_substage(1.0, 3.0, None, 103.0, None) == "2A"
    assert classify_weekly_substage(1.0, 15.0, None, 115.0, None) == "2"
    assert classify_weekly_substage(1.0, 30.0, None, 130.0, None) == "2B"
    assert classify_weekly_substage(-1.0, -2.0, 2, 98.0, None) == "4"
    assert classify_weekly_substage(0.0, -1.5, 2, 98.5, None) == "3B"
    assert classify_weekly_substage(0.0, 0.5, 2, 95.0, 96.0) == "3B"  # Floor breakdown
    assert classify_weekly_substage(0.0, 3.0, 2, 103.0, 96.0) == "3A"
    assert classify_weekly_substage(0.0, 0.5, 2, 100.5, 96.0) == "3"
    assert classify_weekly_substage(0.0, 2.0, 4, 102.0, None) == "1B"
    assert classify_weekly_substage(0.0, -3.0, 4, 97.0, None) == "1A"
    assert classify_weekly_substage(0.0, 0.0, None, 100.0, None) == "1"

    assert STAGE_MULT_LONG["1A"] == 0.0
    assert STAGE_MULT_LONG["1"] == 0.0
    assert STAGE_MULT_LONG["2A"] == 1.0
    assert STAGE_MULT_LONG["3B"] == 0.0
    assert STAGE_MULT_SHORT_STUDY["3A"] == 0.0
    assert STAGE_MULT_SHORT_STUDY["3"] == 0.0
    assert STAGE_MULT_SHORT_STUDY["3B"] == 0.5
    assert STAGE_MULT_SHORT_STUDY["4"] == 1.0


# ---------------------------------------------------------------------------
# 3. Market Rules: CRYPTO Precision, US Fractional, Blackout & Merge
# ---------------------------------------------------------------------------


def test_crypto_tiny_price_and_us_fractional_sizing():
    assert floor_to_valid_tick(0.000123459, "CRYPTO") == 0.00012345
    assert compute_raw_atr_stop(0.0005, 0.0005, 0.0001, 2.0, "CRYPTO") == 0.0003
    assert floor_to_valid_tick(0.0, "CRYPTO") == CRYPTO_TICK_SIZE

    us_res = calculate_position_size(
        equity=10_000.0,
        entry_price=333.33,
        raw_stop_loss=300.0,
        risk_pct=1.5,
        max_pos_pct=20.0,
        market="US",
    )
    assert us_res.board_lot == US_QTY_STEP
    assert us_res.recommended_shares == pytest.approx(4.50045, abs=1e-9)

    cr_res = calculate_position_size(
        equity=10_000.0,
        entry_price=65_000.0,
        raw_stop_loss=60_000.0,
        risk_pct=1.5,
        max_pos_pct=20.0,
        market="CRYPTO",
    )
    assert cr_res.board_lot == CRYPTO_QTY_STEP
    assert cr_res.recommended_shares == pytest.approx(0.03, abs=1e-10)


def test_entry_blackout_t_plus_1_and_manual_precedence():
    # ex_date = Monday 2026-12-21 -> T-3 business days = Wednesday 2026-12-16
    xd = [CorporateActionEvent(type="XD", ex_date="2026-12-21", detail="฿1.00")]
    assert evaluate_entry_blackout("2026-12-14", xd, "SET") is None  # T+1 = Tue 12-15
    assert evaluate_entry_blackout("2026-12-15", xd, "SET") == "BLACKOUT_XD"  # T+1 = Wed 12-16
    assert evaluate_entry_blackout("2026-12-18", xd, "SET") == "BLACKOUT_XD"  # T+1 = Mon 12-21
    assert evaluate_entry_blackout("2026-12-21", xd, "SET") is None  # T+1 = Tue 12-22
    assert evaluate_entry_blackout("2026-12-18", xd, "CRYPTO") is None

    split = [CorporateActionEvent(type="SPLIT", ex_date="2026-12-21", detail="2:1")]
    assert evaluate_entry_blackout("2026-12-21", split, "US") == "BLACKOUT_SPLIT"  # T+1 = Tue
    assert evaluate_entry_blackout("2026-12-22", split, "US") is None
    assert evaluate_entry_blackout("2026-12-18", xd + split, "US") == "BLACKOUT_SPLIT"

    db_acts = [
        CorporateActionEvent("XD", "2026-12-21", "MANUAL ฿2.00", 2.0, source="MANUAL"),
    ]
    yf_acts = [
        CorporateActionEvent("XD", "2026-12-21", "YF ฿1.00", 1.0, source="YFINANCE"),
        CorporateActionEvent("XD", "2026-06-01", "YF ฿0.50", 0.5, source="YFINANCE"),
    ]
    merged = merge_corporate_actions(db_acts, yf_acts)
    assert len(merged) == 2
    by_date = {a.ex_date: a for a in merged}
    assert by_date["2026-12-21"].source == "MANUAL"
    assert by_date["2026-12-21"].raw_drop_amount == 2.0
    assert by_date["2026-06-01"].source == "YFINANCE"


# ---------------------------------------------------------------------------
# 4. Pipeline Helpers, Closed-Bar Guard & Signals Log Rows
# ---------------------------------------------------------------------------


def test_closed_bar_guard_and_index_calendar_mapping():
    sat_utc = datetime(2026, 12, 19, 15, 0, tzinfo=timezone.utc)
    sun_utc = datetime(2026, 12, 20, 0, 30, tzinfo=timezone.utc)
    assert should_drop_unclosed_bar("2026-12-19", "CRYPTO", sat_utc) is True
    assert should_drop_unclosed_bar("2026-12-18", "CRYPTO", sat_utc) is False
    assert should_drop_unclosed_bar("2026-12-20", "CRYPTO", sun_utc) is True
    assert should_drop_unclosed_bar("2026-12-19", "CRYPTO", sun_utc) is False

    wed_early = datetime(2026, 12, 16, 9, 0, tzinfo=timezone.utc)
    wed_set_closed = datetime(2026, 12, 16, 10, 0, tzinfo=timezone.utc)
    wed_us_closed = datetime(2026, 12, 16, 21, 45, tzinfo=timezone.utc)
    assert should_drop_unclosed_bar("2026-12-16", "SET", wed_early) is True
    assert should_drop_unclosed_bar("2026-12-16", "SET", wed_set_closed) is False
    assert should_drop_unclosed_bar("2026-12-16", "US", wed_set_closed) is True
    assert should_drop_unclosed_bar("2026-12-16", "US", wed_us_closed) is False

    assert resolve_symbol_calendar("^SET.BK", "INDEX", "THB") == ("SET", "THB", True)
    assert resolve_symbol_calendar("^GSPC", "INDEX", "USD") == ("US", "USD", True)


def test_build_signal_log_rows_short_study_and_index_guard():
    sigs = (
        SignalLogRecord("2026-12-10", "BUY_SIGNAL", "green", 100.0, 95.0, 60.0, 2.5, False, ""),
        SignalLogRecord("2026-12-11", "EXIT_SIGNAL", "red", 94.0, None, 35.0, 2.5, False, ""),
    )
    snap = RoleMachineSnapshot(
        role="FIRST_RED_EXIT",
        regime_state="BEARISH",
        active_signal="EXIT_SIGNAL",
        primary_signal="First Red",
        secondary_signals=(),
        bull_div_memory=BullDivMemoryState(),
        re_entry_active=False,
        re_entry_armed=False,
        bear_caution_active=False,
        scale_in_blocked=False,
        effective_atr_multiplier=2.0,
        summary_th="",
        signals_log=sigs,
    )
    regime = [
        RegimePoint("2026-12-10", 70.0, 0.15, False, "CHOP"),
        RegimePoint("2026-12-11", 30.0, 0.50, False, "TREND"),
    ]
    stage = [
        WeeklyStagePoint("2026-12-10", "2026-12-04", 2, "2", stage_size_mult_long=1.0, stage_size_mult_short_study=0.0),
        WeeklyStagePoint("2026-12-11", "2026-12-11", 4, "4", stage_size_mult_long=0.0, stage_size_mult_short_study=1.0),
    ]

    rows = {
        r.signal_type: r
        for r in build_signal_log_rows("PTT.BK", "SET", True, snap, regime, stage, ())
    }
    assert rows["BUY_SIGNAL"].is_executable is False
    assert rows["BUY_SIGNAL"].block_reason == "CHOP_GATED"
    assert rows["EXIT_SIGNAL"].is_executable is True
    assert rows["EXIT_SIGNAL"].direction == "LONG"
    assert rows["FIRST_RED_SHORT_STUDY"].direction == "SHORT"
    assert rows["FIRST_RED_SHORT_STUDY"].is_executable is False
    assert rows["FIRST_RED_SHORT_STUDY"].stage_size_mult == 1.0
    assert rows["FIRST_RED_SHORT_STUDY"].block_reason == "STUDY_ONLY"

    idx_rows = build_signal_log_rows("^SET.BK", "SET", False, snap, regime, stage, ())
    assert all(r.is_executable is False for r in idx_rows)


# ---------------------------------------------------------------------------
# 5. Offline A/B Backtest Smoke Test
# ---------------------------------------------------------------------------


def test_backtest_phase1_smoke_deterministic():
    settings = PipelineSettings()
    for sym, mkt, curr in (("PTT", "SET", "THB"), ("BTC-USD", "CRYPTO", "USD")):
        bars, acts = _generate_sample_bars(
            WatchlistSymbol(sym, mkt, curr, sym), preheat_bars=400, end_date_iso="2026-12-15"
        )
        inp = [SymbolBacktestInput(sym, mkt, bars, acts)]
        for var in ("A", "B", "C", "D"):
            m1 = run_market_backtest(mkt, inp, var, settings, warmup_bars=250)
            m2 = run_market_backtest(mkt, inp, var, settings, warmup_bars=250)
            assert m1 == m2
            assert 0.0 <= m1.win_rate_pct <= 100.0
            assert 0.0 <= m1.max_drawdown_pct <= 100.0
