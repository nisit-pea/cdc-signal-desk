"""Offline Phase 1 A/B Backtest (Long-Only, T+1 Open, Adjusted Total-Return Basis).

Compares 4 isolated variants on identical post-warmup windows per market:
- A: CDC ActionZone V3 + Wilder RSI Divergence baseline
- B: Baseline + Weekly Stage (EMA 30W) veto & size multiplier
- C: Baseline + Regime Gate (CHOP 14 / ER 20)
- D: Baseline + Weekly Stage + Regime Gate

Defaults to reading synced 5-year history from PostgreSQL (`--source postgres`).
"""

from __future__ import annotations

import argparse
import csv
from dataclasses import asdict, dataclass
import json
import math
from pathlib import Path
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


@dataclass(slots=True)
class _OpenPosition:
    entry_date: str
    entry_fill: float
    qty: float
    stop: float
    initial_risk_amount: float
    entry_comm: float
    caution_active: bool = False


@dataclass(frozen=True, slots=True)
class _PendingEntry:
    size_mult: float
    r_dist: float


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
    }


def run_market_backtest(
    market: MarketCode,
    inputs: Sequence[SymbolBacktestInput],
    variant: VariantCode,
    settings: PipelineSettings,
    *,
    warmup_bars: int = MIN_PREHEAT_BARS,
    apply_blackout: bool = False,
) -> VariantMetrics:
    """Simulate a single-market portfolio synchronously across dates (T+1 Open)."""
    label, use_stage, use_regime = VARIANT_SPECS[variant]
    currency: Literal["THB", "USD"] = "THB" if market == "SET" else "USD"
    initial_capital = settings.capital_for_market(market)
    comm_rate = settings.commission_pct_for_market(market) / 100.0
    slip_rate = settings.slippage_bps_for_market(market) / 10_000.0
    risk_pct = settings.risk_per_trade_pct / 100.0
    max_pos_pct = min(1.0, settings.max_position_pct / 100.0)
    role_cfg = settings.role_config
    div_cfg = settings.div_config
    min_floor = CRYPTO_TICK_SIZE if market == "CRYPTO" else 0.01

    valid_inputs = [x for x in inputs if len(x.bars) >= max(MIN_PREHEAT_BARS, warmup_bars + 2)]
    if not valid_inputs or initial_capital <= 0.0:
        return VariantMetrics(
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

    closed_pnls: list[float] = []
    closed_rs: list[float] = []
    blocked_stage = 0
    blocked_chop = 0
    blocked_history = 0
    blocked_blackout = 0
    short_study_count = 0

    for sym, tl in timelines.items():
        for i, b in enumerate(tl["computed"]):
            if i >= warmup_bars and "EXIT_SIGNAL" in tl["signals_by_date"].get(b.time, ()):
                short_study_count += 1

    for d in all_dates:
        exited_today: set[str] = set()

        # 1. Execute queued exits at T+1 Open
        for sym in list(pending_exits):
            entry_info = timelines[sym]["bar_by_date"].get(d)
            if entry_info is None:
                continue
            pending_exits.remove(sym)
            pos = positions.pop(sym, None)
            if pos is None:
                continue
            _, bar = entry_info
            exit_fill = max(min_floor, bar.adj_open * (1.0 - slip_rate))
            exit_comm = pos.qty * exit_fill * comm_rate
            cash += pos.qty * exit_fill - exit_comm
            net_pnl = (exit_fill - pos.entry_fill) * pos.qty - pos.entry_comm - exit_comm
            closed_pnls.append(net_pnl)
            closed_rs.append(
                net_pnl / pos.initial_risk_amount if pos.initial_risk_amount > 0 else 0.0
            )
            exited_today.add(sym)

        # 2. Execute queued entries at T+1 Open
        for sym in list(pending_entries.keys()):
            entry_info = timelines[sym]["bar_by_date"].get(d)
            if entry_info is None:
                continue
            pe = pending_entries.pop(sym)
            if sym in positions or cash <= 0.0:
                continue
            _, bar = entry_info
            entry_fill = max(min_floor, bar.adj_open * (1.0 + slip_rate))
            stop = max(min_floor, entry_fill - pe.r_dist)
            risk_per_unit = entry_fill - stop
            if risk_per_unit <= 0.0:
                continue

            cur_equity = cash + sum(
                p.qty * last_close.get(s, p.entry_fill) for s, p in positions.items()
            )
            risk_budget = cur_equity * risk_pct * pe.size_mult
            cap_budget = cur_equity * max_pos_pct * pe.size_mult
            qty_by_risk = risk_budget / risk_per_unit
            qty_by_cap = cap_budget / entry_fill
            qty_by_cash = cash / (entry_fill * (1.0 + comm_rate))
            qty = min(qty_by_risk, qty_by_cap, qty_by_cash)
            if qty <= 0.0 or not math.isfinite(qty):
                continue

            entry_comm = qty * entry_fill * comm_rate
            total_cost = qty * entry_fill + entry_comm
            if total_cost > cash:
                continue
            cash -= total_cost
            positions[sym] = _OpenPosition(
                entry_date=d,
                entry_fill=entry_fill,
                qty=qty,
                stop=stop,
                initial_risk_amount=qty * risk_per_unit,
                entry_comm=entry_comm,
            )

        # 3. Intraday stop-loss check (conservative gap-down handling)
        for sym in list(positions.keys()):
            entry_info = timelines[sym]["bar_by_date"].get(d)
            if entry_info is None:
                continue
            _, bar = entry_info
            pos = positions[sym]
            if bar.adj_low <= pos.stop:
                positions.pop(sym)
                pending_exits.discard(sym)
                raw_exit = min(bar.adj_open, pos.stop)
                exit_fill = max(min_floor, raw_exit * (1.0 - slip_rate))
                exit_comm = pos.qty * exit_fill * comm_rate
                cash += pos.qty * exit_fill - exit_comm
                net_pnl = (exit_fill - pos.entry_fill) * pos.qty - pos.entry_comm - exit_comm
                closed_pnls.append(net_pnl)
                closed_rs.append(
                    net_pnl / pos.initial_risk_amount if pos.initial_risk_amount > 0 else 0.0
                )
                exited_today.add(sym)

        # 4. Update close prices, trailing stops, and queue next-bar signals
        for sym, tl in timelines.items():
            entry_info = tl["bar_by_date"].get(d)
            if entry_info is None:
                continue
            bar_idx, bar = entry_info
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
                    r_pt = tl["regime_by_date"].get(d)
                    s_pt = tl["stage_by_date"].get(d)

                    if apply_blackout:
                        if evaluate_entry_blackout(d, tl["actions"], market) is not None:
                            blocked_blackout += 1
                            continue

                    size_mult = 1.0
                    if use_stage:
                        if s_pt is None or s_pt.stage_size_mult_long is None:
                            blocked_history += 1
                            continue
                        if s_pt.stage_size_mult_long <= 0.0:
                            blocked_stage += 1
                            continue
                        size_mult = s_pt.stage_size_mult_long

                    if use_regime:
                        if r_pt is None or r_pt.regime_label is None:
                            blocked_history += 1
                            continue
                        if r_pt.regime_label == "CHOP":
                            blocked_chop += 1
                            continue

                    pending_entries[sym] = _PendingEntry(
                        size_mult=size_mult,
                        r_dist=bar.atr * role_cfg.atr_multiplier,
                    )

        # 5. Mark-to-market daily equity & drawdown
        equity = cash + sum(p.qty * last_close.get(s, p.entry_fill) for s, p in positions.items())
        if equity > peak_equity:
            peak_equity = equity
        if peak_equity > 0.0:
            max_dd_pct = max(max_dd_pct, (peak_equity - equity) / peak_equity * 100.0)

    final_equity = cash + sum(
        p.qty * last_close.get(s, p.entry_fill) for s, p in positions.items()
    )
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
    exp_r = (sum(closed_rs) / n_trades) if n_trades > 0 else 0.0
    net_ret = (final_equity / initial_capital - 1.0) * 100.0

    return VariantMetrics(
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
    )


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
                    out.append(SymbolBacktestInput(item.symbol, item.market, bars, list(actions)))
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
            out.append(SymbolBacktestInput(item.symbol, item.market, bars, actions))
        else:
            cache_file = (cache_dir / f"{item.symbol}.csv") if cache_dir else None
            if cache_file and cache_file.exists():
                out.append(SymbolBacktestInput(item.symbol, item.market, _load_bars_csv(cache_file), []))
            else:
                bars, actions = fetch_ohlcv_yfinance(item.symbol, item.market, period="5y", preheat_bars=bars_count)
                if cache_file and bars:
                    _save_bars_csv(cache_file, bars)
                out.append(SymbolBacktestInput(item.symbol, item.market, bars, actions))
    return out, settings


def format_report(
    results: Sequence[VariantMetrics],
    settings: PipelineSettings,
    *,
    source: str,
    warmup_bars: int,
    apply_blackout: bool,
) -> str:
    lines = [
        f"Phase 1 A/B Backtest | source={source} | fill=T+1 Open (adj_*) | Long-Only | "
        f"warmup={warmup_bars} | blackout={apply_blackout}",
        f"Comm (1-way): SET={settings.set_commission_pct:.3f}% | US={settings.us_commission_pct:.3f}% | "
        f"CRYPTO={settings.crypto_commission_pct:.3f}% | GOLD={settings.gold_commission_pct:.3f}%  |  "
        f"Slippage: {settings.slippage_bps_set}/{settings.slippage_bps_us}/{settings.slippage_bps_crypto}/{settings.slippage_bps_gold} bps",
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
    parser = argparse.ArgumentParser(description="Offline Phase 1 A/B Backtest (A/B/C/D)")
    parser.add_argument("--source", choices=("postgres", "yfinance", "csv", "sample"), default="postgres")
    parser.add_argument("--market", choices=("ALL", "SET", "US", "CRYPTO", "GOLD"), default="ALL")
    parser.add_argument("--symbols", nargs="*", default=None)
    parser.add_argument("--csv-dir", default=None)
    parser.add_argument("--cache-dir", default=None)
    parser.add_argument("--bars", type=int, default=PHASE1_MAX_HISTORY_BARS)
    parser.add_argument("--warmup-bars", type=int, default=MIN_PREHEAT_BARS)
    parser.add_argument("--apply-blackout", action="store_true")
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
        target_markets: tuple[MarketCode, ...] = (
            ("SET", "US", "CRYPTO", "GOLD") if args.market == "ALL" else (args.market,)
        )
        for mkt in target_markets:
            mkt_inputs = [x for x in inputs if x.market == mkt]
            if not mkt_inputs:
                continue
            for var in ("A", "B", "C", "D"):
                results.append(
                    run_market_backtest(
                        mkt,
                        mkt_inputs,
                        var,
                        settings,
                        warmup_bars=args.warmup_bars,
                        apply_blackout=args.apply_blackout,
                    )
                )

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
            )
        )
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