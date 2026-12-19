"""Offline Phase 1 A/B Backtest (Phase 5.2 Parity Upgrade & PF/ExpR Audit).

Compares 4 isolated variants on identical post-warmup windows per market:
- A: CDC ActionZone V3 + Wilder RSI Divergence baseline
- B: Baseline + Weekly Stage (EMA 30W) veto & size multiplier
- C: Baseline + Regime Gate (CHOP 14 / ER 20)
- D: Baseline + Weekly Stage + Regime Gate

Phase 5.2 Parity Upgrades:
- Full execution parity with `engine/paper_trader.py`:
  * Default `--fill-mode t1_open` (T+1 Open fills + intraday `adj_low <= stop` with gap-down `min(adj_open, stop)`)
  * Optional `--fill-mode eod_close` to measure Reality Delta vs EOD Close fills
  * Board Lot / Qty Step flooring via shared `get_qty_step()` & `floor_to_step()`
  * Portfolio Open Heat Cap (`max_portfolio_risk_pct`, default 6.0%) with scale-down to Remaining Heat
- PF vs Expectancy(R) Diagnostic Audit:
  * Computes Dollar PF, Unweighted R-PF, AvgW(R), AvgL(R), Median(R), Time-in-Market%
  * `--export-trades <path.csv|.json>` outputs full Trade-by-Trade Ledger

Defaults to reading synced 5-year history from PostgreSQL (`--source postgres`).
"""

from __future__ import annotations

import argparse
import csv
from dataclasses import asdict, dataclass
import json
import math
from pathlib import Path
import statistics
import sys
from typing import Any, Literal, Optional, Sequence

from .divergence import DivergenceConfig, detect_non_repainting_divergences
from .indicators import MIN_PREHEAT_BARS, PHASE1_MAX_HISTORY_BARS, OHLCVBar, compute_indicators
from .market_rules import (
    CRYPTO_TICK_SIZE,
    CorporateActionEvent,
    MarketCode,
    evaluate_entry_blackout,
)
from .paper_trader import (
    compute_open_portfolio_heat,
    compute_position_qty_with_heat,
    compute_remaining_portfolio_heat,
    get_qty_step,
)
from .regime import compute_regime_series
from .run_pipeline import (
    DEFAULT_WATCHLIST,
    PipelineSettings,
    WatchlistSymbol,
    _generate_sample_bars,
    fetch_ohlcv_yfinance,
    get_postgres_conn,
    load_pg_active_symbols,
    load_pg_corporate_actions,
    load_pg_pipeline_settings,
)
from .stage_weekly import compute_weekly_stage_series
from .state_machine import RoleMachineConfig, run_role_based_state_machine

VariantCode = Literal["A", "B", "C", "D"]
FillMode = Literal["t1_open", "eod_close"]
ExitReason = Literal["EXIT_SIGNAL", "ATR_TRAILING_STOP"]
_LONG_ENTRY_TYPES = frozenset({"BUY_SIGNAL", "FIRST_GREEN_BUY", "RE_ENTRY"})

VARIANT_SPECS: dict[VariantCode, tuple[str, bool, bool]] = {
    "A": ("CDC Baseline", False, False),
    "B": ("+Weekly Stage", True, False),
    "C": ("+Regime Gate", False, True),
    "D": ("+Stage +Regime", True, True),
}


@dataclass(frozen=True, slots=True)
class SymbolBacktestInput:
    symbol: str
    market: MarketCode
    bars: list[OHLCVBar]
    actions: list[CorporateActionEvent]
    qty_step: Optional[float] = None


@dataclass(slots=True)
class _OpenPosition:
    entry_date: str
    entry_bar_idx: int
    entry_fill: float
    qty: float
    initial_stop: float
    stop: float
    initial_risk_amount: float
    entry_comm: float
    stage_size_mult: float = 1.0
    scaled_by_heat: bool = False
    caution_active: bool = False


@dataclass(frozen=True, slots=True)
class _PendingEntry:
    size_mult: float
    r_dist: float


@dataclass(frozen=True, slots=True)
class ClosedTradeRecord:
    market: MarketCode
    variant: VariantCode
    symbol: str
    entry_date: str
    exit_date: str
    holding_bars: int
    entry_fill: float
    exit_fill: float
    qty: float
    stage_size_mult: float
    scaled_by_heat: bool
    initial_stop: float
    final_stop: float
    initial_risk_amount: float
    entry_comm: float
    exit_comm: float
    realized_pnl: float
    r_multiple: float
    exit_reason: ExitReason


@dataclass(frozen=True, slots=True)
class VariantMetrics:
    market: MarketCode
    currency: Literal["THB", "USD"]
    variant: VariantCode
    label: str
    symbols_count: int
    trades: int
    open_positions: int
    win_rate_pct: float
    profit_factor: Optional[float]  # None when inf (wins > 0, losses == 0)
    expectancy_r: float
    net_return_pct: float
    max_drawdown_pct: float
    blocked_stage: int
    blocked_chop: int
    blocked_history: int
    blocked_blackout: int
    short_study_count: int
    # Phase 5.2 Parity & PF/ExpR Audit fields (defaults preserve backward compatibility)
    fill_mode: FillMode = "t1_open"
    r_profit_factor: Optional[float] = 0.0
    avg_win_r: float = 0.0
    avg_loss_r: float = 0.0
    median_r: float = 0.0
    time_in_market_pct: float = 0.0
    blocked_heat: int = 0
    scaled_by_heat: int = 0
    exits_by_stop: int = 0
    exits_by_signal: int = 0


