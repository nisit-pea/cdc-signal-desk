"""Phase 5.3 Multi-Cycle Long-Term Validation Engine (On-Demand / Quarterly).

Strictly decoupled from `weekly_backtest.yml` and production DB write tables.
Provides 4 quantitative validation modules to guard against 10-year overfitting:
  1. Block Bootstrap Monte Carlo (10,000 paths, contiguous blocks + Max Underwater Months)
  2. Deflated Sharpe Ratio (DSR), Trial Ledger & MinBTL (Bailey & Lopez de Prado, 2014)
  3. Rolling & Anchored Walk-Forward Analysis (WFA) + 25% Untouched Holdout + 1D ATR Plateau
  4. Benchmark Comparison (Buy-and-Hold & 10-Month SMA) + Cash Yield + Crisis Regimes

Default Research Universe (`--universe etf20y`, cached in `data/research_universe/`):
  - Core / Macro: SPY, QQQ, IWM, THD (SET proxy), GLD (Gold proxy), TLT
  - US Sectors:   XLK, XLF, XLE, XLV, XLI, XLP
"""

from __future__ import annotations

import argparse
import csv
from dataclasses import asdict, dataclass, replace
from datetime import date, timedelta
import json
import math
from pathlib import Path
import sys
from typing import Any, Literal, Optional, Sequence

import numpy as np

from .backtest_phase1 import (
    VARIANT_SPECS,
    ClosedTradeRecord,
    FillMode,
    SymbolBacktestInput,
    VariantCode,
    _load_bars_csv,
    _prepare_symbol_timeline,
    _save_bars_csv,
    _size_continuous_with_heat,
    load_backtest_inputs,
)
from .indicators import MIN_PREHEAT_BARS, OHLCVBar
from .market_rules import CRYPTO_TICK_SIZE, MarketCode, evaluate_entry_blackout
from .paper_trader import (
    compute_open_portfolio_heat,
    compute_position_qty_with_heat,
    compute_remaining_portfolio_heat,
    get_qty_step,
)
from .run_pipeline import PipelineSettings, fetch_ohlcv_yfinance
from .state_machine import RoleMachineConfig

EULER_GAMMA = 0.5772156649015329
TRADING_DAYS_PER_YEAR = 252.0
DAYS_PER_MONTH = 30.4375
MAX_RESEARCH_BARS = 10_000
_LONG_ENTRY_TYPES = frozenset({"BUY_SIGNAL", "FIRST_GREEN_BUY", "RE_ENTRY"})

CORE_MACRO_ETFS: tuple[str, ...] = ("SPY", "QQQ", "IWM", "THD", "GLD", "TLT")
US_SECTOR_ETFS: tuple[str, ...] = ("XLK", "XLF", "XLE", "XLV", "XLI", "XLP")
DEFAULT_ETF20Y_UNIVERSE: tuple[str, ...] = CORE_MACRO_ETFS + US_SECTOR_ETFS

CRISIS_WINDOWS: tuple[tuple[str, str, str], ...] = (
    ("2008 GFC", "2007-10-01", "2009-03-31"),
    ("2011-2015 Gold Bear", "2011-08-01", "2015-12-31"),
    ("2020 COVID Shock", "2020-02-01", "2020-04-30"),
    ("2022 Rate-Hike Bear", "2022-01-01", "2022-12-31"),
)

DEFAULT_ATR_GRID: tuple[float, ...] = (1.5, 2.0, 2.5, 3.0)


# ==============================================================================
# Statistical Primitives (Zero-SciPy: Standard Normal CDF & Inverse CDF)
# ==============================================================================


def norm_cdf(x: float) -> float:
    """Standard normal cumulative distribution function Phi(x)."""
    if not math.isfinite(x):
        return 1.0 if x > 0 else 0.0
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def norm_ppf(p: float) -> float:
    """High-precision inverse standard normal CDF Phi^{-1}(p) (Acklam's approximation)."""
    if p <= 0.0:
        return -math.inf
    if p >= 1.0:
        return math.inf
    if p == 0.5:
        return 0.0

    # Coefficients from Peter J. Acklam's rational approximation (< 1.15e-9 max error)
    a = (
        -3.969683028665376e01,
        2.209460984245205e02,
        -2.759285104469687e02,
        1.383577518672690e02,
        -3.066479806614716e01,
        2.506628277459239e00,
    )
    b = (
        -5.447609879822406e01,
        1.615858368580409e02,
        -1.556989798598866e02,
        6.680131188771972e01,
        -1.328068155288572e01,
    )
    c = (
        -7.784894002430293e-03,
        -3.223964580411365e-01,
        -2.400758277161838e00,
        -2.549732539343734e00,
        4.374664141464968e00,
        2.938163982698783e00,
    )
    d = (
        7.784695709041462e-03,
        3.224671290700398e-01,
        2.445134137142996e00,
        3.754408661907416e00,
    )

    p_low = 0.02425
    p_high = 1.0 - p_low

    if p < p_low:
        q = math.sqrt(-2.0 * math.log(p))
        num = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
        den = ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0)
        return num / den
    if p <= p_high:
        q = p - 0.5
        r = q * q
        num = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q
        den = (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0)
        return num / den

    q = math.sqrt(-2.0 * math.log(1.0 - p))
    num = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
    den = ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0)
    return -num / den


# ==============================================================================
# Dataclasses for All 4 Validation Modules
# ==============================================================================


@dataclass(frozen=True, slots=True)
class PerformanceMetrics:
    label: str
    start_date: str
    end_date: str
    years: float
    n_days: int
    trades: int
    win_rate_pct: float
    profit_factor: Optional[float]
    expectancy_r: float
    net_return_pct: float
    cagr_pct: float
    max_drawdown_pct: float
    max_underwater_months: float
    calmar_ratio: float
    daily_sharpe: float
    ann_sharpe: float
    sortino_ratio: float
    ulcer_index: float
    skewness: float
    pearson_kurtosis: float
    time_in_market_pct: float
    cash_yield_pct: float


@dataclass(frozen=True, slots=True)
class SimulationOutput:
    metrics: PerformanceMetrics
    dates: list[str]
    equity_curve: list[float]
    daily_returns: list[float]
    trades: list[ClosedTradeRecord]


@dataclass(frozen=True, slots=True)
class BlockBootstrapResult:
    sleeve: str
    variant: str
    n_paths: int
    block_size: int
    horizon_years: float
    horizon_trades: int
    source_trades: int
    med_cagr_pct: float
    p5_cagr_pct: float
    p95_cagr_pct: float
    med_max_dd_pct: float
    p95_max_dd_pct: float
    p99_max_dd_pct: float
    prob_dd_ge_30_pct: float
    prob_dd_ge_50_pct: float
    p95_losing_streak: int
    med_underwater_months: float
    p95_underwater_months: float


@dataclass(frozen=True, slots=True)
class TrialRecord:
    trial_id: int
    sleeve: str
    variant: str
    atr_stop_multiplier: float
    fill_mode: FillMode
    n_obs: int
    years: float
    daily_sharpe: float
    ann_sharpe: float
    skewness: float
    pearson_kurtosis: float
    cagr_pct: float
    max_drawdown_pct: float
    calmar_ratio: float
    trades: int


@dataclass(frozen=True, slots=True)
class DSRResult:
    sleeve: str
    variant: str
    daily_sharpe: float
    ann_sharpe: float
    n_obs: int
    years: float
    n_eff: int
    sr_variance: float
    sr_benchmark_daily: float
    skewness: float
    pearson_kurtosis: float
    dsr: float
    verdict: Literal["STRONG_EDGE", "MARGINAL", "NOISE_RISK", "LIKELY_OVERFIT"]
    min_btl_sr100_years: float
    min_btl_sr075_years: float
    min_btl_sr050_years: float
    min_btl_warning: bool


@dataclass(frozen=True, slots=True)
class WFAFoldResult:
    scheme: Literal["ROLLING", "ANCHORED"]
    fold_index: int
    is_start: str
    is_end: str
    oos_start: str
    oos_end: str
    selected_variant: VariantCode
    is_calmar: float
    is_cagr_pct: float
    oos_cagr_pct: float
    oos_max_dd_pct: float
    oos_trades: int


@dataclass(frozen=True, slots=True)
class WFAReport:
    sleeve: str
    scheme: Literal["ROLLING", "ANCHORED"]
    folds: list[WFAFoldResult]
    consensus_variant: VariantCode
    mode_counts: dict[str, int]
    stitched_oos_cagr_pct: float
    stitched_oos_max_dd_pct: float
    stitched_oos_calmar: float
    stitched_oos_sharpe: float
    holdout_start: str
    holdout_end: str
    holdout_cagr_pct: float
    holdout_max_dd_pct: float
    holdout_calmar: float
    holdout_trades: int


@dataclass(frozen=True, slots=True)
class ATRSensitivityRow:
    sleeve: str
    variant: VariantCode
    fill_mode: FillMode
    atr_stop_multiplier: float
    atr_caution_multiplier: float
    trades: int
    win_rate_pct: float
    expectancy_r: float
    cagr_pct: float
    max_drawdown_pct: float
    calmar_ratio: float
    ann_sharpe: float
    plateau_status: Literal["PLATEAU_ROBUST", "SHARP_SPIKE", "NO_EDGE"]


@dataclass(frozen=True, slots=True)
class CrisisPeriodRow:
    sleeve: str
    crisis_name: str
    start_date: str
    end_date: str
    overlap_days: int
    strategy_label: str
    net_return_pct: float
    max_drawdown_pct: float


# ==============================================================================
# Core Metrics & Daily Equity Curve Evaluation
# ==============================================================================


def _parse_iso(d: str) -> date:
    return date.fromisoformat(d[:10])


