"""Unit tests for Phase 5.3 Multi-Cycle Long-Term Validation Engine."""

from __future__ import annotations

import csv
from dataclasses import asdict, dataclass
from datetime import date, timedelta
import json
import math
from pathlib import Path
import pytest

from engine.backtest_phase1 import ClosedTradeRecord, SymbolBacktestInput
from engine.indicators import OHLCVBar
from engine.run_pipeline import PipelineSettings
from engine.validate_longterm import (
    DEFAULT_ETF20Y_UNIVERSE,
    SimulationOutput,
    classify_atr_plateau,
    compute_dsr,
    compute_equity_metrics,
    compute_min_btl,
    evaluate_crisis_regimes,
    expected_max_z,
    export_summary_csv,
    format_validation_markdown,
    norm_cdf,
    norm_ppf,
    run_block_bootstrap_mc,
    run_longterm_validation,
    run_walk_forward,
    simulate_10m_sma,
    simulate_buy_and_hold,
)


def _make_trade(r_mult: float, holding_bars: int = 10, stage_mult: float = 1.0) -> ClosedTradeRecord:
    pnl = r_mult * 1000.0
    return ClosedTradeRecord(
        market="US",
        variant="B",
        symbol="SPY",
        entry_date="2020-01-02",
        exit_date="2020-01-16",
        holding_bars=holding_bars,
        entry_fill=100.0,
        exit_fill=100.0 + r_mult * 5.0,
        qty=200.0,
        stage_size_mult=stage_mult,
        scaled_by_heat=False,
        initial_stop=95.0,
        final_stop=95.0,
        initial_risk_amount=1000.0,
        entry_comm=1.0,
        exit_comm=1.0,
        realized_pnl=pnl,
        r_multiple=r_mult,
        exit_reason="EXIT_SIGNAL" if r_mult > 0 else "ATR_TRAILING_STOP",
    )


def _make_trend_bars(symbol: str, n_bars: int = 750, start_year: int = 2006) -> list[OHLCVBar]:
    cur = date(start_year, 1, 3)
    dates: list[str] = []
    while len(dates) < n_bars:
        if cur.weekday() < 5:
            dates.append(cur.isoformat())
        cur += timedelta(days=1)

    bars: list[OHLCVBar] = []
    px = 100.0
    for i, d_str in enumerate(dates):
        # First 350 bars steady uptrend, 350..500 sharp bear, 500..end strong rebound
        if 350 <= i < 500:
            ret = -0.0045
        else:
            ret = 0.0018
        close = max(5.0, px * (1.0 + ret))
        open_px = px
        hi = max(open_px, close) * 1.003
        lo = min(open_px, close) * 0.997
        bars.append(
            OHLCVBar(
                time=d_str,
                open=round(open_px, 4),
                high=round(hi, 4),
                low=round(lo, 4),
                close=round(close, 4),
                adj_open=round(open_px, 4),
                adj_high=round(hi, 4),
                adj_low=round(lo, 4),
                adj_close=round(close, 4),
                volume=1_000_000.0,
            )
        )
        px = close
    return bars


def test_normal_cdf_and_ppf_precision():
    assert norm_cdf(0.0) == pytest.approx(0.5, abs=1e-9)
    assert norm_cdf(1.9599639845) == pytest.approx(0.975, abs=1e-6)
    assert norm_ppf(0.5) == pytest.approx(0.0, abs=1e-9)
    assert norm_ppf(0.975) == pytest.approx(1.9599639845, abs=1e-6)
    assert norm_ppf(0.025) == pytest.approx(-1.9599639845, abs=1e-6)
    for p in (0.001, 0.05, 0.25, 0.75, 0.95, 0.999):
        assert norm_cdf(norm_ppf(p)) == pytest.approx(p, abs=1e-7)