def _prepare_symbol_timeline(
    inp: SymbolBacktestInput,
    role_cfg: RoleMachineConfig,
    div_cfg: DivergenceConfig,
) -> dict[str, Any]:
    min_floor = CRYPTO_TICK_SIZE if inp.market == "CRYPTO" else 0.01
    computed = compute_indicators(
        inp.bars,
        ema_fast_period=12,
        ema_slow_period=26,
        rsi_period=14,
        atr_period=14,
        atr_multiplier=role_cfg.atr_multiplier,
        min_stop_floor=min_floor,
    )
    divs = detect_non_repainting_divergences(computed, div_cfg)
    active_actions = () if inp.market in ("CRYPTO", "GOLD") else inp.actions
    snapshot = run_role_based_state_machine(
        computed,
        divs,
        role_cfg,
        market=inp.market,
        ex_dates={a.ex_date for a in active_actions},
    )
    regime = compute_regime_series(inp.bars)
    stage = compute_weekly_stage_series(inp.bars, inp.market)

    signals_by_date: dict[str, set[str]] = {}
    for sig in snapshot.signals_log:
        signals_by_date.setdefault(sig.trade_date, set()).add(sig.signal_type)

    bar_by_date = {b.time: (i, b) for i, b in enumerate(computed)}
    return {
        "computed": computed,
        "bar_by_date": bar_by_date,
        "regime_by_date": {r.time: r for r in regime},
        "stage_by_date": {s.time: s for s in stage},
        "signals_by_date": signals_by_date,
        "actions": active_actions,
        "qty_step": inp.qty_step,
    }


def _size_continuous_with_heat(
    *,
    equity: float,
    cash_balance: float,
    exec_price: float,
    stop_loss: float,
    risk_per_trade_pct: float,
    max_position_pct: float,
    stage_size_mult: float,
    commission_pct: float,
    remaining_heat: Optional[float],
) -> tuple[float, bool]:
    """Legacy continuous sizing helper (used only when `--no-qty-step` is requested)."""
    if equity <= 0.0 or cash_balance <= 0.0 or exec_price <= 0.0:
        return 0.0, False
    risk_per_unit = exec_price - stop_loss
    if risk_per_unit <= 0.0 or stage_size_mult <= 0.0:
        return 0.0, False

    base_risk_budget = equity * (risk_per_trade_pct / 100.0) * stage_size_mult
    eff_risk_budget = base_risk_budget
    scaled = False
    if remaining_heat is not None:
        if remaining_heat <= 0.0:
            return 0.0, True
        if remaining_heat < base_risk_budget - 1e-9:
            eff_risk_budget = remaining_heat
            scaled = True

    qty_by_risk = eff_risk_budget / risk_per_unit
    qty_by_cap = (equity * (max_position_pct / 100.0) * stage_size_mult) / exec_price
    qty_by_cash = cash_balance / (exec_price * (1.0 + commission_pct / 100.0))
    qty = min(qty_by_risk, qty_by_cap, qty_by_cash)
    if qty <= 0.0 or not math.isfinite(qty):
        return 0.0, scaled
    if scaled:
        unheated = min(base_risk_budget / risk_per_unit, qty_by_cap, qty_by_cash)
        scaled = qty < unheated - 1e-12
    return qty, scaled