def compute_equity_metrics(
    *,
    label: str,
    dates: Sequence[str],
    equity_curve: Sequence[float],
    trades: Sequence[ClosedTradeRecord],
    time_in_market_pct: float,
    cash_yield_pct: float = 0.0,
    risk_free_pct: Optional[float] = None,
) -> tuple[PerformanceMetrics, list[float]]:
    """Compute CAGR, MaxDD, Underwater Months, Calmar, excess-return Sharpe/Sortino, Ulcer, Skew & Kurt."""
    n = len(equity_curve)
    if n < 2 or not dates or equity_curve[0] <= 0.0:
        empty = PerformanceMetrics(
            label=label,
            start_date=dates[0] if dates else "",
            end_date=dates[-1] if dates else "",
            years=0.0,
            n_days=n,
            trades=len(trades),
            win_rate_pct=0.0,
            profit_factor=0.0,
            expectancy_r=0.0,
            net_return_pct=0.0,
            cagr_pct=0.0,
            max_drawdown_pct=0.0,
            max_underwater_months=0.0,
            calmar_ratio=0.0,
            daily_sharpe=0.0,
            ann_sharpe=0.0,
            sortino_ratio=0.0,
            ulcer_index=0.0,
            skewness=0.0,
            pearson_kurtosis=3.0,
            time_in_market_pct=round(time_in_market_pct, 1),
            cash_yield_pct=round(cash_yield_pct, 2),
        )
        return empty, []

    eq = np.asarray(equity_curve, dtype=np.float64)
    prev_eq = eq[:-1]
    safe_prev = np.where(prev_eq > 0.0, prev_eq, 1.0)
    rets = (eq[1:] - prev_eq) / safe_prev
    daily_returns = rets.tolist()

    start_d = _parse_iso(dates[0])
    end_d = _parse_iso(dates[-1])
    span_days = max(1, (end_d - start_d).days)
    years = span_days / 365.25

    net_ret_ratio = eq[-1] / eq[0]
    net_ret_pct = (net_ret_ratio - 1.0) * 100.0
    if net_ret_ratio > 0.0 and years > 0.0:
        cagr_pct = (net_ret_ratio ** (1.0 / years) - 1.0) * 100.0
    else:
        cagr_pct = -100.0

    # Drawdown series, Ulcer Index, and calendar Max Underwater Duration (months)
    peaks = np.maximum.accumulate(eq)
    dd_pct_arr = np.where(peaks > 0.0, (peaks - eq) / peaks * 100.0, 0.0)
    max_dd_pct = float(np.max(dd_pct_arr))
    ulcer_index = float(np.sqrt(np.mean(dd_pct_arr ** 2)))

    max_uw_days = 0
    peak_val = float(eq[0])
    peak_date = start_d
    for i in range(1, n):
        cur_val = float(eq[i])
        cur_d = _parse_iso(dates[i])
        if cur_val >= peak_val - 1e-12:
            peak_val = cur_val
            peak_date = cur_d
        else:
            uw = (cur_d - peak_date).days
            if uw > max_uw_days:
                max_uw_days = uw
    max_uw_months = max_uw_days / DAYS_PER_MONTH

    # Subtract daily Risk-Free Rate (= cash_yield_pct by default) so idle cash yield
    # does not inflate Sharpe / Sortino / DSR on low Time-in-Market strategies
    rf_pct = cash_yield_pct if risk_free_pct is None else risk_free_pct
    daily_rf = (max(0.0, rf_pct) / 100.0) / TRADING_DAYS_PER_YEAR
    excess_rets = rets - daily_rf

    # Daily Excess Sharpe (non-annualized for DSR!) & Annualized Sharpe
    mean_ex = float(np.mean(excess_rets))
    std_ex = float(np.std(excess_rets, ddof=1)) if len(excess_rets) > 1 else 0.0
    daily_sharpe = (mean_ex / std_ex) if std_ex > 1e-12 else 0.0
    ann_sharpe = daily_sharpe * math.sqrt(TRADING_DAYS_PER_YEAR)

    # Sortino Ratio (downside deviation relative to MAR = daily_rf)
    neg_ex = np.minimum(excess_rets, 0.0)
    downside_dev = float(np.sqrt(np.mean(neg_ex ** 2)))
    sortino = (
        (mean_ex * TRADING_DAYS_PER_YEAR) / (downside_dev * math.sqrt(TRADING_DAYS_PER_YEAR))
        if downside_dev > 1e-12
        else 0.0
    )

    # Skewness & Pearson Kurtosis on excess returns (Normal = 3.0; NOT excess kurtosis)
    if std_ex > 1e-12 and len(excess_rets) >= 4:
        centered = (excess_rets - mean_ex) / std_ex
        skew = float(np.mean(centered ** 3))
        kurt = float(np.mean(centered ** 4))
    else:
        skew = 0.0
        kurt = 3.0

    calmar = (cagr_pct / max_dd_pct) if max_dd_pct > 1e-6 else (cagr_pct if cagr_pct > 0 else 0.0)

    n_trades = len(trades)
    wins = [t.realized_pnl for t in trades if t.realized_pnl > 0.0]
    losses = [t.realized_pnl for t in trades if t.realized_pnl < 0.0]
    wr_pct = (len(wins) / n_trades * 100.0) if n_trades > 0 else 0.0
    gross_win = sum(wins)
    gross_loss = abs(sum(losses))
    if n_trades == 0:
        pf: Optional[float] = 0.0
    elif gross_loss == 0.0:
        pf = None if gross_win > 0.0 else 0.0
    else:
        pf = round(gross_win / gross_loss, 2)
    exp_r = (sum(t.r_multiple for t in trades) / n_trades) if n_trades > 0 else 0.0

    metrics = PerformanceMetrics(
        label=label,
        start_date=dates[0],
        end_date=dates[-1],
        years=round(years, 2),
        n_days=n,
        trades=n_trades,
        win_rate_pct=round(wr_pct, 2),
        profit_factor=pf,
        expectancy_r=round(exp_r, 3),
        net_return_pct=round(net_ret_pct, 2),
        cagr_pct=round(cagr_pct, 2),
        max_drawdown_pct=round(max_dd_pct, 2),
        max_underwater_months=round(max_uw_months, 1),
        calmar_ratio=round(calmar, 3),
        daily_sharpe=round(daily_sharpe, 6),
        ann_sharpe=round(ann_sharpe, 3),
        sortino_ratio=round(sortino, 3),
        ulcer_index=round(ulcer_index, 2),
        skewness=round(skew, 3),
        pearson_kurtosis=round(kurt, 3),
        time_in_market_pct=round(time_in_market_pct, 1),
        cash_yield_pct=round(cash_yield_pct, 2),
    )
    return metrics, daily_returns