def test_min_btl_and_dsr_match_bailey_lopez_de_prado_benchmarks():
    # Known benchmarks: E[max Z] for N=4 (~1.052), N=16 (~1.800), N=100 (~2.531)
    assert expected_max_z(1) == 0.0
    assert expected_max_z(4) == pytest.approx(1.052, abs=0.02)
    assert expected_max_z(16) == pytest.approx(1.800, abs=0.02)
    assert expected_max_z(100) == pytest.approx(2.531, abs=0.02)

    # MinBTL at N=16, target Ann SR=0.50 -> ~13.0 years
    assert compute_min_btl(16, 0.50) == pytest.approx(12.96, abs=0.35)
    assert compute_min_btl(4, 1.00) == pytest.approx(1.11, abs=0.05)

    # Strong daily Sharpe over 15 years with N_eff=4 should produce STRONG_EDGE
    res_strong = compute_dsr(
        sleeve="ALL_12_ETF",
        variant="B",
        daily_sharpe=0.08,  # Ann SR ~ 1.27
        n_obs=3780,
        years=15.0,
        skewness=0.4,
        pearson_kurtosis=4.5,
        sr_variance=0.0002,
        n_eff=4,
    )
    assert res_strong.dsr >= 0.95
    assert res_strong.verdict == "STRONG_EDGE"
    assert res_strong.min_btl_warning is False

    # Weak Sharpe with heavy multiple testing (N_eff=100) on 5 years -> LIKELY_OVERFIT + MinBTL warning
    res_overfit = compute_dsr(
        sleeve="SET",
        variant="D",
        daily_sharpe=0.02,
        n_obs=1260,
        years=5.0,
        skewness=-0.5,
        pearson_kurtosis=6.0,
        sr_variance=0.0005,
        n_eff=100,
    )
    assert res_overfit.dsr < 0.50
    assert res_overfit.verdict == "LIKELY_OVERFIT"
    assert res_overfit.min_btl_warning is True


def test_equity_metrics_underwater_ulcer_sortino_and_kurtosis():
    # Construct a 1-year curve: peak at day 50 (110), drop to 88 (-20% DD) at day 100,
    # stay underwater until day 220 (170 calendar+trading days), recover to 121 (+21% total) at day 251
    cur = date(2024, 1, 2)
    dates: list[str] = []
    while len(dates) < 252:
        if cur.weekday() < 5:
            dates.append(cur.isoformat())
        cur += timedelta(days=1)

    eq: list[float] = []
    for i in range(252):
        if i <= 50:
            eq.append(100.0 + 10.0 * (i / 50.0))
        elif i <= 100:
            eq.append(110.0 - 22.0 * ((i - 50) / 50.0))
        elif i < 220:
            eq.append(88.0 + 21.5 * ((i - 100) / 120.0))
        else:
            eq.append(110.0 + 11.0 * ((i - 220) / 31.0))

    m, daily_rets = compute_equity_metrics(
        label="Test Curve",
        dates=dates,
        equity_curve=eq,
        trades=[_make_trade(2.0), _make_trade(-0.8)],
        time_in_market_pct=60.0,
        cash_yield_pct=3.0,
    )
    assert len(daily_rets) == 251
    assert m.max_drawdown_pct == pytest.approx(20.0, abs=0.2)
    assert m.max_underwater_months >= 7.0
    assert m.ulcer_index > 0.0
    assert m.cagr_pct > 18.0
    assert m.calmar_ratio > 0.9
    assert m.pearson_kurtosis > 0.0
    assert m.cash_yield_pct == pytest.approx(3.0)


def test_block_bootstrap_mc_preserves_clustering_and_measures_underwater():
    # Clustered losses (5 losers in a row) + big trend winners (+3.5R)
    clustered_trades = (
        [_make_trade(-0.8, holding_bars=12) for _ in range(5)]
        + [_make_trade(3.5, holding_bars=30), _make_trade(2.8, holding_bars=25)]
    ) * 4  # 28 trades over 5 years

    res = run_block_bootstrap_mc(
        clustered_trades,
        sleeve="TEST",
        variant="B",
        span_years=5.0,
        risk_per_trade_pct=1.0,
        n_paths=2000,
        block_size=5,
        horizon_years=10.0,
        seed=123,
    )
    assert res.source_trades == 28
    assert res.horizon_trades == 56
    assert res.block_size == 5
    assert res.med_cagr_pct > 0.0
    assert res.p95_max_dd_pct >= res.med_max_dd_pct > 0.0
    assert res.p99_max_dd_pct >= res.p95_max_dd_pct
    assert res.p95_losing_streak >= 5
    assert res.p95_underwater_months >= res.med_underwater_months > 0.0

    # Empty trades edge case returns safe zeros
    res_empty = run_block_bootstrap_mc([], sleeve="EMPTY", variant="A", span_years=5.0)
    assert res_empty.horizon_trades == 0
    assert res_empty.med_cagr_pct == 0.0