def run_market_backtest_with_trades(
    market: MarketCode,
    inputs: Sequence[SymbolBacktestInput],
    variant: VariantCode,
    settings: PipelineSettings,
    *,
    warmup_bars: int = MIN_PREHEAT_BARS,
    apply_blackout: bool = False,
    fill_mode: FillMode = "t1_open",
    enforce_qty_step: bool = True,
    max_portfolio_risk_pct: Optional[float] = None,
) -> tuple[VariantMetrics, list[ClosedTradeRecord]]:
    """Simulate a single-market portfolio synchronously and return `(VariantMetrics, trades_log)`."""
    label, use_stage, use_regime = VARIANT_SPECS[variant]
    currency: Literal["THB", "USD"] = "THB" if market == "SET" else "USD"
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
    div_cfg = settings.div_config
    min_floor = CRYPTO_TICK_SIZE if market == "CRYPTO" else 0.01

    valid_inputs = [x for x in inputs if len(x.bars) >= max(MIN_PREHEAT_BARS, warmup_bars + 2)]
    if not valid_inputs or initial_capital <= 0.0:
        return (
            VariantMetrics(
                market=market,
                currency=currency,
                variant=variant,
                label=label,
                symbols_count=len(valid_inputs),
                trades=0,
                open_positions=0,
                win_rate_pct=0.0,
                profit_factor=0.0,
                expectancy_r=0.0,
                net_return_pct=0.0,
                max_drawdown_pct=0.0,
                blocked_stage=0,
                blocked_chop=0,
                blocked_history=0,
                blocked_blackout=0,
                short_study_count=0,
                fill_mode=fill_mode,
            ),
            [],
        )

    timelines = {
        inp.symbol: _prepare_symbol_timeline(inp, role_cfg, div_cfg) for inp in valid_inputs
    }
    all_dates = sorted({b.time for inp in valid_inputs for b in inp.bars})

    cash = initial_capital
    peak_equity = initial_capital
    max_dd_pct = 0.0
    positions: dict[str, _OpenPosition] = {}
    pending_entries: dict[str, _PendingEntry] = {}
    pending_exits: set[str] = set()
    last_close: dict[str, float] = {}

    trades_log: list[ClosedTradeRecord] = []
    blocked_stage = 0
    blocked_chop = 0
    blocked_history = 0
    blocked_blackout = 0
    blocked_heat = 0
    scaled_by_heat_count = 0
    short_study_count = 0
    post_warmup_days = 0
    days_with_open_pos = 0

    for _, tl in timelines.items():
        for i, b in enumerate(tl["computed"]):
            if i >= warmup_bars and "EXIT_SIGNAL" in tl["signals_by_date"].get(b.time, ()):
                short_study_count += 1

    def _record_close(
        *,
        sym: str,
        pos: _OpenPosition,
        exit_date: str,
        exit_bar_idx: int,
        raw_exit_price: float,
        exit_reason: ExitReason,
    ) -> None:
        nonlocal cash
        exit_fill = max(min_floor, raw_exit_price * (1.0 - slip_rate))
        exit_comm = pos.qty * exit_fill * comm_rate
        cash += pos.qty * exit_fill - exit_comm
        net_pnl = (exit_fill - pos.entry_fill) * pos.qty - pos.entry_comm - exit_comm
        r_mult = net_pnl / pos.initial_risk_amount if pos.initial_risk_amount > 0 else 0.0
        trades_log.append(
            ClosedTradeRecord(
                market=market,
                variant=variant,
                symbol=sym,
                entry_date=pos.entry_date,
                exit_date=exit_date,
                holding_bars=max(0, exit_bar_idx - pos.entry_bar_idx),
                entry_fill=round(pos.entry_fill, 8),
                exit_fill=round(exit_fill, 8),
                qty=round(pos.qty, 8),
                stage_size_mult=round(pos.stage_size_mult, 4),
                scaled_by_heat=pos.scaled_by_heat,
                initial_stop=round(pos.initial_stop, 8),
                final_stop=round(pos.stop, 8),
                initial_risk_amount=round(pos.initial_risk_amount, 4),
                entry_comm=round(pos.entry_comm, 4),
                exit_comm=round(exit_comm, 4),
                realized_pnl=round(net_pnl, 4),
                r_multiple=round(r_mult, 4),
                exit_reason=exit_reason,
            )
        )

    def _try_open_position(
        *,
        sym: str,
        d: str,
        bar_idx: int,
        bar: Any,
        raw_ref_price: float,
        adj_entry_base: float,
        size_mult: float,
        r_dist: float,
        db_qty_step: Optional[float],
    ) -> None:
        nonlocal cash, blocked_heat, scaled_by_heat_count
        if sym in positions or cash <= 0.0:
            return
        entry_fill = max(min_floor, adj_entry_base * (1.0 + slip_rate))
        stop = max(min_floor, entry_fill - r_dist)
        risk_per_unit = entry_fill - stop
        if risk_per_unit <= 0.0:
            return

        cur_equity = cash + sum(
            p.qty * last_close.get(s, p.entry_fill) for s, p in positions.items()
        )
        open_heat = compute_open_portfolio_heat(
            [(p.entry_fill, p.stop, p.qty) for p in positions.values()]
        )
        remaining_heat = compute_remaining_portfolio_heat(cur_equity, max_heat_pct, open_heat)
        if remaining_heat <= 0.0:
            blocked_heat += 1
            return

        if enforce_qty_step:
            qty_step = get_qty_step(
                raw_ref_price,
                market,
                round_set_lot=settings.round_set_lot,
                db_qty_step=db_qty_step,
            )
            qty, scaled = compute_position_qty_with_heat(
                equity=cur_equity,
                cash_balance=cash,
                exec_price=entry_fill,
                stop_loss=stop,
                risk_per_trade_pct=mkt_risk_pct,
                max_position_pct=settings.max_position_pct,
                stage_size_mult=size_mult,
                commission_pct=comm_pct,
                qty_step=qty_step,
                remaining_heat=remaining_heat,
            )
        else:
            qty, scaled = _size_continuous_with_heat(
                equity=cur_equity,
                cash_balance=cash,
                exec_price=entry_fill,
                stop_loss=stop,
                risk_per_trade_pct=mkt_risk_pct,
                max_position_pct=settings.max_position_pct,
                stage_size_mult=size_mult,
                commission_pct=comm_pct,
                remaining_heat=remaining_heat,
            )

        if qty <= 0.0 or not math.isfinite(qty):
            if scaled:
                blocked_heat += 1
            return

        entry_comm = qty * entry_fill * comm_rate
        total_cost = qty * entry_fill + entry_comm
        if total_cost > cash + 1e-9:
            return
        cash -= total_cost
        if scaled:
            scaled_by_heat_count += 1
        positions[sym] = _OpenPosition(
            entry_date=d,
            entry_bar_idx=bar_idx,
            entry_fill=entry_fill,
            qty=qty,
            initial_stop=stop,
            stop=stop,
            initial_risk_amount=qty * risk_per_unit,
            entry_comm=entry_comm,
            stage_size_mult=size_mult,
            scaled_by_heat=scaled,
        )

    def _evaluate_entry_gates(sym: str, tl: dict[str, Any], d: str) -> Optional[float]:
        nonlocal blocked_blackout, blocked_history, blocked_stage, blocked_chop
        r_pt = tl["regime_by_date"].get(d)
        s_pt = tl["stage_by_date"].get(d)

        if apply_blackout:
            if evaluate_entry_blackout(d, tl["actions"], market) is not None:
                blocked_blackout += 1
                return None

        size_mult = 1.0
        if use_stage:
            if s_pt is None or s_pt.stage_size_mult_long is None:
                blocked_history += 1
                return None
            if s_pt.stage_size_mult_long <= 0.0:
                blocked_stage += 1
                return None
            size_mult = s_pt.stage_size_mult_long

        if use_regime:
            if r_pt is None or r_pt.regime_label is None:
                blocked_history += 1
                return None
            if r_pt.regime_label == "CHOP":
                blocked_chop += 1
                return None

        return size_mult

    for d in all_dates:
        exited_today: set[str] = set()
        any_post_warmup = False

        if fill_mode == "t1_open":
            # 1. Execute queued exits at T+1 Open
            for sym in sorted(list(pending_exits)):
                entry_info = timelines[sym]["bar_by_date"].get(d)
                if entry_info is None:
                    continue
                pending_exits.remove(sym)
                pos = positions.pop(sym, None)
                if pos is None:
                    continue
                bar_idx, bar = entry_info
                _record_close(
                    sym=sym,
                    pos=pos,
                    exit_date=d,
                    exit_bar_idx=bar_idx,
                    raw_exit_price=bar.adj_open,
                    exit_reason="EXIT_SIGNAL",
                )
                exited_today.add(sym)

            # 2. Execute queued entries at T+1 Open (deterministic alphabetical order)
            for sym in sorted(list(pending_entries.keys())):
                entry_info = timelines[sym]["bar_by_date"].get(d)
                if entry_info is None:
                    continue
                pe = pending_entries.pop(sym)
                bar_idx, bar = entry_info
                _try_open_position(
                    sym=sym,
                    d=d,
                    bar_idx=bar_idx,
                    bar=bar,
                    raw_ref_price=bar.open,
                    adj_entry_base=bar.adj_open,
                    size_mult=pe.size_mult,
                    r_dist=pe.r_dist,
                    db_qty_step=timelines[sym]["qty_step"],
                )

            # 3. Intraday stop-loss check (conservative gap-down handling)
            for sym in sorted(list(positions.keys())):
                entry_info = timelines[sym]["bar_by_date"].get(d)
                if entry_info is None:
                    continue
                bar_idx, bar = entry_info
                pos = positions[sym]
                if bar.adj_low <= pos.stop:
                    positions.pop(sym)
                    pending_exits.discard(sym)
                    raw_exit = min(bar.adj_open, pos.stop)
                    _record_close(
                        sym=sym,
                        pos=pos,
                        exit_date=d,
                        exit_bar_idx=bar_idx,
                        raw_exit_price=raw_exit,
                        exit_reason="ATR_TRAILING_STOP",
                    )
                    exited_today.add(sym)

            # 4. Update close prices, trailing stops, and queue next-bar signals
            for sym in sorted(timelines.keys()):
                tl = timelines[sym]
                entry_info = tl["bar_by_date"].get(d)
                if entry_info is None:
                    continue
                bar_idx, bar = entry_info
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
                            pos.caution_active = True
                        if bar.atr is not None and bar.atr > 0.0:
                            eff_mult = (
                                role_cfg.bear_caution_atr_multiplier
                                if pos.caution_active
                                else role_cfg.atr_multiplier
                            )
                            pos.stop = max(pos.stop, bar.adj_close - bar.atr * eff_mult)
                elif bar_idx >= warmup_bars and sym not in exited_today:
                    if sigs.intersection(_LONG_ENTRY_TYPES) and bar.atr is not None and bar.atr > 0.0:
                        size_mult = _evaluate_entry_gates(sym, tl, d)
                        if size_mult is not None:
                            pending_entries[sym] = _PendingEntry(
                                size_mult=size_mult,
                                r_dist=bar.atr * role_cfg.atr_multiplier,
                            )
        else:
            # `eod_close` mode (for Reality Delta comparison vs legacy EOD execution)
            # 1. Evaluate exits & trailing stops on close
            for sym in sorted(timelines.keys()):
                tl = timelines[sym]
                entry_info = tl["bar_by_date"].get(d)
                if entry_info is None:
                    continue
                bar_idx, bar = entry_info
                if bar_idx >= warmup_bars:
                    any_post_warmup = True
                last_close[sym] = bar.adj_close
                if sym not in positions:
                    continue
                pos = positions[sym]
                sigs = tl["signals_by_date"].get(d, frozenset())
                if "EXIT_SIGNAL" in sigs:
                    positions.pop(sym)
                    _record_close(
                        sym=sym,
                        pos=pos,
                        exit_date=d,
                        exit_bar_idx=bar_idx,
                        raw_exit_price=bar.adj_close,
                        exit_reason="EXIT_SIGNAL",
                    )
                    exited_today.add(sym)
                elif bar.adj_close <= pos.stop:
                    positions.pop(sym)
                    _record_close(
                        sym=sym,
                        pos=pos,
                        exit_date=d,
                        exit_bar_idx=bar_idx,
                        raw_exit_price=bar.adj_close,
                        exit_reason="ATR_TRAILING_STOP",
                    )
                    exited_today.add(sym)
                else:
                    if "BEAR_CAUTION" in sigs:
                        pos.caution_active = True
                    if bar.atr is not None and bar.atr > 0.0:
                        eff_mult = (
                            role_cfg.bear_caution_atr_multiplier
                            if pos.caution_active
                            else role_cfg.atr_multiplier
                        )
                        pos.stop = max(pos.stop, bar.adj_close - bar.atr * eff_mult)

            # 2. Evaluate new entries on close
            for sym in sorted(timelines.keys()):
                if sym in positions or sym in exited_today:
                    continue
                tl = timelines[sym]
                entry_info = tl["bar_by_date"].get(d)
                if entry_info is None:
                    continue
                bar_idx, bar = entry_info
                if bar_idx < warmup_bars:
                    continue
                sigs = tl["signals_by_date"].get(d, frozenset())
                if sigs.intersection(_LONG_ENTRY_TYPES) and bar.atr is not None and bar.atr > 0.0:
                    size_mult = _evaluate_entry_gates(sym, tl, d)
                    if size_mult is not None:
                        _try_open_position(
                            sym=sym,
                            d=d,
                            bar_idx=bar_idx,
                            bar=bar,
                            raw_ref_price=bar.close,
                            adj_entry_base=bar.adj_close,
                            size_mult=size_mult,
                            r_dist=bar.atr * role_cfg.atr_multiplier,
                            db_qty_step=tl["qty_step"],
                        )

        # 5. Mark-to-market daily equity, Time-in-Market & drawdown
        if any_post_warmup:
            post_warmup_days += 1
            if positions:
                days_with_open_pos += 1
        equity = cash + sum(p.qty * last_close.get(s, p.entry_fill) for s, p in positions.items())
        if equity > peak_equity:
            peak_equity = equity
        if peak_equity > 0.0:
            max_dd_pct = max(max_dd_pct, (peak_equity - equity) / peak_equity * 100.0)

    final_equity = cash + sum(
        p.qty * last_close.get(s, p.entry_fill) for s, p in positions.items()
    )
    closed_pnls = [t.realized_pnl for t in trades_log]
    closed_rs = [t.r_multiple for t in trades_log]
    n_trades = len(closed_pnls)

    wins = [x for x in closed_pnls if x > 0.0]
    losses = [x for x in closed_pnls if x < 0.0]
    win_rate = (len(wins) / n_trades * 100.0) if n_trades > 0 else 0.0
    gross_win = sum(wins)
    gross_loss = abs(sum(losses))
    if n_trades == 0:
        pf: Optional[float] = 0.0
    elif gross_loss == 0.0:
        pf = None if gross_win > 0.0 else 0.0
    else:
        pf = round(gross_win / gross_loss, 2)

    win_rs = [r for r in closed_rs if r > 0.0]
    loss_rs = [r for r in closed_rs if r < 0.0]
    sum_win_r = sum(win_rs)
    sum_loss_r = abs(sum(loss_rs))
    if n_trades == 0:
        r_pf: Optional[float] = 0.0
    elif sum_loss_r == 0.0:
        r_pf = None if sum_win_r > 0.0 else 0.0
    else:
        r_pf = round(sum_win_r / sum_loss_r, 2)

    avg_win_r = (sum(win_rs) / len(win_rs)) if win_rs else 0.0
    avg_loss_r = (abs(sum(loss_rs)) / len(loss_rs)) if loss_rs else 0.0
    median_r = statistics.median(closed_rs) if closed_rs else 0.0
    exp_r = (sum(closed_rs) / n_trades) if n_trades > 0 else 0.0
    net_ret = (final_equity / initial_capital - 1.0) * 100.0
    tim_pct = (days_with_open_pos / post_warmup_days * 100.0) if post_warmup_days > 0 else 0.0
    exits_by_stop = sum(1 for t in trades_log if t.exit_reason == "ATR_TRAILING_STOP")
    exits_by_signal = sum(1 for t in trades_log if t.exit_reason == "EXIT_SIGNAL")

    metrics = VariantMetrics(
        market=market,
        currency=currency,
        variant=variant,
        label=label,
        symbols_count=len(valid_inputs),
        trades=n_trades,
        open_positions=len(positions),
        win_rate_pct=round(win_rate, 2),
        profit_factor=pf,
        expectancy_r=round(exp_r, 3),
        net_return_pct=round(net_ret, 2),
        max_drawdown_pct=round(max_dd_pct, 2),
        blocked_stage=blocked_stage,
        blocked_chop=blocked_chop,
        blocked_history=blocked_history,
        blocked_blackout=blocked_blackout,
        short_study_count=short_study_count,
        fill_mode=fill_mode,
        r_profit_factor=r_pf,
        avg_win_r=round(avg_win_r, 3),
        avg_loss_r=round(avg_loss_r, 3),
        median_r=round(median_r, 3),
        time_in_market_pct=round(tim_pct, 1),
        blocked_heat=blocked_heat,
        scaled_by_heat=scaled_by_heat_count,
        exits_by_stop=exits_by_stop,
        exits_by_signal=exits_by_signal,
    )
    return metrics, trades_log