def simulate_window_with_equity(
    market: MarketCode,
    timelines: dict[str, dict[str, Any]],
    variant: VariantCode,
    settings: PipelineSettings,
    *,
    warmup_bars: int = MIN_PREHEAT_BARS,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    apply_blackout: bool = False,
    fill_mode: FillMode = "t1_open",
    enforce_qty_step: bool = True,
    max_portfolio_risk_pct: Optional[float] = None,
    cash_yield_pct: float = 0.0,
) -> SimulationOutput:
    """Run causal Phase 5.2 parity portfolio simulation over `[start_date, end_date]` with daily equity."""
    label_name, use_stage, use_regime = VARIANT_SPECS[variant]
    initial_capital = settings.capital_for_market(market)
    comm_pct = settings.commission_pct_for_market(market)
    comm_rate = comm_pct / 100.0
    slip_rate = settings.slippage_bps_for_market(market) / 10_000.0
    max_heat_pct = (
        float(max_portfolio_risk_pct)
        if max_portfolio_risk_pct is not None
        else float(settings.max_portfolio_risk_pct)
    )
    role_cfg = settings.role_config_for_market(market)
    mkt_risk_pct = settings.risk_per_trade_pct_for_market(market)
    min_floor = CRYPTO_TICK_SIZE if market == "CRYPTO" else 0.01
    daily_cash_factor = 1.0 + (max(0.0, cash_yield_pct) / 100.0) / TRADING_DAYS_PER_YEAR

    all_dates = sorted({b.time for tl in timelines.values() for b in tl["computed"]})
    sim_dates = [
        d
        for d in all_dates
        if (start_date is None or d >= start_date) and (end_date is None or d <= end_date)
    ]
    if not sim_dates or initial_capital <= 0.0:
        m, r = compute_equity_metrics(
            label=f"Mode {variant} ({label_name})",
            dates=[],
            equity_curve=[],
            trades=[],
            time_in_market_pct=0.0,
            cash_yield_pct=cash_yield_pct,
        )
        return SimulationOutput(m, [], [], r, [])

    cash = initial_capital
    positions: dict[str, dict[str, Any]] = {}
    pending_entries: dict[str, tuple[float, float]] = {}
    pending_exits: set[str] = set()
    last_close: dict[str, float] = {}
    trades_log: list[ClosedTradeRecord] = []

    out_dates: list[str] = []
    out_equity: list[float] = []
    active_days = 0
    post_warmup_days = 0

    def _record_close(sym: str, pos: dict[str, Any], d: str, bar_idx: int, raw_exit: float, reason: Literal["EXIT_SIGNAL", "ATR_TRAILING_STOP"]) -> None:
        nonlocal cash
        exit_fill = max(min_floor, raw_exit * (1.0 - slip_rate))
        exit_comm = pos["qty"] * exit_fill * comm_rate
        cash += pos["qty"] * exit_fill - exit_comm
        net_pnl = (exit_fill - pos["entry_fill"]) * pos["qty"] - pos["entry_comm"] - exit_comm
        r_mult = net_pnl / pos["initial_risk_amount"] if pos["initial_risk_amount"] > 0 else 0.0
        trades_log.append(
            ClosedTradeRecord(
                market=market,
                variant=variant,
                symbol=sym,
                entry_date=pos["entry_date"],
                exit_date=d,
                holding_bars=max(0, bar_idx - pos["entry_bar_idx"]),
                entry_fill=round(pos["entry_fill"], 8),
                exit_fill=round(exit_fill, 8),
                qty=round(pos["qty"], 8),
                stage_size_mult=round(pos["stage_size_mult"], 4),
                scaled_by_heat=pos["scaled_by_heat"],
                initial_stop=round(pos["initial_stop"], 8),
                final_stop=round(pos["stop"], 8),
                initial_risk_amount=round(pos["initial_risk_amount"], 4),
                entry_comm=round(pos["entry_comm"], 4),
                exit_comm=round(exit_comm, 4),
                realized_pnl=round(net_pnl, 4),
                r_multiple=round(r_mult, 4),
                exit_reason=reason,
            )
        )

    def _try_open(sym: str, d: str, bar_idx: int, raw_ref: float, adj_base: float, size_mult: float, r_dist: float, db_step: Optional[float]) -> None:
        nonlocal cash
        if sym in positions or cash <= 0.0:
            return
        entry_fill = max(min_floor, adj_base * (1.0 + slip_rate))
        stop = max(min_floor, entry_fill - r_dist)
        risk_per_unit = entry_fill - stop
        if risk_per_unit <= 0.0:
            return

        cur_eq = cash + sum(p["qty"] * last_close.get(s, p["entry_fill"]) for s, p in positions.items())
        open_heat = compute_open_portfolio_heat([(p["entry_fill"], p["stop"], p["qty"]) for p in positions.values()])
        rem_heat = compute_remaining_portfolio_heat(cur_eq, max_heat_pct, open_heat)
        if rem_heat <= 0.0:
            return

        if enforce_qty_step:
            q_step = get_qty_step(raw_ref, market, round_set_lot=settings.round_set_lot, db_qty_step=db_step)
            qty, scaled = compute_position_qty_with_heat(
                equity=cur_eq,
                cash_balance=cash,
                exec_price=entry_fill,
                stop_loss=stop,
                risk_per_trade_pct=mkt_risk_pct,
                max_position_pct=settings.max_position_pct,
                stage_size_mult=size_mult,
                commission_pct=comm_pct,
                qty_step=q_step,
                remaining_heat=rem_heat,
            )
        else:
            qty, scaled = _size_continuous_with_heat(
                equity=cur_eq,
                cash_balance=cash,
                exec_price=entry_fill,
                stop_loss=stop,
                risk_per_trade_pct=mkt_risk_pct,
                max_position_pct=settings.max_position_pct,
                stage_size_mult=size_mult,
                commission_pct=comm_pct,
                remaining_heat=rem_heat,
            )
        if qty <= 0.0 or not math.isfinite(qty):
            return
        entry_comm = qty * entry_fill * comm_rate
        total_cost = qty * entry_fill + entry_comm
        if total_cost > cash + 1e-9:
            return
        cash -= total_cost
        positions[sym] = {
            "entry_date": d,
            "entry_bar_idx": bar_idx,
            "entry_fill": entry_fill,
            "qty": qty,
            "initial_stop": stop,
            "stop": stop,
            "initial_risk_amount": qty * risk_per_unit,
            "entry_comm": entry_comm,
            "stage_size_mult": size_mult,
            "scaled_by_heat": scaled,
            "caution_active": False,
        }

    def _gate_mult(tl: dict[str, Any], d: str) -> Optional[float]:
        if apply_blackout and evaluate_entry_blackout(d, tl["actions"], market) is not None:
            return None
        size_mult = 1.0
        if use_stage:
            s_pt = tl["stage_by_date"].get(d)
            if s_pt is None or s_pt.stage_size_mult_long is None or s_pt.stage_size_mult_long <= 0.0:
                return None
            size_mult = s_pt.stage_size_mult_long
        if use_regime:
            r_pt = tl["regime_by_date"].get(d)
            if r_pt is None or r_pt.regime_label is None or r_pt.regime_label == "CHOP":
                return None
        return size_mult

    for d in sim_dates:
        exited_today: set[str] = set()
        any_post_warmup = False

        # Accrue daily money-market yield on idle cash (if enabled)
        if cash > 0.0 and cash_yield_pct > 0.0 and post_warmup_days > 0:
            cash *= daily_cash_factor

        if fill_mode == "t1_open":
            for sym in sorted(list(pending_exits)):
                info = timelines[sym]["bar_by_date"].get(d)
                if info is None:
                    continue
                pending_exits.remove(sym)
                pos = positions.pop(sym, None)
                if pos is None:
                    continue
                bar_idx, bar = info
                _record_close(sym, pos, d, bar_idx, bar.adj_open, "EXIT_SIGNAL")
                exited_today.add(sym)

            for sym in sorted(list(pending_entries.keys())):
                info = timelines[sym]["bar_by_date"].get(d)
                if info is None:
                    continue
                size_mult, r_dist = pending_entries.pop(sym)
                bar_idx, bar = info
                _try_open(sym, d, bar_idx, bar.open, bar.adj_open, size_mult, r_dist, timelines[sym]["qty_step"])

            for sym in sorted(list(positions.keys())):
                info = timelines[sym]["bar_by_date"].get(d)
                if info is None:
                    continue
                bar_idx, bar = info
                pos = positions[sym]
                if bar.adj_low <= pos["stop"]:
                    positions.pop(sym)
                    pending_exits.discard(sym)
                    _record_close(sym, pos, d, bar_idx, min(bar.adj_open, pos["stop"]), "ATR_TRAILING_STOP")
                    exited_today.add(sym)

            for sym in sorted(timelines.keys()):
                tl = timelines[sym]
                info = tl["bar_by_date"].get(d)
                if info is None:
                    continue
                bar_idx, bar = info
                if bar_idx >= warmup_bars:
                    any_post_warmup = True
                last_close[sym] = bar.adj_close
                sigs = tl["signals_by_date"].get(d, frozenset())

                if sym in positions:
                    pos = positions[sym]
                    if "EXIT_SIGNAL" in sigs:
                        pending_exits.add(sym)
                    else:
                        if "BEAR_CAUTION" in sigs:
                            pos["caution_active"] = True
                        if bar.atr is not None and bar.atr > 0.0:
                            eff = role_cfg.bear_caution_atr_multiplier if pos["caution_active"] else role_cfg.atr_multiplier
                            pos["stop"] = max(pos["stop"], bar.adj_close - bar.atr * eff)
                elif bar_idx >= warmup_bars and sym not in exited_today:
                    if sigs.intersection(_LONG_ENTRY_TYPES) and bar.atr is not None and bar.atr > 0.0:
                        sm = _gate_mult(tl, d)
                        if sm is not None:
                            pending_entries[sym] = (sm, bar.atr * role_cfg.atr_multiplier)
        else:
            for sym in sorted(timelines.keys()):
                tl = timelines[sym]
                info = tl["bar_by_date"].get(d)
                if info is None:
                    continue
                bar_idx, bar = info
                if bar_idx >= warmup_bars:
                    any_post_warmup = True
                last_close[sym] = bar.adj_close
                if sym not in positions:
                    continue
                pos = positions[sym]
                sigs = tl["signals_by_date"].get(d, frozenset())
                if "EXIT_SIGNAL" in sigs:
                    positions.pop(sym)
                    _record_close(sym, pos, d, bar_idx, bar.adj_close, "EXIT_SIGNAL")
                    exited_today.add(sym)
                elif bar.adj_close <= pos["stop"]:
                    positions.pop(sym)
                    _record_close(sym, pos, d, bar_idx, bar.adj_close, "ATR_TRAILING_STOP")
                    exited_today.add(sym)
                else:
                    if "BEAR_CAUTION" in sigs:
                        pos["caution_active"] = True
                    if bar.atr is not None and bar.atr > 0.0:
                        eff = role_cfg.bear_caution_atr_multiplier if pos["caution_active"] else role_cfg.atr_multiplier
                        pos["stop"] = max(pos["stop"], bar.adj_close - bar.atr * eff)

            for sym in sorted(timelines.keys()):
                if sym in positions or sym in exited_today:
                    continue
                tl = timelines[sym]
                info = tl["bar_by_date"].get(d)
                if info is None:
                    continue
                bar_idx, bar = info
                if bar_idx < warmup_bars:
                    continue
                sigs = tl["signals_by_date"].get(d, frozenset())
                if sigs.intersection(_LONG_ENTRY_TYPES) and bar.atr is not None and bar.atr > 0.0:
                    sm = _gate_mult(tl, d)
                    if sm is not None:
                        _try_open(sym, d, bar_idx, bar.close, bar.adj_close, sm, bar.atr * role_cfg.atr_multiplier, tl["qty_step"])

        if any_post_warmup:
            post_warmup_days += 1
            if positions:
                active_days += 1
            eq_val = cash + sum(p["qty"] * last_close.get(s, p["entry_fill"]) for s, p in positions.items())
            out_dates.append(d)
            out_equity.append(eq_val)

    tim_pct = (active_days / post_warmup_days * 100.0) if post_warmup_days > 0 else 0.0
    metrics, daily_rets = compute_equity_metrics(
        label=f"Mode {variant} ({label_name})",
        dates=out_dates,
        equity_curve=out_equity,
        trades=trades_log,
        time_in_market_pct=tim_pct,
        cash_yield_pct=cash_yield_pct,
    )
    return SimulationOutput(metrics, out_dates, out_equity, daily_rets, trades_log)


# ==============================================================================
# Module 1: Block Bootstrap Monte Carlo (10,000 Paths + Max Underwater Months)
# ==============================================================================