def test_classify_atr_plateau_distinguishes_robust_vs_spike():
    assert classify_atr_plateau([0.85, 0.92, 0.90, 0.84]) == [
        "PLATEAU_ROBUST",
        "PLATEAU_ROBUST",
        "PLATEAU_ROBUST",
        "PLATEAU_ROBUST",
    ]
    spike = classify_atr_plateau([-0.20, 1.50, -0.10, -0.30])
    assert spike[1] == "SHARP_SPIKE"
    assert spike[0] == "NO_EDGE"


def test_benchmarks_buy_and_hold_10m_sma_cash_yield_and_crisis_slice():
    bars = _make_trend_bars("SPY", n_bars=850, start_year=2006)
    inp = SymbolBacktestInput("SPY", "US", bars, [], qty_step=0.0001)
    settings = PipelineSettings(us_capital_usd=100_000.0, us_commission_pct=0.05, slippage_bps_us=5)

    bh = simulate_buy_and_hold("US", [inp], settings, warmup_bars=250)
    sma_0 = simulate_10m_sma("US", [inp], settings, warmup_bars=250, cash_yield_pct=0.0)
    sma_4 = simulate_10m_sma("US", [inp], settings, warmup_bars=250, cash_yield_pct=4.0)

    assert len(bh.equity_curve) > 500
    assert bh.metrics.time_in_market_pct == pytest.approx(100.0)
    # 10M SMA should exit during the 150-bar bear phase -> lower MaxDD than Buy & Hold
    assert sma_0.metrics.max_drawdown_pct < bh.metrics.max_drawdown_pct
    assert sma_0.metrics.time_in_market_pct < 100.0
    # 4% idle cash yield should improve 10M SMA CAGR when it holds cash
    assert sma_4.metrics.cagr_pct >= sma_0.metrics.cagr_pct

    # Crisis slicing over synthetic 2008 window
    crises = evaluate_crisis_regimes(
        "TEST_US",
        {"Buy & Hold": bh, "10M SMA": sma_0},
        crisis_windows=(("Synthetic Bear", "2007-06-01", "2008-06-30"),),
    )
    assert len(crises) == 2
    assert all(c.overlap_days >= 30 for c in crises)


def test_default_etf20y_universe_has_12_expected_etfs():
    assert len(DEFAULT_ETF20Y_UNIVERSE) == 12
    for req in ("SPY", "QQQ", "IWM", "THD", "GLD", "TLT", "XLK", "XLF", "XLE", "XLV", "XLI", "XLP"):
        assert req in DEFAULT_ETF20Y_UNIVERSE