def run_market_backtest(
    market: MarketCode,
    inputs: Sequence[SymbolBacktestInput],
    variant: VariantCode,
    settings: PipelineSettings,
    *,
    warmup_bars: int = MIN_PREHEAT_BARS,
    apply_blackout: bool = False,
    fill_mode: FillMode = "t1_open",
    enforce_qty_step: bool = True,
    max_portfolio_risk_pct: Optional[float] = None,
) -> VariantMetrics:
    """Backward-compatible wrapper returning `VariantMetrics` directly."""
    metrics, _ = run_market_backtest_with_trades(
        market,
        inputs,
        variant,
        settings,
        warmup_bars=warmup_bars,
        apply_blackout=apply_blackout,
        fill_mode=fill_mode,
        enforce_qty_step=enforce_qty_step,
        max_portfolio_risk_pct=max_portfolio_risk_pct,
    )
    return metrics


def _infer_market(symbol: str) -> MarketCode:
    s = symbol.strip().upper()
    if s in ("GC=F", "MGC=F", "XAUUSD=X", "XAU=F"):
        return "GOLD"
    if s.endswith("-USD") or s.endswith("-USDT"):
        return "CRYPTO"
    if s.endswith(".BK"):
        return "SET"
    return "US"


def _load_bars_csv(path: Path) -> list[OHLCVBar]:
    bars: list[OHLCVBar] = []
    with path.open("r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            norm = {k.strip().lower(): (v.strip() if v is not None else "") for k, v in row.items() if k}
            d = norm.get("trade_date") or norm.get("date") or norm.get("time") or ""
            if len(d) < 10:
                continue
            d = d[:10]
            raw_o = float(norm.get("raw_open") or norm.get("open") or 0)
            raw_h = float(norm.get("raw_high") or norm.get("high") or 0)
            raw_l = float(norm.get("raw_low") or norm.get("low") or 0)
            raw_c = float(norm.get("raw_close") or norm.get("close") or 0)
            adj_c = float(norm.get("adj_close") or norm.get("adj close") or raw_c)
            vol = float(norm.get("volume") or 0)
            if raw_c <= 0.0 or adj_c <= 0.0:
                continue
            ratio = adj_c / raw_c
            bars.append(
                OHLCVBar(
                    time=d,
                    open=raw_o,
                    high=raw_h,
                    low=raw_l,
                    close=raw_c,
                    adj_open=raw_o * ratio,
                    adj_high=raw_h * ratio,
                    adj_low=raw_l * ratio,
                    adj_close=adj_c,
                    volume=max(0.0, vol),
                )
            )
    dedup = {b.time: b for b in bars}
    return [dedup[k] for k in sorted(dedup.keys())]


def _save_bars_csv(path: Path, bars: Sequence[OHLCVBar]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(["trade_date", "raw_open", "raw_high", "raw_low", "raw_close", "adj_close", "volume"])
        for b in bars:
            writer.writerow([b.time, b.open, b.high, b.low, b.close, b.adj_close, b.volume])


def export_trades_ledger(path: Path, trades: Sequence[ClosedTradeRecord]) -> None:
    """Export closed trade-by-trade ledger to CSV or JSON for PF vs Exp(R) auditing."""
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.suffix.lower() == ".json":
        path.write_text(
            json.dumps([asdict(t) for t in trades], indent=2),
            encoding="utf-8",
        )
        return

    fieldnames = [
        "market",
        "variant",
        "symbol",
        "entry_date",
        "exit_date",
        "holding_bars",
        "entry_fill",
        "exit_fill",
        "qty",
        "stage_size_mult",
        "scaled_by_heat",
        "initial_stop",
        "final_stop",
        "initial_risk_amount",
        "entry_comm",
        "exit_comm",
        "realized_pnl",
        "r_multiple",
        "exit_reason",
    ]
    with path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        for t in trades:
            writer.writerow(asdict(t))


def load_backtest_inputs(
    *,
    source: Literal["postgres", "yfinance", "csv", "sample"],
    market_filter: Literal["ALL", "SET", "US", "CRYPTO", "GOLD"],
    symbols_arg: Optional[Sequence[str]],
    csv_dir: Optional[Path],
    cache_dir: Optional[Path],
    bars_count: int,
) -> tuple[list[SymbolBacktestInput], PipelineSettings]:
    wanted = {s.strip().upper() for s in symbols_arg} if symbols_arg else None
    out: list[SymbolBacktestInput] = []

    if source == "postgres":
        conn = get_postgres_conn()
        try:
            with conn.cursor() as cur:
                settings = load_pg_pipeline_settings(cur)
                wl = load_pg_active_symbols(cur, None if market_filter == "ALL" else market_filter)
                for item in wl:
                    if not item.is_tradable:
                        continue
                    if wanted and item.symbol.upper() not in wanted:
                        continue
                    cur.execute(
                        """
                        SELECT trade_date, raw_open, raw_high, raw_low, raw_close, adj_close, volume
                        FROM daily_ohlcv
                        WHERE symbol = %s
                        ORDER BY trade_date ASC
                        """,
                        (item.symbol,),
                    )
                    bars: list[OHLCVBar] = []
                    for r in cur.fetchall():
                        d = r[0].isoformat() if hasattr(r[0], "isoformat") else str(r[0])
                        ro, rh, rl, rc, ac = float(r[1]), float(r[2]), float(r[3]), float(r[4]), float(r[5])
                        if rc <= 0.0 or ac <= 0.0:
                            continue
                        ratio = ac / rc
                        bars.append(
                            OHLCVBar(
                                time=d,
                                open=ro,
                                high=rh,
                                low=rl,
                                close=rc,
                                adj_open=ro * ratio,
                                adj_high=rh * ratio,
                                adj_low=rl * ratio,
                                adj_close=ac,
                                volume=float(r[6] or 0.0),
                            )
                        )
                    actions = () if item.market in ("CRYPTO", "GOLD") else load_pg_corporate_actions(cur, item.symbol)
                    out.append(
                        SymbolBacktestInput(
                            item.symbol, item.market, bars, list(actions), qty_step=item.qty_step
                        )
                    )
        finally:
            conn.close()
        return out, settings

    settings = PipelineSettings()
    if source == "csv":
        if csv_dir is None or not csv_dir.exists():
            raise RuntimeError("--csv-dir pointing to an existing folder is required for --source csv")
        for fp in sorted(csv_dir.glob("*.csv")):
            sym = fp.stem.upper()
            if wanted and sym not in wanted:
                continue
            mkt = _infer_market(sym)
            if market_filter != "ALL" and mkt != market_filter:
                continue
            out.append(SymbolBacktestInput(sym, mkt, _load_bars_csv(fp), []))
        return out, settings

    if wanted:
        wl_items = [
            WatchlistSymbol(s, _infer_market(s), "THB" if _infer_market(s) == "SET" else "USD", s)
            for s in sorted(wanted)
        ]
    else:
        wl_items = list(DEFAULT_WATCHLIST)

    for item in wl_items:
        if market_filter != "ALL" and item.market != market_filter:
            continue
        if source == "sample":
            bars, actions = _generate_sample_bars(item, preheat_bars=bars_count)
            out.append(SymbolBacktestInput(item.symbol, item.market, bars, actions, qty_step=item.qty_step))
        else:
            cache_file = (cache_dir / f"{item.symbol}.csv") if cache_dir else None
            if cache_file and cache_file.exists():
                out.append(
                    SymbolBacktestInput(item.symbol, item.market, _load_bars_csv(cache_file), [], qty_step=item.qty_step)
                )
            else:
                bars, actions = fetch_ohlcv_yfinance(item.symbol, item.market, period="5y", preheat_bars=bars_count)
                if cache_file and bars:
                    _save_bars_csv(cache_file, bars)
                out.append(SymbolBacktestInput(item.symbol, item.market, bars, actions, qty_step=item.qty_step))
    return out, settings


def format_pf_expectancy_audit(
    results: Sequence[VariantMetrics],
    trades_by_key: Optional[dict[tuple[MarketCode, VariantCode], list[ClosedTradeRecord]]] = None,
) -> str:
    """Format diagnostic breakdown reconciling Dollar PF vs Unweighted Expectancy(R)."""
    lines = [
        "=== Phase 5.2 PF vs Expectancy(R) & Portfolio Heat Audit ===",
        "| Mkt-Var | Trades | DollarPF | R-PF | AvgW(R) | AvgL(R) | Med(R) | Exp(R) | Stop/Sig | TiM%  | Heat(Blk/Scl) | Diagnosis |",
        "| ------- | -----: | -------: | ---: | ------: | ------: | -----: | -----: | -------: | ----: | ------------: | --------- |",
    ]
    for r in results:
        dpf_s = "inf" if r.profit_factor is None else f"{r.profit_factor:.2f}"
        rpf_s = "inf" if r.r_profit_factor is None else f"{r.r_profit_factor:.2f}"
        causes: list[str] = []
        if (
            r.profit_factor is not None
            and r.r_profit_factor is not None
            and abs(r.profit_factor - r.r_profit_factor) >= 0.25
        ):
            causes.append("Size/Stage-Weight Gap")
        if r.trades > 0 and r.avg_loss_r > 0.0 and r.avg_loss_r < 0.85:
            causes.append(f"EarlyExit(AvgL={r.avg_loss_r:.2f}R)")
        if trades_by_key is not None:
            tlist = trades_by_key.get((r.market, r.variant), [])
            if tlist:
                avg_fee_r = sum(
                    (t.entry_comm + t.exit_comm) / t.initial_risk_amount
                    for t in tlist
                    if t.initial_risk_amount > 0
                ) / len(tlist)
                if avg_fee_r >= 0.05:
                    causes.append(f"FeeDrag={avg_fee_r:.2f}R")
        diag = ", ".join(causes) if causes else "Aligned"
        lines.append(
            f"| {r.market}-{r.variant:<3} | {r.trades:>6} | {dpf_s:>8} | {rpf_s:>4} | "
            f"{r.avg_win_r:>7.3f} | {r.avg_loss_r:>7.3f} | {r.median_r:>+6.3f} | "
            f"{r.expectancy_r:>+6.3f} | {r.exits_by_stop:>3}/{r.exits_by_signal:<4} | "
            f"{r.time_in_market_pct:>5.1f} | {r.blocked_heat:>5}/{r.scaled_by_heat:<7} | {diag} |"
        )
    lines.append("")
    return "\n".join(lines)


def format_report(
    results: Sequence[VariantMetrics],
    settings: PipelineSettings,
    *,
    source: str,
    warmup_bars: int,
    apply_blackout: bool,
    fill_mode: FillMode = "t1_open",
    enforce_qty_step: bool = True,
    max_portfolio_risk_pct: Optional[float] = None,
    trades_by_key: Optional[dict[tuple[MarketCode, VariantCode], list[ClosedTradeRecord]]] = None,
) -> str:
    heat_pct = (
        max_portfolio_risk_pct
        if max_portfolio_risk_pct is not None
        else settings.max_portfolio_risk_pct
    )
    fill_desc = "T+1 Open + Intraday Stop (adj_*)" if fill_mode == "t1_open" else "EOD Close (adj_*)"
    lot_desc = "BoardLot/QtyStep ON" if enforce_qty_step else "Continuous Qty"
    lines = [
        f"Phase 1 A/B Backtest | source={source} | fill={fill_desc} | {lot_desc} | "
        f"MaxHeat={heat_pct:.1f}% | warmup={warmup_bars} | blackout={apply_blackout}",
        f"Comm (1-way): SET={settings.set_commission_pct:.3f}% | US={settings.us_commission_pct:.3f}% | "
        f"CRYPTO={settings.crypto_commission_pct:.3f}% | GOLD={settings.gold_commission_pct:.3f}%  |  "
        f"Slippage: {settings.slippage_bps_set}/{settings.slippage_bps_us}/{settings.slippage_bps_crypto}/{settings.slippage_bps_gold} bps",
        f"Risk/Trade: SET={settings.set_risk_per_trade_pct:.2f}% | US={settings.us_risk_per_trade_pct:.2f}% | "
        f"CRYPTO={settings.crypto_risk_per_trade_pct:.2f}% | GOLD={settings.gold_risk_per_trade_pct:.2f}%  |  "
        f"ATR Stop: {settings.set_atr_stop_multiplier:.2f}/{settings.us_atr_stop_multiplier:.2f}/"
        f"{settings.crypto_atr_stop_multiplier:.2f}/{settings.gold_atr_stop_multiplier:.2f}x",
        "",
    ]
    markets: list[MarketCode] = ["SET", "US", "CRYPTO", "GOLD"]
    for mkt in markets:
        group = [r for r in results if r.market == mkt]
        if not group:
            continue
        first = group[0]
        lines.append(
            f"=== {mkt} ({first.currency}, symbols={first.symbols_count}, "
            f"short_study_bars={first.short_study_count}) ==="
        )
        lines.append(
            "| Var | Label          | Trades | Open | Win%   | PF   | Exp(R) | NetRet% | MaxDD% | Blk(Stg/Chp/His/Blk) |"
        )
        lines.append(
            "| --- | -------------- | -----: | ---: | -----: | ---: | -----: | ------: | -----: | -------------------: |"
        )
        for r in group:
            pf_s = "inf" if r.profit_factor is None else f"{r.profit_factor:.2f}"
            blk = f"{r.blocked_stage}/{r.blocked_chop}/{r.blocked_history}/{r.blocked_blackout}"
            lines.append(
                f"| {r.variant:<3} | {r.label:<14} | {r.trades:>6} | {r.open_positions:>4} | "
                f"{r.win_rate_pct:>6.2f} | {pf_s:>4} | {r.expectancy_r:>+6.3f} | "
                f"{r.net_return_pct:>+7.2f} | {r.max_drawdown_pct:>6.2f} | {blk:>20} |"
            )
        lines.append("")
    lines.append(format_pf_expectancy_audit(results, trades_by_key))
    return "\n".join(lines)


def save_backtest_to_postgres(
    results: Sequence[VariantMetrics],
    settings: PipelineSettings,
    *,
    source: str,
    market_filter: str,
    warmup_bars: int,
    apply_blackout: bool,
) -> int:
    """Persist A/B/C/D backtest summary run and variant metrics to PostgreSQL."""
    if not results:
        return 0
    from psycopg2.extras import execute_values  # type: ignore[import-not-found]

    conn = get_postgres_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO backtest_runs (
                    source, market_filter, warmup_bars, apply_blackout,
                    set_commission_pct, us_commission_pct, crypto_commission_pct,
                    slippage_bps_set, slippage_bps_us, slippage_bps_crypto,
                    gold_commission_pct, slippage_bps_gold
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    source,
                    market_filter,
                    warmup_bars,
                    apply_blackout,
                    settings.set_commission_pct,
                    settings.us_commission_pct,
                    settings.crypto_commission_pct,
                    settings.slippage_bps_set,
                    settings.slippage_bps_us,
                    settings.slippage_bps_crypto,
                    settings.gold_commission_pct,
                    settings.slippage_bps_gold,
                ),
            )
            run_id = int(cur.fetchone()[0])

            rows = [
                (
                    run_id,
                    r.market,
                    r.currency,
                    r.variant,
                    r.label,
                    r.symbols_count,
                    r.trades,
                    r.open_positions,
                    r.win_rate_pct,
                    r.profit_factor,
                    r.expectancy_r,
                    r.net_return_pct,
                    r.max_drawdown_pct,
                    r.blocked_stage,
                    r.blocked_chop,
                    r.blocked_history,
                    r.blocked_blackout,
                    r.short_study_count,
                )
                for r in results
            ]
            execute_values(
                cur,
                """
                INSERT INTO backtest_results (
                    run_id, market, currency, variant, label,
                    symbols_count, trades, open_positions,
                    win_rate_pct, profit_factor, expectancy_r,
                    net_return_pct, max_drawdown_pct,
                    blocked_stage, blocked_chop, blocked_history,
                    blocked_blackout, short_study_count
                ) VALUES %s
                ON CONFLICT (run_id, market, variant) DO UPDATE SET
                    label = EXCLUDED.label,
                    symbols_count = EXCLUDED.symbols_count,
                    trades = EXCLUDED.trades,
                    open_positions = EXCLUDED.open_positions,
                    win_rate_pct = EXCLUDED.win_rate_pct,
                    profit_factor = EXCLUDED.profit_factor,
                    expectancy_r = EXCLUDED.expectancy_r,
                    net_return_pct = EXCLUDED.net_return_pct,
                    max_drawdown_pct = EXCLUDED.max_drawdown_pct,
                    blocked_stage = EXCLUDED.blocked_stage,
                    blocked_chop = EXCLUDED.blocked_chop,
                    blocked_history = EXCLUDED.blocked_history,
                    blocked_blackout = EXCLUDED.blocked_blackout,
                    short_study_count = EXCLUDED.short_study_count
                """,
                rows,
            )
        conn.commit()
        return run_id
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Offline Phase 1 A/B Backtest (Phase 5.2 Parity & Audit)")
    parser.add_argument("--source", choices=("postgres", "yfinance", "csv", "sample"), default="postgres")
    parser.add_argument("--market", choices=("ALL", "SET", "US", "CRYPTO", "GOLD"), default="ALL")
    parser.add_argument("--symbols", nargs="*", default=None)
    parser.add_argument("--csv-dir", default=None)
    parser.add_argument("--cache-dir", default=None)
    parser.add_argument("--bars", type=int, default=PHASE1_MAX_HISTORY_BARS)
    parser.add_argument("--warmup-bars", type=int, default=MIN_PREHEAT_BARS)
    parser.add_argument("--apply-blackout", action="store_true")
    parser.add_argument(
        "--fill-mode",
        choices=("t1_open", "eod_close"),
        default="t1_open",
        help="Execution parity mode: t1_open (default, T+1 Open + Intraday Stop) or eod_close",
    )
    parser.add_argument(
        "--max-portfolio-risk-pct",
        type=float,
        default=None,
        help="Override max open portfolio heat cap %% (defaults to user_settings.max_portfolio_risk_pct)",
    )
    parser.add_argument(
        "--no-qty-step",
        action="store_true",
        help="Disable Board Lot / Qty Step flooring (legacy continuous sizing comparison)",
    )
    parser.add_argument(
        "--export-trades",
        default=None,
        help="Export trade-by-trade ledger to .csv or .json for PF vs Exp(R) auditing",
    )
    parser.add_argument("--json-out", default=None)
    parser.add_argument("--save-pg", action="store_true", help="Save run and results to PostgreSQL")
    args = parser.parse_args(argv)

    try:
        inputs, settings = load_backtest_inputs(
            source=args.source,
            market_filter=args.market,
            symbols_arg=args.symbols,
            csv_dir=Path(args.csv_dir) if args.csv_dir else None,
            cache_dir=Path(args.cache_dir) if args.cache_dir else None,
            bars_count=args.bars,
        )
        results: list[VariantMetrics] = []
        all_trades: list[ClosedTradeRecord] = []
        trades_by_key: dict[tuple[MarketCode, VariantCode], list[ClosedTradeRecord]] = {}
        target_markets: tuple[MarketCode, ...] = (
            ("SET", "US", "CRYPTO", "GOLD") if args.market == "ALL" else (args.market,)
        )
        enforce_step = not args.no_qty_step
        for mkt in target_markets:
            mkt_inputs = [x for x in inputs if x.market == mkt]
            if not mkt_inputs:
                continue
            for var in ("A", "B", "C", "D"):
                m, tlist = run_market_backtest_with_trades(
                    mkt,
                    mkt_inputs,
                    var,
                    settings,
                    warmup_bars=args.warmup_bars,
                    apply_blackout=args.apply_blackout,
                    fill_mode=args.fill_mode,
                    enforce_qty_step=enforce_step,
                    max_portfolio_risk_pct=args.max_portfolio_risk_pct,
                )
                results.append(m)
                trades_by_key[(mkt, var)] = tlist
                all_trades.extend(tlist)

        if not results:
            print("[WARN] No tradable symbols with data matched the selected filter.")
            return 0

        print(
            format_report(
                results,
                settings,
                source=args.source,
                warmup_bars=args.warmup_bars,
                apply_blackout=args.apply_blackout,
                fill_mode=args.fill_mode,
                enforce_qty_step=enforce_step,
                max_portfolio_risk_pct=args.max_portfolio_risk_pct,
                trades_by_key=trades_by_key,
            )
        )
        if args.export_trades:
            out_path = Path(args.export_trades)
            export_trades_ledger(out_path, all_trades)
            print(f"[Audit] Exported {len(all_trades)} closed trades to {out_path}")
        if args.save_pg:
            run_id = save_backtest_to_postgres(
                results,
                settings,
                source=args.source,
                market_filter=args.market,
                warmup_bars=args.warmup_bars,
                apply_blackout=args.apply_blackout,
            )
            print(f"[Backtest] Saved run_id={run_id} ({len(results)} variant rows) to PostgreSQL.")
        if args.json_out:
            Path(args.json_out).write_text(
                json.dumps([asdict(r) for r in results], indent=2), encoding="utf-8"
            )
    except Exception as exc:
        print(f"[FATAL] {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())