def run_block_bootstrap_mc(
    trades: Sequence[ClosedTradeRecord],
    *,
    sleeve: str,
    variant: str,
    span_years: float,
    risk_per_trade_pct: float = 1.5,
    n_paths: int = 10_000,
    block_size: int = 5,
    horizon_years: float = 10.0,
    seed: int = 42,
) -> BlockBootstrapResult:
    """Circular Block Bootstrap Monte Carlo preserving regime clustering & measuring Underwater Duration."""
    n_src = len(trades)
    if n_src == 0 or span_years <= 0.0 or n_paths <= 0:
        return BlockBootstrapResult(
            sleeve=sleeve,
            variant=variant,
            n_paths=n_paths,
            block_size=block_size,
            horizon_years=horizon_years,
            horizon_trades=0,
            source_trades=n_src,
            med_cagr_pct=0.0,
            p5_cagr_pct=0.0,
            p95_cagr_pct=0.0,
            med_max_dd_pct=0.0,
            p95_max_dd_pct=0.0,
            p99_max_dd_pct=0.0,
            prob_dd_ge_30_pct=0.0,
            prob_dd_ge_50_pct=0.0,
            p95_losing_streak=0,
            med_underwater_months=0.0,
            p95_underwater_months=0.0,
        )

    risk_frac = max(0.0005, risk_per_trade_pct / 100.0)
    trade_rets = np.array(
        [
            max(-0.95, float(t.r_multiple) * risk_frac * max(0.25, float(t.stage_size_mult)))
            for t in trades
        ],
        dtype=np.float64,
    )
    is_loss = np.array([1 if t.r_multiple < 0.0 else 0 for t in trades], dtype=np.int8)

    # Calibrate calendar-day duration per trade slot so resampled underwater duration maps cleanly to months
    total_src_days = max(1.0, span_years * 365.25)
    raw_weights = np.array(
        [max(1.0, float(t.holding_bars) * (365.25 / TRADING_DAYS_PER_YEAR)) for t in trades],
        dtype=np.float64,
    )
    slot_days = raw_weights * (total_src_days / float(np.sum(raw_weights)))

    trades_per_year = n_src / span_years
    horizon_trades = max(1, min(5000, int(round(horizon_years * trades_per_year))))
    eff_block = max(1, min(int(block_size), n_src))
    n_blocks = int(math.ceil(horizon_trades / eff_block))

    rng = np.random.default_rng(seed)
    starts = rng.integers(0, n_src, size=(n_paths, n_blocks))
    offsets = np.arange(eff_block, dtype=np.int64)
    idx_mat = (starts[:, :, None] + offsets[None, None, :]) % n_src
    idx_mat = idx_mat.reshape(n_paths, n_blocks * eff_block)[:, :horizon_trades]

    ret_mat = trade_rets[idx_mat]
    loss_mat = is_loss[idx_mat]
    day_mat = slot_days[idx_mat]

    # Compounding equity matrix (paths x horizon_trades)
    growth = np.clip(1.0 + ret_mat, 1e-6, None)
    eq_mat = np.cumprod(growth, axis=1)
    eq_with_start = np.concatenate([np.ones((n_paths, 1), dtype=np.float64), eq_mat], axis=1)

    peaks = np.maximum.accumulate(eq_with_start, axis=1)
    dd_mat = (peaks - eq_with_start) / peaks * 100.0
    max_dd_per_path = np.max(dd_mat, axis=1)

    final_eq = eq_with_start[:, -1]
    actual_years = np.maximum(0.25, np.sum(day_mat, axis=1) / 365.25)
    cagr_per_path = (np.power(np.maximum(final_eq, 1e-9), 1.0 / actual_years) - 1.0) * 100.0

    # Vectorized column scan for Losing Streak & Max Underwater Duration (fast for 10k x ~200)
    cur_streak = np.zeros(n_paths, dtype=np.int32)
    max_streak = np.zeros(n_paths, dtype=np.int32)
    cur_uw_days = np.zeros(n_paths, dtype=np.float64)
    max_uw_days = np.zeros(n_paths, dtype=np.float64)
    running_peak = np.ones(n_paths, dtype=np.float64)

    for col in range(horizon_trades):
        lost = loss_mat[:, col] == 1
        cur_streak = np.where(lost, cur_streak + 1, 0)
        max_streak = np.maximum(max_streak, cur_streak)

        eq_col = eq_mat[:, col]
        new_high = eq_col >= running_peak - 1e-12
        running_peak = np.where(new_high, eq_col, running_peak)
        cur_uw_days = np.where(new_high, 0.0, cur_uw_days + day_mat[:, col])
        max_uw_days = np.maximum(max_uw_days, cur_uw_days)

    max_uw_months = max_uw_days / DAYS_PER_MONTH

    return BlockBootstrapResult(
        sleeve=sleeve,
        variant=variant,
        n_paths=n_paths,
        block_size=eff_block,
        horizon_years=horizon_years,
        horizon_trades=horizon_trades,
        source_trades=n_src,
        med_cagr_pct=round(float(np.median(cagr_per_path)), 2),
        p5_cagr_pct=round(float(np.percentile(cagr_per_path, 5)), 2),
        p95_cagr_pct=round(float(np.percentile(cagr_per_path, 95)), 2),
        med_max_dd_pct=round(float(np.median(max_dd_per_path)), 2),
        p95_max_dd_pct=round(float(np.percentile(max_dd_per_path, 95)), 2),
        p99_max_dd_pct=round(float(np.percentile(max_dd_per_path, 99)), 2),
        prob_dd_ge_30_pct=round(float(np.mean(max_dd_per_path >= 30.0) * 100.0), 2),
        prob_dd_ge_50_pct=round(float(np.mean(max_dd_per_path >= 50.0) * 100.0), 2),
        p95_losing_streak=int(round(float(np.percentile(max_streak, 95)))),
        med_underwater_months=round(float(np.median(max_uw_months)), 1),
        p95_underwater_months=round(float(np.percentile(max_uw_months, 95)), 1),
    )


# ==============================================================================
# Module 2: Deflated Sharpe Ratio (DSR) + Trial Ledger + MinBTL
# ==============================================================================


def expected_max_z(n_eff: int) -> float:
    """Expected maximum of `n_eff` i.i.d. standard normal trials (Bailey & Lopez de Prado, 2014)."""
    if n_eff <= 1:
        return 0.0
    term1 = (1.0 - EULER_GAMMA) * norm_ppf(1.0 - 1.0 / n_eff)
    term2 = EULER_GAMMA * norm_ppf(1.0 - 1.0 / (n_eff * math.e))
    return max(0.0, term1 + term2)


def compute_min_btl(n_eff: int, target_ann_sr: float) -> float:
    """Minimum Backtest Length (in years) needed to avoid false discovery at `target_ann_sr`."""
    if n_eff <= 1 or target_ann_sr <= 0.0:
        return 0.0
    ez = expected_max_z(n_eff)
    return (ez / target_ann_sr) ** 2


def compute_dsr(
    *,
    sleeve: str,
    variant: str,
    daily_sharpe: float,
    n_obs: int,
    years: float,
    skewness: float,
    pearson_kurtosis: float,
    sr_variance: float,
    n_eff: int,
) -> DSRResult:
    """Compute Deflated Sharpe Ratio on native (non-annualized) daily Sharpe with Pearson Kurtosis."""
    eff_n = max(1, int(n_eff))
    ez = expected_max_z(eff_n)
    sr_0 = math.sqrt(max(0.0, sr_variance)) * ez if eff_n > 1 else 0.0

    denom_sq = 1.0 - skewness * daily_sharpe + ((pearson_kurtosis - 1.0) / 4.0) * (daily_sharpe ** 2)
    denom = math.sqrt(max(1e-12, denom_sq))
    if n_obs <= 1:
        dsr_val = 0.0
    else:
        z_stat = (daily_sharpe - sr_0) * math.sqrt(n_obs - 1.0) / denom
        dsr_val = norm_cdf(z_stat)

    if dsr_val >= 0.95:
        verdict: Literal["STRONG_EDGE", "MARGINAL", "NOISE_RISK", "LIKELY_OVERFIT"] = "STRONG_EDGE"
    elif dsr_val >= 0.80:
        verdict = "MARGINAL"
    elif dsr_val >= 0.50:
        verdict = "NOISE_RISK"
    else:
        verdict = "LIKELY_OVERFIT"

    min_100 = compute_min_btl(eff_n, 1.0)
    min_075 = compute_min_btl(eff_n, 0.75)
    min_050 = compute_min_btl(eff_n, 0.50)

    return DSRResult(
        sleeve=sleeve,
        variant=variant,
        daily_sharpe=round(daily_sharpe, 6),
        ann_sharpe=round(daily_sharpe * math.sqrt(TRADING_DAYS_PER_YEAR), 3),
        n_obs=n_obs,
        years=round(years, 2),
        n_eff=eff_n,
        sr_variance=round(sr_variance, 8),
        sr_benchmark_daily=round(sr_0, 6),
        skewness=round(skewness, 3),
        pearson_kurtosis=round(pearson_kurtosis, 3),
        dsr=round(dsr_val, 4),
        verdict=verdict,
        min_btl_sr100_years=round(min_100, 2),
        min_btl_sr075_years=round(min_075, 2),
        min_btl_sr050_years=round(min_050, 2),
        min_btl_warning=(years < min_075),
    )


# ==============================================================================
# Module 3: Rolling & Anchored WFA + 25% Holdout + 1D ATR Sensitivity Plateau
# ==============================================================================


def _score_is_variant(m: PerformanceMetrics) -> tuple[int, float, float, float]:
    """Objective for IS mode selection: prefer positive Calmar with >=3 trades."""
    has_min_trades = 1 if m.trades >= 3 else 0
    return (has_min_trades, m.calmar_ratio, m.ann_sharpe, m.net_return_pct)