def test_end_to_end_markdown_and_csv_report_generation(tmp_path: Path):
    # Verify formatter & CSV exporter using a lightweight synthetic report payload
    bars = _make_trend_bars("SPY", n_bars=900, start_year=2006)
    inp = SymbolBacktestInput("SPY", "US", bars, [], qty_step=0.0001)
    settings = PipelineSettings(us_capital_usd=100_000.0, risk_per_trade_pct=1.0)
    bh = simulate_buy_and_hold("US", [inp], settings, warmup_bars=250)
    assert bh.metrics.n_days > 600

    # Ensure export_summary_csv and format_validation_markdown handle valid report structure cleanly
    sample_report = {
        "config": {
            "warmup_bars": 250,
            "n_bootstrap": 500,
            "block_size": 5,
            "horizon_years": 10.0,
            "holdout_pct": 0.25,
            "atr_grid": [1.5, 2.0, 2.5, 3.0],
            "fill_mode": "t1_open",
            "cash_yield_pct": 3.0,
            "risk_per_trade_pct": 1.0,
            "max_portfolio_risk_pct": 6.0,
            "total_trials_logged": 8,
        },
        "benchmarks": [{"sleeve": "US_ETF", "kind": "BENCHMARK", **asdict(bh.metrics)}],
        "monte_carlo": [],
        "dsr": [],
        "wfa": [],
        "atr_sensitivity": [],
        "crisis_regimes": [],
        "trial_ledger": [],
    }
    md = format_validation_markdown(sample_report)
    assert "# Phase 5.3 Multi-Cycle Long-Term Validation Report" in md
    assert "Buy & Hold (EW)" in md

    csv_out = tmp_path / "summary.csv"
    export_summary_csv(csv_out, sample_report)
    with csv_out.open("r", encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))
    assert len(rows) == 1
    assert rows[0]["sleeve"] == "US_ETF"


def test_wfa_rolling_and_anchored_respect_untouched_holdout():
    # Build deterministic precomputed timeline (no external indicator dependency needed)
    bars = _make_trend_bars("SPY", n_bars=900, start_year=2006)

    @dataclass(frozen=True)
    class _Bar:
        time: str
        open: float
        high: float
        low: float
        close: float
        adj_open: float
        adj_high: float
        adj_low: float
        adj_close: float
        atr: float

    @dataclass(frozen=True)
    class _Reg:
        time: str
        regime_label: str

    @dataclass(frozen=True)
    class _Stg:
        time: str
        stage_size_mult_long: float

    computed = [
        _Bar(b.time, b.open, b.high, b.low, b.close, b.adj_open, b.adj_high, b.adj_low, b.adj_close, b.adj_close * 0.02)
        for b in bars
    ]
    sigs: dict[str, set[str]] = {}
    for i in range(260, len(computed) - 20, 40):
        sigs[computed[i].time] = {"FIRST_GREEN_BUY"}
        sigs[computed[i + 20].time] = {"EXIT_SIGNAL"}

    tl = {
        "SPY": {
            "computed": computed,
            "bar_by_date": {b.time: (i, b) for i, b in enumerate(computed)},
            "regime_by_date": {b.time: _Reg(b.time, "TREND" if (i % 60) < 40 else "CHOP") for i, b in enumerate(computed)},
            "stage_by_date": {b.time: _Stg(b.time, 1.0 if i < 350 or i >= 500 else 0.0) for i, b in enumerate(computed)},
            "signals_by_date": sigs,
            "actions": (),
            "qty_step": 0.0001,
        }
    }
    settings = PipelineSettings(us_capital_usd=100_000.0, risk_per_trade_pct=1.0, us_commission_pct=0.05)

    roll = run_walk_forward(
        sleeve="TEST_US",
        market="US",
        timelines=tl,
        settings=settings,
        scheme="ROLLING",
        warmup_bars=250,
        holdout_pct=0.25,
    )
    anch = run_walk_forward(
        sleeve="TEST_US",
        market="US",
        timelines=tl,
        settings=settings,
        scheme="ANCHORED",
        warmup_bars=250,
        holdout_pct=0.25,
    )
    assert len(roll.folds) >= 2
    assert len(anch.folds) >= 2
    # Anchored WFA keeps IS start pinned to the first fold's IS start
    assert all(f.is_start == anch.folds[0].is_start for f in anch.folds)
    # Rolling WFA advances IS start forward
    assert roll.folds[-1].is_start > roll.folds[0].is_start
    # Strict untouched holdout: every OOS fold ends strictly before holdout_start
    assert roll.holdout_start != ""
    assert all(f.oos_end < roll.holdout_start for f in roll.folds)
    assert all(f.oos_end < anch.holdout_start for f in anch.folds)
    assert roll.consensus_variant in ("A", "B", "C", "D")