def run_walk_forward(
    *,
    sleeve: str,
    market: MarketCode,
    timelines: dict[str, dict[str, Any]],
    settings: PipelineSettings,
    scheme: Literal["ROLLING", "ANCHORED"],
    warmup_bars: int = MIN_PREHEAT_BARS,
    holdout_pct: float = 0.25,
    n_oos_folds: int = 4,
    rolling_is_folds: int = 2,
    apply_blackout: bool = False,
    fill_mode: FillMode = "t1_open",
    cash_yield_pct: float = 0.0,
) -> WFAReport:
    """Run Rolling or Anchored Walk-Forward selection of A/B/C/D on pre-holdout data, then test Holdout."""
    post_dates = sorted(
        {
            b.time
            for tl in timelines.values()
            for i, b in enumerate(tl["computed"])
            if i >= warmup_bars
        }
    )
    if len(post_dates) < 120:
        return WFAReport(
            sleeve=sleeve,
            scheme=scheme,
            folds=[],
            consensus_variant="B",
            mode_counts={},
            stitched_oos_cagr_pct=0.0,
            stitched_oos_max_dd_pct=0.0,
            stitched_oos_calmar=0.0,
            stitched_oos_sharpe=0.0,
            holdout_start="",
            holdout_end="",
            holdout_cagr_pct=0.0,
            holdout_max_dd_pct=0.0,
            holdout_calmar=0.0,
            holdout_trades=0,
        )

    clamped_holdout = min(0.40, max(0.15, holdout_pct))
    split_idx = int(len(post_dates) * (1.0 - clamped_holdout))
    pre_dates = post_dates[:split_idx]
    holdout_dates = post_dates[split_idx:]

    # Partition pre-holdout span into `(rolling_is_folds + n_oos_folds)` equal chunks
    total_chunks = max(3, rolling_is_folds + n_oos_folds)
    chunk_len = max(40, len(pre_dates) // total_chunks)
    actual_oos_folds = max(1, (len(pre_dates) // chunk_len) - rolling_is_folds)

    folds: list[WFAFoldResult] = []
    mode_counts: dict[str, int] = {}
    stitched_dates: list[str] = []
    stitched_equity: list[float] = []
    running_eq = 1.0

    for k in range(actual_oos_folds):
        is_start_idx = 0 if scheme == "ANCHORED" else k * chunk_len
        is_end_idx = (k + rolling_is_folds) * chunk_len - 1
        oos_start_idx = is_end_idx + 1
        oos_end_idx = (
            min(len(pre_dates) - 1, oos_start_idx + chunk_len - 1)
            if k < actual_oos_folds - 1
            else len(pre_dates) - 1
        )
        if oos_start_idx >= len(pre_dates) or oos_end_idx <= oos_start_idx:
            break

        is_s, is_e = pre_dates[is_start_idx], pre_dates[is_end_idx]
        oos_s, oos_e = pre_dates[oos_start_idx], pre_dates[oos_end_idx]

        best_var: VariantCode = "A"
        best_score = (-1, -1e9, -1e9, -1e9)
        best_is_m: Optional[PerformanceMetrics] = None

        for var in ("A", "B", "C", "D"):
            sim_is = simulate_window_with_equity(
                market,
                timelines,
                var,
                settings,
                warmup_bars=warmup_bars,
                start_date=is_s,
                end_date=is_e,
                apply_blackout=apply_blackout,
                fill_mode=fill_mode,
                cash_yield_pct=cash_yield_pct,
            )
            sc = _score_is_variant(sim_is.metrics)
            if sc > best_score:
                best_score = sc
                best_var = var
                best_is_m = sim_is.metrics

        sim_oos = simulate_window_with_equity(
            market,
            timelines,
            best_var,
            settings,
            warmup_bars=warmup_bars,
            start_date=oos_s,
            end_date=oos_e,
            apply_blackout=apply_blackout,
            fill_mode=fill_mode,
            cash_yield_pct=cash_yield_pct,
        )
        mode_counts[best_var] = mode_counts.get(best_var, 0) + 1
        folds.append(
            WFAFoldResult(
                scheme=scheme,
                fold_index=k + 1,
                is_start=is_s,
                is_end=is_e,
                oos_start=oos_s,
                oos_end=oos_e,
                selected_variant=best_var,
                is_calmar=best_is_m.calmar_ratio if best_is_m else 0.0,
                is_cagr_pct=best_is_m.cagr_pct if best_is_m else 0.0,
                oos_cagr_pct=sim_oos.metrics.cagr_pct,
                oos_max_dd_pct=sim_oos.metrics.max_drawdown_pct,
                oos_trades=sim_oos.metrics.trades,
            )
        )

        # Stitch OOS equity path continuously
        if sim_oos.equity_curve and sim_oos.equity_curve[0] > 0:
            base = sim_oos.equity_curve[0]
            for d_str, eq_val in zip(sim_oos.dates, sim_oos.equity_curve):
                if stitched_dates and d_str <= stitched_dates[-1]:
                    continue
                stitched_dates.append(d_str)
                stitched_equity.append(running_eq * (eq_val / base))
            running_eq = stitched_equity[-1] if stitched_equity else running_eq

    stitched_m, _ = compute_equity_metrics(
        label=f"{scheme} WFA OOS",
        dates=stitched_dates,
        equity_curve=stitched_equity,
        trades=[],
        time_in_market_pct=0.0,
        cash_yield_pct=cash_yield_pct,
    )

    consensus: VariantCode = "B"
    if mode_counts:
        consensus = max(mode_counts.items(), key=lambda kv: (kv[1], kv[0]))[0]  # type: ignore[assignment]

    ho_s, ho_e = holdout_dates[0], holdout_dates[-1]
    sim_ho = simulate_window_with_equity(
        market,
        timelines,
        consensus,
        settings,
        warmup_bars=warmup_bars,
        start_date=ho_s,
        end_date=ho_e,
        apply_blackout=apply_blackout,
        fill_mode=fill_mode,
        cash_yield_pct=cash_yield_pct,
    )

    return WFAReport(
        sleeve=sleeve,
        scheme=scheme,
        folds=folds,
        consensus_variant=consensus,
        mode_counts=mode_counts,
        stitched_oos_cagr_pct=stitched_m.cagr_pct,
        stitched_oos_max_dd_pct=stitched_m.max_drawdown_pct,
        stitched_oos_calmar=stitched_m.calmar_ratio,
        stitched_oos_sharpe=stitched_m.ann_sharpe,
        holdout_start=ho_s,
        holdout_end=ho_e,
        holdout_cagr_pct=sim_ho.metrics.cagr_pct,
        holdout_max_dd_pct=sim_ho.metrics.max_drawdown_pct,
        holdout_calmar=sim_ho.metrics.calmar_ratio,
        holdout_trades=sim_ho.metrics.trades,
    )


def classify_atr_plateau(calmars: Sequence[float]) -> list[Literal["PLATEAU_ROBUST", "SHARP_SPIKE", "NO_EDGE"]]:
    """Classify each grid point as PLATEAU_ROBUST, SHARP_SPIKE, or NO_EDGE based on neighbors."""
    n = len(calmars)
    if n == 0:
        return []
    peak = max(calmars)
    statuses: list[Literal["PLATEAU_ROBUST", "SHARP_SPIKE", "NO_EDGE"]] = []
    for i, val in enumerate(calmars):
        if val <= 0.0:
            statuses.append("NO_EDGE")
            continue
        neighbors = [calmars[j] for j in (i - 1, i + 1) if 0 <= j < n]
        if neighbors and all(nb > 0.0 and nb >= 0.70 * val for nb in neighbors):
            statuses.append("PLATEAU_ROBUST")
        elif peak > 0.0 and val >= 0.90 * peak and any(nb < 0.50 * val for nb in neighbors):
            statuses.append("SHARP_SPIKE")
        elif any(nb > 0.0 and nb >= 0.75 * val for nb in neighbors):
            statuses.append("PLATEAU_ROBUST")
        else:
            statuses.append("SHARP_SPIKE")
    return statuses


def run_atr_sensitivity_plateau(
    *,
    sleeve: str,
    market: MarketCode,
    inputs: Sequence[SymbolBacktestInput],
    variant: VariantCode,
    settings: PipelineSettings,
    atr_grid: Sequence[float] = DEFAULT_ATR_GRID,
    warmup_bars: int = MIN_PREHEAT_BARS,
    apply_blackout: bool = False,
    fill_mode: FillMode = "t1_open",
    cash_yield_pct: float = 0.0,
    trial_ledger: Optional[list[TrialRecord]] = None,
) -> list[ATRSensitivityRow]:
    """Run 1D sensitivity sweep on `atr_stop_multiplier` to detect Parameter Plateaus vs Spikes."""
    min_bars = max(MIN_PREHEAT_BARS, warmup_bars + 2)
    valid_inputs = [inp for inp in inputs if len(inp.bars) >= min_bars]
    if not valid_inputs:
        return []

    raw_sims: list[tuple[float, float, SimulationOutput]] = []
    for atr_mult in atr_grid:
        caution_mult = max(0.5, round(min(settings.role_config.bear_caution_atr_multiplier, atr_mult * 0.75), 2))
        if caution_mult >= atr_mult:
            caution_mult = max(0.5, round(atr_mult * 0.65, 2))
        sweep_role = RoleMachineConfig(
            buy_trigger_mode=settings.role_config.buy_trigger_mode,
            bull_memory_bars=settings.role_config.bull_memory_bars,
            atr_multiplier=atr_mult,
            bear_caution_atr_multiplier=caution_mult,
            corp_action_guard_enabled=settings.role_config.corp_action_guard_enabled,
        )
        sweep_settings = replace(
            settings,
            role_config=sweep_role,
            set_atr_stop_multiplier=atr_mult,
            us_atr_stop_multiplier=atr_mult,
            crypto_atr_stop_multiplier=atr_mult,
            gold_atr_stop_multiplier=atr_mult,
        )
        timelines = {
            inp.symbol: _prepare_symbol_timeline(inp, sweep_role, settings.div_config)
            for inp in valid_inputs
        }
        sim = simulate_window_with_equity(
            market,
            timelines,
            variant,
            sweep_settings,
            warmup_bars=warmup_bars,
            apply_blackout=apply_blackout,
            fill_mode=fill_mode,
            cash_yield_pct=cash_yield_pct,
        )
        raw_sims.append((atr_mult, caution_mult, sim))
        if trial_ledger is not None:
            m = sim.metrics
            trial_ledger.append(
                TrialRecord(
                    trial_id=len(trial_ledger) + 1,
                    sleeve=sleeve,
                    variant=f"{variant}@ATR{atr_mult:.1f}",
                    atr_stop_multiplier=atr_mult,
                    fill_mode=fill_mode,
                    n_obs=max(0, m.n_days - 1),
                    years=m.years,
                    daily_sharpe=m.daily_sharpe,
                    ann_sharpe=m.ann_sharpe,
                    skewness=m.skewness,
                    pearson_kurtosis=m.pearson_kurtosis,
                    cagr_pct=m.cagr_pct,
                    max_drawdown_pct=m.max_drawdown_pct,
                    calmar_ratio=m.calmar_ratio,
                    trades=m.trades,
                )
            )

    statuses = classify_atr_plateau([s.metrics.calmar_ratio for _, _, s in raw_sims])
    rows: list[ATRSensitivityRow] = []
    for (atr_mult, caution_mult, sim), status in zip(raw_sims, statuses):
        m = sim.metrics
        rows.append(
            ATRSensitivityRow(
                sleeve=sleeve,
                variant=variant,
                fill_mode=fill_mode,
                atr_stop_multiplier=atr_mult,
                atr_caution_multiplier=caution_mult,
                trades=m.trades,
                win_rate_pct=m.win_rate_pct,
                expectancy_r=m.expectancy_r,
                cagr_pct=m.cagr_pct,
                max_drawdown_pct=m.max_drawdown_pct,
                calmar_ratio=m.calmar_ratio,
                ann_sharpe=m.ann_sharpe,
                plateau_status=status,
            )
        )
    return rows


# ==============================================================================
# Module 4: Benchmarks (Buy-and-Hold & 10-Month SMA) + Crisis Regime Breakdown
# ==============================================================================


def simulate_buy_and_hold(
    market: MarketCode,
    inputs: Sequence[SymbolBacktestInput],
    settings: PipelineSettings,
    *,
    warmup_bars: int = MIN_PREHEAT_BARS,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    risk_free_pct: float = 0.0,
) -> SimulationOutput:
    """Equal-weight Buy-and-Hold benchmark over the exact post-warmup date window."""
    comm_rate = settings.commission_pct_for_market(market) / 100.0
    slip_rate = settings.slippage_bps_for_market(market) / 10_000.0
    initial_capital = settings.capital_for_market(market)

    valid = [x for x in inputs if len(x.bars) >= warmup_bars + 2]
    if not valid:
        m, r = compute_equity_metrics(label="Buy & Hold", dates=[], equity_curve=[], trades=[], time_in_market_pct=0.0)
        return SimulationOutput(m, [], [], r, [])

    bar_maps = {x.symbol: {b.time: (i, b) for i, b in enumerate(x.bars)} for x in valid}
    all_dates = sorted({b.time for x in valid for b in x.bars})
    post_dates = [
        d
        for d in all_dates
        if any(d in bar_maps[x.symbol] and bar_maps[x.symbol][d][0] >= warmup_bars for x in valid)
        and (start_date is None or d >= start_date)
        and (end_date is None or d <= end_date)
    ]
    if not post_dates:
        m, r = compute_equity_metrics(label="Buy & Hold", dates=[], equity_curve=[], trades=[], time_in_market_pct=0.0)
        return SimulationOutput(m, [], [], r, [])

    per_sym_cap = initial_capital / len(valid)
    shares: dict[str, float] = {}
    cash_uninvested = initial_capital
    last_px: dict[str, float] = {}
    eq_curve: list[float] = []

    for d in post_dates:
        for x in valid:
            info = bar_maps[x.symbol].get(d)
            if info is None:
                continue
            _, bar = info
            last_px[x.symbol] = bar.adj_close
            if x.symbol not in shares and bar.adj_open > 0:
                fill = bar.adj_open * (1.0 + slip_rate)
                qty = per_sym_cap / (fill * (1.0 + comm_rate))
                cost = qty * fill * (1.0 + comm_rate)
                shares[x.symbol] = qty
                cash_uninvested = max(0.0, cash_uninvested - cost)
        eq_val = cash_uninvested + sum(q * last_px.get(s, 0.0) for s, q in shares.items())
        eq_curve.append(eq_val)

    m, rets = compute_equity_metrics(
        label="Buy & Hold (EW)",
        dates=post_dates,
        equity_curve=eq_curve,
        trades=[],
        time_in_market_pct=100.0,
        cash_yield_pct=0.0,
        risk_free_pct=risk_free_pct,
    )
    return SimulationOutput(m, post_dates, eq_curve, rets, [])


def simulate_10m_sma(
    market: MarketCode,
    inputs: Sequence[SymbolBacktestInput],
    settings: PipelineSettings,
    *,
    warmup_bars: int = MIN_PREHEAT_BARS,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    cash_yield_pct: float = 0.0,
) -> SimulationOutput:
    """Meb Faber 10-Month SMA Tactical Benchmark (month-end signal, T+1 Open fill, optional Cash Yield)."""
    comm_rate = settings.commission_pct_for_market(market) / 100.0
    slip_rate = settings.slippage_bps_for_market(market) / 10_000.0
    initial_capital = settings.capital_for_market(market)
    daily_cash_factor = 1.0 + (max(0.0, cash_yield_pct) / 100.0) / TRADING_DAYS_PER_YEAR

    valid = [x for x in inputs if len(x.bars) >= warmup_bars + 2]
    if not valid:
        m, r = compute_equity_metrics(label="10M SMA (Faber)", dates=[], equity_curve=[], trades=[], time_in_market_pct=0.0)
        return SimulationOutput(m, [], [], r, [])

    # Precompute month-end 10-month SMA regime per symbol (strictly causal)
    monthly_target: dict[str, dict[str, bool]] = {}
    bar_maps: dict[str, dict[str, tuple[int, OHLCVBar]]] = {}
    for x in valid:
        bar_maps[x.symbol] = {b.time: (i, b) for i, b in enumerate(x.bars)}
        month_closes: list[tuple[str, float]] = []
        month_end_dates: dict[str, str] = {}
        for b in x.bars:
            ym = b.time[:7]
            month_end_dates[ym] = b.time
        me_set = set(month_end_dates.values())
        sig_map: dict[str, bool] = {}
        for b in x.bars:
            if b.time in me_set:
                month_closes.append((b.time, b.adj_close))
                if len(month_closes) >= 10:
                    sma10 = sum(px for _, px in month_closes[-10:]) / 10.0
                    sig_map[b.time] = b.adj_close >= sma10
        monthly_target[x.symbol] = sig_map

    all_dates = sorted({b.time for x in valid for b in x.bars})
    post_dates = [
        d
        for d in all_dates
        if any(d in bar_maps[x.symbol] and bar_maps[x.symbol][d][0] >= warmup_bars for x in valid)
        and (start_date is None or d >= start_date)
        and (end_date is None or d <= end_date)
    ]
    if not post_dates:
        m, r = compute_equity_metrics(label="10M SMA (Faber)", dates=[], equity_curve=[], trades=[], time_in_market_pct=0.0)
        return SimulationOutput(m, [], [], r, [])

    # Independent equal-weight sleeves per symbol so signals don't distort other sleeves
    slice_cap = initial_capital / len(valid)
    sleeve_cash: dict[str, float] = {x.symbol: slice_cap for x in valid}
    sleeve_qty: dict[str, float] = {x.symbol: 0.0 for x in valid}
    pending_want_long: dict[str, Optional[bool]] = {x.symbol: None for x in valid}
    last_px: dict[str, float] = {}

    eq_curve: list[float] = []
    invested_days = 0

    for day_i, d in enumerate(post_dates):
        if day_i > 0 and cash_yield_pct > 0.0:
            for sym in sleeve_cash:
                if sleeve_cash[sym] > 0.0:
                    sleeve_cash[sym] *= daily_cash_factor

        for x in valid:
            sym = x.symbol
            info = bar_maps[sym].get(d)
            if info is None:
                continue
            _, bar = info
            last_px[sym] = bar.adj_close

            # Execute queued T+1 Open transition from prior month-end
            want = pending_want_long[sym]
            if want is not None:
                pending_want_long[sym] = None
                if want and sleeve_qty[sym] == 0.0 and sleeve_cash[sym] > 0.0 and bar.adj_open > 0:
                    fill = bar.adj_open * (1.0 + slip_rate)
                    qty = sleeve_cash[sym] / (fill * (1.0 + comm_rate))
                    sleeve_qty[sym] = qty
                    sleeve_cash[sym] = 0.0
                elif (not want) and sleeve_qty[sym] > 0.0 and bar.adj_open > 0:
                    fill = bar.adj_open * (1.0 - slip_rate)
                    sleeve_cash[sym] += sleeve_qty[sym] * fill * (1.0 - comm_rate)
                    sleeve_qty[sym] = 0.0

            # Queue signal at month-end close for next trading day open
            if d in monthly_target[sym]:
                pending_want_long[sym] = monthly_target[sym][d]

        any_in = any(q > 0.0 for q in sleeve_qty.values())
        if any_in:
            invested_days += 1
        eq_val = sum(sleeve_cash[s] + sleeve_qty[s] * last_px.get(s, 0.0) for s in sleeve_cash)
        eq_curve.append(eq_val)

    tim_pct = (invested_days / len(post_dates) * 100.0) if post_dates else 0.0
    m, rets = compute_equity_metrics(
        label="10M SMA (Faber)",
        dates=post_dates,
        equity_curve=eq_curve,
        trades=[],
        time_in_market_pct=tim_pct,
        cash_yield_pct=cash_yield_pct,
    )
    return SimulationOutput(m, post_dates, eq_curve, rets, [])


def evaluate_crisis_regimes(
    sleeve: str,
    sim_by_label: dict[str, SimulationOutput],
    crisis_windows: Sequence[tuple[str, str, str]] = CRISIS_WINDOWS,
) -> list[CrisisPeriodRow]:
    """Slice daily equity curves across major historical crises (2008 GFC, 2011-2015 Gold, 2020, 2022)."""
    rows: list[CrisisPeriodRow] = []
    for crisis_name, c_start, c_end in crisis_windows:
        for label, sim in sim_by_label.items():
            sliced = [
                (d, eq)
                for d, eq in zip(sim.dates, sim.equity_curve)
                if c_start <= d <= c_end
            ]
            if len(sliced) < 30:
                continue
            eq_arr = np.array([v for _, v in sliced], dtype=np.float64)
            if eq_arr[0] <= 0.0:
                continue
            net_ret = (eq_arr[-1] / eq_arr[0] - 1.0) * 100.0
            peaks = np.maximum.accumulate(eq_arr)
            max_dd = float(np.max((peaks - eq_arr) / peaks * 100.0))
            rows.append(
                CrisisPeriodRow(
                    sleeve=sleeve,
                    crisis_name=crisis_name,
                    start_date=sliced[0][0],
                    end_date=sliced[-1][0],
                    overlap_days=len(sliced),
                    strategy_label=label,
                    net_return_pct=round(net_ret, 2),
                    max_drawdown_pct=round(max_dd, 2),
                )
            )
    return rows


# ==============================================================================
# Research Universe Loader (15-20 Year ETF Cache / Postgres / Offline Sample)
# ==============================================================================


def _generate_synthetic_multicycle_bars(
    symbol: str,
    *,
    years: int = 16,
    seed_offset: int = 0,
) -> list[OHLCVBar]:
    """Deterministic multi-cycle generator (includes synthetic 2008-like crash & 4y sideways bear)."""
    start_d = date(2006, 1, 3)
    total_bars = years * 252
    dates: list[str] = []
    cur = start_d
    while len(dates) < total_bars:
        if cur.weekday() < 5:
            dates.append(cur.isoformat())
        cur += timedelta(days=1)

    rng = np.random.default_rng(10_000 + seed_offset + sum(ord(c) for c in symbol))
    price = 100.0
    bars: list[OHLCVBar] = []
    for i, d_str in enumerate(dates):
        # Embed realistic multi-cycle regimes:
        # 0..450: bull, 450..780: GFC crash, 780..1500: recovery, 1500..2300: choppy/bear, 2300+: bull
        if 450 <= i < 780:
            drift, vol = -0.0016, 0.019
        elif 1500 <= i < 2300:
            drift, vol = -0.0002, 0.013
        elif 3500 <= i < 3750:
            drift, vol = -0.0009, 0.016
        else:
            drift, vol = 0.0006, 0.011

        ret = float(drift + rng.normal(0.0, vol))
        close = max(1.0, price * (1.0 + ret))
        open_px = max(1.0, price * (1.0 + float(rng.normal(0.0, vol * 0.35))))
        hi = max(open_px, close) * (1.0 + abs(float(rng.normal(0.0, vol * 0.5))))
        lo = max(0.5, min(open_px, close) * (1.0 - abs(float(rng.normal(0.0, vol * 0.5)))))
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
                volume=float(int(5_000_000 * (0.7 + abs(float(rng.normal(0.0, 0.3)))))),
            )
        )
        price = close
    return bars


def load_research_sleeves(
    *,
    universe: Literal["etf20y", "postgres", "sample"] = "etf20y",
    cache_dir: Path = Path("data/research_universe"),
    start_date: str = "2005-01-01",
    refresh_cache: bool = False,
    custom_symbols: Optional[Sequence[str]] = None,
    warmup_bars: int = MIN_PREHEAT_BARS,
) -> tuple[dict[str, tuple[MarketCode, list[SymbolBacktestInput]]], PipelineSettings]:
    """Load Research Universe grouped into analytical sleeves (never writes to DB)."""
    min_bars = max(MIN_PREHEAT_BARS, warmup_bars + 2)
    if universe == "postgres":
        inputs, settings = load_backtest_inputs(
            source="postgres",
            market_filter="ALL",
            symbols_arg=custom_symbols,
            csv_dir=None,
            cache_dir=None,
            bars_count=2000,
        )
        valid_inputs: list[SymbolBacktestInput] = []
        for x in inputs:
            if len(x.bars) < min_bars:
                print(
                    f"  [SKIP] {x.symbol} ({x.market}): insufficient bars "
                    f"({len(x.bars)} < {min_bars})",
                    file=sys.stderr,
                )
                continue
            valid_inputs.append(x)
        sleeves: dict[str, tuple[MarketCode, list[SymbolBacktestInput]]] = {}
        for mkt in ("SET", "US", "CRYPTO", "GOLD"):
            grp = [x for x in valid_inputs if x.market == mkt]
            if grp:
                sleeves[f"PG_{mkt}"] = (mkt, grp)
        return sleeves, settings

    settings = PipelineSettings(
        us_capital_usd=100_000.0,
        gold_capital_usd=100_000.0,
        risk_per_trade_pct=1.0,
        set_risk_per_trade_pct=1.0,
        us_risk_per_trade_pct=1.0,
        crypto_risk_per_trade_pct=0.5,
        gold_risk_per_trade_pct=1.0,
        max_position_pct=20.0,
        max_portfolio_risk_pct=6.0,
        us_commission_pct=0.05,
        gold_commission_pct=0.05,
        slippage_bps_us=5,
        slippage_bps_gold=5,
    )
    tickers = tuple(s.strip().upper() for s in custom_symbols) if custom_symbols else DEFAULT_ETF20Y_UNIVERSE

    loaded: dict[str, SymbolBacktestInput] = {}
    for idx, sym in enumerate(tickers):
        if universe == "sample":
            bars = _generate_synthetic_multicycle_bars(sym, years=16, seed_offset=idx * 37)
        else:
            cache_file = cache_dir / f"{sym}.csv"
            if cache_file.exists() and not refresh_cache:
                bars = _load_bars_csv(cache_file)
            else:
                bars, _ = fetch_ohlcv_yfinance(
                    sym,
                    "US",
                    period="max",
                    preheat_bars=MAX_RESEARCH_BARS,
                )
                bars = [b for b in bars if b.time >= start_date]
                if bars:
                    _save_bars_csv(cache_file, bars)
            bars = [b for b in bars if b.time >= start_date]

        if len(bars) >= max(min_bars, MIN_PREHEAT_BARS + 20):
            loaded[sym] = SymbolBacktestInput(
                symbol=sym,
                market="US",
                bars=bars,
                actions=[],
                qty_step=0.0001,
            )

    if custom_symbols:
        return {"CUSTOM_ETF": ("US", list(loaded.values()))}, settings

    sleeves = {}
    if loaded:
        sleeves["ALL_12_ETF"] = ("US", list(loaded.values()))
    us_eq = [loaded[s] for s in ("SPY", "QQQ", "IWM") + US_SECTOR_ETFS if s in loaded]
    if us_eq:
        sleeves["US_EQUITY_ETF"] = ("US", us_eq)
    if "GLD" in loaded:
        sleeves["GOLD_GLD"] = ("GOLD", [SymbolBacktestInput("GLD", "GOLD", loaded["GLD"].bars, [], qty_step=0.01)])
    if "THD" in loaded:
        sleeves["THAILAND_THD"] = ("US", [loaded["THD"]])
    return sleeves, settings


# ==============================================================================
# Full Multi-Cycle Validation Runner & Markdown/CSV/JSON Reporters
# ==============================================================================


def run_longterm_validation(
    sleeves: dict[str, tuple[MarketCode, list[SymbolBacktestInput]]],
    settings: PipelineSettings,
    *,
    warmup_bars: int = MIN_PREHEAT_BARS,
    n_bootstrap: int = 10_000,
    block_size: int = 5,
    horizon_years: float = 10.0,
    holdout_pct: float = 0.25,
    atr_grid: Sequence[float] = DEFAULT_ATR_GRID,
    fill_mode: FillMode = "t1_open",
    cash_yield_pct: float = 0.0,
    apply_blackout: bool = False,
    seed: int = 42,
) -> dict[str, Any]:
    """Execute all 4 Phase 5.3 validation modules across all loaded sleeves."""
    trial_ledger: list[TrialRecord] = []
    benchmark_rows: list[dict[str, Any]] = []
    mc_results: list[BlockBootstrapResult] = []
    wfa_reports: list[WFAReport] = []
    atr_rows: list[ATRSensitivityRow] = []
    crisis_rows: list[CrisisPeriodRow] = []
    primary_sims_for_dsr: list[tuple[str, VariantCode, SimulationOutput]] = []

    min_bars = max(MIN_PREHEAT_BARS, warmup_bars + 2)
    for sleeve_name, (market, inputs) in sleeves.items():
        valid_inputs = [inp for inp in inputs if len(inp.bars) >= min_bars]
        if not valid_inputs:
            continue
        mkt_role_cfg = settings.role_config_for_market(market)
        mkt_risk_pct = settings.risk_per_trade_pct_for_market(market)
        timelines = {
            inp.symbol: _prepare_symbol_timeline(inp, mkt_role_cfg, settings.div_config)
            for inp in valid_inputs
        }
        sim_by_label: dict[str, SimulationOutput] = {}
        variant_sims: dict[VariantCode, SimulationOutput] = {}

        for var in ("A", "B", "C", "D"):
            sim = simulate_window_with_equity(
                market,
                timelines,
                var,
                settings,
                warmup_bars=warmup_bars,
                apply_blackout=apply_blackout,
                fill_mode=fill_mode,
                cash_yield_pct=cash_yield_pct,
            )
            variant_sims[var] = sim
            sim_by_label[f"Mode {var}"] = sim
            primary_sims_for_dsr.append((sleeve_name, var, sim))

            m = sim.metrics
            trial_ledger.append(
                TrialRecord(
                    trial_id=len(trial_ledger) + 1,
                    sleeve=sleeve_name,
                    variant=var,
                    atr_stop_multiplier=mkt_role_cfg.atr_multiplier,
                    fill_mode=fill_mode,
                    n_obs=max(0, m.n_days - 1),
                    years=m.years,
                    daily_sharpe=m.daily_sharpe,
                    ann_sharpe=m.ann_sharpe,
                    skewness=m.skewness,
                    pearson_kurtosis=m.pearson_kurtosis,
                    cagr_pct=m.cagr_pct,
                    max_drawdown_pct=m.max_drawdown_pct,
                    calmar_ratio=m.calmar_ratio,
                    trades=m.trades,
                )
            )
            benchmark_rows.append({"sleeve": sleeve_name, "kind": "STRATEGY", **asdict(m)})

            # Module 1: Block Bootstrap Monte Carlo
            mc_results.append(
                run_block_bootstrap_mc(
                    sim.trades,
                    sleeve=sleeve_name,
                    variant=var,
                    span_years=m.years,
                    risk_per_trade_pct=mkt_risk_pct,
                    n_paths=n_bootstrap,
                    block_size=block_size,
                    horizon_years=horizon_years,
                    seed=seed + len(mc_results),
                )
            )

        # Module 4: Benchmarks (Buy-and-Hold & 10-Month SMA)
        bh_sim = simulate_buy_and_hold(
            market, valid_inputs, settings, warmup_bars=warmup_bars, risk_free_pct=cash_yield_pct
        )
        sma_sim = simulate_10m_sma(
            market, valid_inputs, settings, warmup_bars=warmup_bars, cash_yield_pct=cash_yield_pct
        )
        sim_by_label["Buy & Hold"] = bh_sim
        sim_by_label["10M SMA"] = sma_sim
        benchmark_rows.append({"sleeve": sleeve_name, "kind": "BENCHMARK", **asdict(bh_sim.metrics)})
        benchmark_rows.append({"sleeve": sleeve_name, "kind": "BENCHMARK", **asdict(sma_sim.metrics)})

        # Crisis Regime Breakdown
        crisis_rows.extend(evaluate_crisis_regimes(sleeve_name, sim_by_label))

        # Module 3A: Rolling & Anchored Walk-Forward Analysis + 25% Holdout
        wfa_rolling = run_walk_forward(
            sleeve=sleeve_name,
            market=market,
            timelines=timelines,
            settings=settings,
            scheme="ROLLING",
            warmup_bars=warmup_bars,
            holdout_pct=holdout_pct,
            apply_blackout=apply_blackout,
            fill_mode=fill_mode,
            cash_yield_pct=cash_yield_pct,
        )
        wfa_anchored = run_walk_forward(
            sleeve=sleeve_name,
            market=market,
            timelines=timelines,
            settings=settings,
            scheme="ANCHORED",
            warmup_bars=warmup_bars,
            holdout_pct=holdout_pct,
            apply_blackout=apply_blackout,
            fill_mode=fill_mode,
            cash_yield_pct=cash_yield_pct,
        )
        wfa_reports.extend([wfa_rolling, wfa_anchored])

        # Module 3B: 1D ATR Stop Sensitivity Plateau on sleeve's best pre-selected / default variant
        focus_var: VariantCode = (
            "C" if sleeve_name in ("US_EQUITY_ETF", "PG_US") else ("A" if sleeve_name == "PG_CRYPTO" else "B")
        )
        atr_rows.extend(
            run_atr_sensitivity_plateau(
                sleeve=sleeve_name,
                market=market,
                inputs=valid_inputs,
                variant=focus_var,
                settings=settings,
                atr_grid=atr_grid,
                warmup_bars=warmup_bars,
                apply_blackout=apply_blackout,
                fill_mode=fill_mode,
                cash_yield_pct=cash_yield_pct,
                trial_ledger=trial_ledger,
            )
        )

    # Module 2: Compute DSR across the full Trial Ledger (honest multiple-testing penalty!)
    all_daily_srs = np.array([tr.daily_sharpe for tr in trial_ledger], dtype=np.float64)
    sr_var = float(np.var(all_daily_srs, ddof=1)) if len(all_daily_srs) > 1 else 0.0
    n_eff_total = len(trial_ledger)
    dsr_results: list[DSRResult] = []
    for sleeve_name, var, sim in primary_sims_for_dsr:
        m = sim.metrics
        dsr_results.append(
            compute_dsr(
                sleeve=sleeve_name,
                variant=var,
                daily_sharpe=m.daily_sharpe,
                n_obs=max(0, m.n_days - 1),
                years=m.years,
                skewness=m.skewness,
                pearson_kurtosis=m.pearson_kurtosis,
                sr_variance=sr_var,
                n_eff=n_eff_total,
            )
        )

    return {
        "config": {
            "warmup_bars": warmup_bars,
            "n_bootstrap": n_bootstrap,
            "block_size": block_size,
            "horizon_years": horizon_years,
            "holdout_pct": holdout_pct,
            "atr_grid": list(atr_grid),
            "fill_mode": fill_mode,
            "cash_yield_pct": cash_yield_pct,
            "risk_per_trade_pct": settings.risk_per_trade_pct,
            "max_portfolio_risk_pct": settings.max_portfolio_risk_pct,
            "total_trials_logged": n_eff_total,
        },
        "benchmarks": benchmark_rows,
        "monte_carlo": [asdict(x) for x in mc_results],
        "dsr": [asdict(x) for x in dsr_results],
        "wfa": [asdict(x) for x in wfa_reports],
        "atr_sensitivity": [asdict(x) for x in atr_rows],
        "crisis_regimes": [asdict(x) for x in crisis_rows],
        "trial_ledger": [asdict(x) for x in trial_ledger],
    }


def format_validation_markdown(report: dict[str, Any]) -> str:
    """Render all 4 Phase 5.3 validation modules as a clean Markdown report."""
    cfg = report["config"]
    lines = [
        "# Phase 5.3 Multi-Cycle Long-Term Validation Report",
        f"- **Fill Mode:** `{cfg['fill_mode']}` | **Risk/Trade:** `{cfg['risk_per_trade_pct']:.2f}%` | "
        f"**Max Heat:** `{cfg['max_portfolio_risk_pct']:.1f}%` | **Cash Yield / Rf:** `{cfg['cash_yield_pct']:.2f}%/yr`",
        f"- **Bootstrap:** `{cfg['n_bootstrap']:,}` paths (`block_size={cfg['block_size']}`, `horizon={cfg['horizon_years']:.0f}y`) | "
        f"**Untouched Holdout:** `{cfg['holdout_pct']*100:.0f}%` | **Trial Ledger N_eff:** `{cfg['total_trials_logged']}`",
        "",
        "## 1. Benchmark Comparison (CDC Mode A/B/C/D vs Buy-and-Hold & 10M SMA)",
        "| Sleeve | Strategy | Span | Trades | Net CAGR% | MaxDD% | MaxUW (Mo) | Calmar | Sortino | AnnSR | Ulcer | TiM% |",
        "| :--- | :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for r in report["benchmarks"]:
        span = f"{r['start_date'][:4]}–{r['end_date'][:4]} ({r['years']:.1f}y)" if r["start_date"] else "—"
        lines.append(
            f"| {r['sleeve']} | {r['label']} | {span} | {r['trades']} | {r['cagr_pct']:+.2f}% | "
            f"-{r['max_drawdown_pct']:.2f}% | {r['max_underwater_months']:.1f} | {r['calmar_ratio']:.3f} | "
            f"{r['sortino_ratio']:.2f} | {r['ann_sharpe']:.2f} | {r['ulcer_index']:.2f} | {r['time_in_market_pct']:.1f}% |"
        )

    lines.extend([
        "",
        "## 2. Block Bootstrap Monte Carlo (10-Year Forward Risk Envelope)",
        "| Sleeve | Mode | Src/10y Trades | med CAGR% | p5 CAGR% | med DD% | p95 DD% | p99 DD% | P(DD>=30%) | p95 Streak | med/p95 UW (Mo) |",
        "| :--- | :---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |",
    ])
    for m in report["monte_carlo"]:
        lines.append(
            f"| {m['sleeve']} | {m['variant']} | {m['source_trades']}/{m['horizon_trades']} | "
            f"{m['med_cagr_pct']:+.2f}% | {m['p5_cagr_pct']:+.2f}% | {m['med_max_dd_pct']:.1f}% | "
            f"{m['p95_max_dd_pct']:.1f}% | {m['p99_max_dd_pct']:.1f}% | {m['prob_dd_ge_30_pct']:.1f}% | "
            f"{m['p95_losing_streak']} | {m['med_underwater_months']:.1f} / {m['p95_underwater_months']:.1f} |"
        )

    lines.extend([
        "",
        "## 3. Deflated Sharpe Ratio (DSR) & MinBTL Guard (Native Daily Frequency, Pearson Kurtosis)",
        "| Sleeve | Mode | Years | Daily SR | Ann SR | Skew | Kurt | SR0 (Daily) | DSR | Verdict | MinBTL (SR=0.75) |",
        "| :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |",
    ])
    for d in report["dsr"]:
        warn = " (!)" if d["min_btl_warning"] else ""
        lines.append(
            f"| {d['sleeve']} | {d['variant']} | {d['years']:.1f} | {d['daily_sharpe']:+.4f} | "
            f"{d['ann_sharpe']:+.2f} | {d['skewness']:+.2f} | {d['pearson_kurtosis']:.2f} | "
            f"{d['sr_benchmark_daily']:+.4f} | {d['dsr']:.4f} | {d['verdict']} | {d['min_btl_sr075_years']:.1f}y{warn} |"
        )

    lines.extend([
        "",
        "## 4. Walk-Forward Analysis (Rolling & Anchored) + Untouched Final Holdout",
        "| Sleeve | Scheme | Folds | Mode Stability | Consensus | OOS CAGR% | OOS MaxDD% | OOS Calmar | Holdout Span | Holdout CAGR% | Holdout DD% |",
        "| :--- | :---: | ---: | :--- | :---: | ---: | ---: | ---: | :---: | ---: | ---: |",
    ])
    for w in report["wfa"]:
        stab = ", ".join(f"{k}:{v}" for k, v in sorted(w["mode_counts"].items())) or "—"
        ho_span = f"{w['holdout_start'][:4]}–{w['holdout_end'][:4]}" if w["holdout_start"] else "—"
        lines.append(
            f"| {w['sleeve']} | {w['scheme']} | {len(w['folds'])} | {stab} | {w['consensus_variant']} | "
            f"{w['stitched_oos_cagr_pct']:+.2f}% | -{w['stitched_oos_max_dd_pct']:.2f}% | "
            f"{w['stitched_oos_calmar']:.3f} | {ho_span} | {w['holdout_cagr_pct']:+.2f}% | -{w['holdout_max_dd_pct']:.2f}% |"
        )

    lines.extend([
        "",
        "## 5. 1D ATR Stop Multiplier Sensitivity Plateau",
        "| Sleeve | Mode | ATR Stop (x) | Caution (x) | Trades | Win% | Exp(R) | CAGR% | MaxDD% | Calmar | Plateau Status |",
        "| :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |",
    ])
    for a in report["atr_sensitivity"]:
        lines.append(
            f"| {a['sleeve']} | {a['variant']} | {a['atr_stop_multiplier']:.1f}x | {a['atr_caution_multiplier']:.2f}x | "
            f"{a['trades']} | {a['win_rate_pct']:.1f}% | {a['expectancy_r']:+.3f}R | {a['cagr_pct']:+.2f}% | "
            f"-{a['max_drawdown_pct']:.2f}% | {a['calmar_ratio']:.3f} | {a['plateau_status']} |"
        )

    if report["crisis_regimes"]:
        lines.extend([
            "",
            "## 6. Historical Crisis Stress Regimes (2008 GFC / 2011–2015 Gold Bear / 2020 / 2022)",
            "| Sleeve | Crisis Window | Days | Strategy | Net Return% | MaxDD% |",
            "| :--- | :--- | ---: | :--- | ---: | ---: |",
        ])
        for c in report["crisis_regimes"]:
            lines.append(
                f"| {c['sleeve']} | {c['crisis_name']} | {c['overlap_days']} | {c['strategy_label']} | "
                f"{c['net_return_pct']:+.2f}% | -{c['max_drawdown_pct']:.2f}% |"
            )

    lines.append("")
    return "\n".join(lines)


def export_summary_csv(path: Path, report: dict[str, Any]) -> None:
    """Save combined Benchmark + Strategy summary rows to CSV."""
    rows = report.get("benchmarks", [])
    if not rows:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    fieldnames = list(rows[0].keys())
    with path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        for r in rows:
            writer.writerow(r)


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Phase 5.3 Multi-Cycle Long-Term Validation (Block Bootstrap MC + DSR + WFA + Benchmarks)"
    )
    parser.add_argument("--universe", choices=("etf20y", "postgres", "sample"), default="etf20y")
    parser.add_argument("--symbols", nargs="*", default=None, help="Optional custom ETF/symbol list")
    parser.add_argument("--cache-dir", default="data/research_universe")
    parser.add_argument("--start-date", default="2005-01-01")
    parser.add_argument("--refresh-cache", action="store_true")
    parser.add_argument("--warmup-bars", type=int, default=MIN_PREHEAT_BARS)
    parser.add_argument("--bootstrap", type=int, default=10_000, help="Block Bootstrap Monte Carlo paths")
    parser.add_argument("--block-size", type=int, default=5, help="Contiguous trade block size")
    parser.add_argument("--horizon-years", type=float, default=10.0, help="Forward horizon in years")
    parser.add_argument("--holdout-pct", type=float, default=0.25, help="Untouched final holdout fraction")
    parser.add_argument(
        "--atr-grid",
        type=float,
        nargs="+",
        default=list(DEFAULT_ATR_GRID),
        help="1D ATR stop multiplier sensitivity grid (e.g. 1.5 2.0 2.5 3.0)",
    )
    parser.add_argument("--fill-mode", choices=("t1_open", "eod_close"), default="t1_open")
    parser.add_argument("--cash-yield-pct", type=float, default=0.0, help="Annual %% yield on idle cash")
    parser.add_argument("--apply-blackout", action="store_true")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--md-out", default=None, help="Save Markdown report path")
    parser.add_argument("--json-out", default=None, help="Save full JSON report path")
    parser.add_argument("--csv-out", default=None, help="Save summary CSV path")
    args = parser.parse_args(argv)

    try:
        sleeves, settings = load_research_sleeves(
            universe=args.universe,
            cache_dir=Path(args.cache_dir),
            start_date=args.start_date,
            refresh_cache=args.refresh_cache,
            custom_symbols=args.symbols,
            warmup_bars=args.warmup_bars,
        )
        if not sleeves:
            print("[WARN] No symbols loaded for validation.")
            return 0

        report = run_longterm_validation(
            sleeves,
            settings,
            warmup_bars=args.warmup_bars,
            n_bootstrap=args.bootstrap,
            block_size=args.block_size,
            horizon_years=args.horizon_years,
            holdout_pct=args.holdout_pct,
            atr_grid=args.atr_grid,
            fill_mode=args.fill_mode,
            cash_yield_pct=args.cash_yield_pct,
            apply_blackout=args.apply_blackout,
            seed=args.seed,
        )
        md = format_validation_markdown(report)
        print(md)

        if args.md_out:
            p = Path(args.md_out)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(md, encoding="utf-8")
            print(f"[Saved] Markdown report -> {p}")
        if args.json_out:
            p = Path(args.json_out)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(json.dumps(report, indent=2), encoding="utf-8")
            print(f"[Saved] JSON report -> {p}")
        if args.csv_out:
            p = Path(args.csv_out)
            export_summary_csv(p, report)
            print(f"[Saved] Summary CSV -> {p}")
    except Exception as exc:
        print(f"[FATAL] {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())