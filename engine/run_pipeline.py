"""GitHub Actions Daily EOD Runner (Preheating 400 bars -> PostgreSQL / SQLite Upsert).

Strictly Web-Only Decision Support (.antigravityrules Section 1):
- Pure read / analyze / persist daily EOD signal pipeline (no trade execution or push hooks).
- Single source of truth: delegates ALL math to `engine.indicators`, `engine.divergence`,
  `engine.state_machine`, and `engine.market_rules` (zero duplicate formulas, zero drift).

PostgreSQL Tables Supported (`--sink postgres`, default when DATABASE_URL is set):
- Reads:  `user_settings`, `watchlist_symbols`, `corporate_actions`
- Writes: `daily_ohlcv`, `indicator_states`, `signals_log`

Usage examples:
  # GitHub Actions daily run (matches `python -m engine.run_pipeline SET` or `US`)
  python -m engine.run_pipeline SET
  python -m engine.run_pipeline US

  # Explicit flags (PostgreSQL + yfinance, preheated 400 closed daily bars)
  python -m engine.run_pipeline --market ALL --source yfinance --sink postgres --bars 400

  # Offline deterministic dry-run into local SQLite + JSON snapshot
  python -m engine.run_pipeline --source sample --sink sqlite --db-path data/cdc_signals.db
"""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sqlite3
import sys
from typing import Any, Literal, Optional, Sequence

from .divergence import DivergenceConfig, DivergenceEvent, detect_non_repainting_divergences
from .indicators import (
    MIN_PREHEAT_BARS,
    RECOMMENDED_PREHEAT_BARS,
    ComputedBar,
    OHLCVBar,
    compute_indicators,
)
from .market_rules import (
    CorporateActionEvent,
    CorporateActionGuardStatus,
    MarketCode,
    PositionSizingResult,
    calculate_position_size,
    compute_raw_atr_stop,
    evaluate_corporate_action_guard,
    get_board_lot_size,
    get_tick_size,
)
from .state_machine import (
    BuyTriggerMode,
    RoleMachineConfig,
    RoleMachineSnapshot,
    run_role_based_state_machine,
)


@dataclass(frozen=True, slots=True)
class WatchlistSymbol:
    """Tracked SET or US symbol definition."""

    symbol: str
    market: MarketCode
    currency: Literal["THB", "USD"]
    yahoo_ticker: str


DEFAULT_WATCHLIST: tuple[WatchlistSymbol, ...] = (
    # SET Thai Equities
    WatchlistSymbol("ADVANC", "SET", "THB", "ADVANC.BK"),
    WatchlistSymbol("PTT", "SET", "THB", "PTT.BK"),
    WatchlistSymbol("BEM", "SET", "THB", "BEM.BK"),
    WatchlistSymbol("BDMS", "SET", "THB", "BDMS.BK"),
    WatchlistSymbol("DELTA", "SET", "THB", "DELTA.BK"),
    WatchlistSymbol("KBANK", "SET", "THB", "KBANK.BK"),
    WatchlistSymbol("CPALL", "SET", "THB", "CPALL.BK"),
    WatchlistSymbol("METCO", "SET", "THB", "METCO.BK"),
    WatchlistSymbol("AOT", "SET", "THB", "AOT.BK"),
    WatchlistSymbol("GULF", "SET", "THB", "GULF.BK"),
    # US Equities
    WatchlistSymbol("NVDA", "US", "USD", "NVDA"),
    WatchlistSymbol("MSFT", "US", "USD", "MSFT"),
    WatchlistSymbol("AAPL", "US", "USD", "AAPL"),
    WatchlistSymbol("META", "US", "USD", "META"),
    WatchlistSymbol("AMZN", "US", "USD", "AMZN"),
    WatchlistSymbol("AVGO", "US", "USD", "AVGO"),
    WatchlistSymbol("TSLA", "US", "USD", "TSLA"),
    WatchlistSymbol("AMD", "US", "USD", "AMD"),
)


@dataclass(frozen=True, slots=True)
class PipelineSignalRecord:
    """Flattened EOD signal record persisted to SQLite / JSON."""

    symbol: str
    market: MarketCode
    currency: Literal["THB", "USD"]
    as_of_date: str
    preheat_bars: int
    raw_close: float
    adj_close: float
    change_pct: float
    ema_fast: float
    ema_slow: float
    wilder_rsi: float
    wilder_atr: float
    cdc_zone: str
    zone_streak: int
    is_first_green: bool
    is_first_red: bool
    regime_state: str
    role_state: str
    active_signal: str
    primary_signal: str
    secondary_signals: list[str]
    scale_in_blocked: bool
    effective_atr_multiplier: float
    raw_atr_stop: float
    adj_atr_stop: float
    tick_size: float
    board_lot: int
    recommended_shares: int
    position_value: float
    actual_risk_amount: float
    bull_div_memory_active: bool
    bull_div_invalidation_low: Optional[float]
    memory_bars_remaining: int
    corp_action_flagged_14d: bool
    corp_action_ex_date_today: bool
    corp_action_suppress_stop: bool
    corp_action_badge: Optional[str]
    summary_th: str
    updated_at_utc: str


def to_yahoo_ticker(symbol: str, market: str) -> str:
    """Normalize DB symbol to Yahoo Finance ticker (append `.BK` for SET equities)."""
    clean = symbol.strip().upper()
    if market == "SET" and not clean.endswith(".BK") and not clean.startswith("^"):
        return f"{clean}.BK"
    return clean


def _market_is_still_open_utc(market: str, now_utc: datetime) -> bool:
    """Heuristic check to drop an unclosed intraday bar if cron triggers mid-session.

    - SET regular close: 16:30 ICT = 09:30 UTC (Mon-Fri)
    - US regular close:  16:00 ET  ~ 21:00 UTC (Mon-Fri, conservative standard time)
    """
    if now_utc.weekday() >= 5:
        return False
    if market == "SET":
        return (now_utc.hour, now_utc.minute) < (9, 45)
    return (now_utc.hour, now_utc.minute) < (21, 15)


def fetch_ohlcv_yfinance(
    symbol: str,
    market: str,
    *,
    period: str = "2y",
    preheat_bars: int = RECOMMENDED_PREHEAT_BARS,
    drop_unclosed_today: bool = True,
) -> tuple[list[OHLCVBar], list[CorporateActionEvent]]:
    """Fetch ~2y daily OHLCV via `yfinance` with `auto_adjust=False` and trim to 400 bars.

    Preserves BOTH raw market OHLC (`open/high/low/close`) AND corporate-action adjusted
    OHLC (`adj_*`) scaled by `Adj Close / Close`, plus dividend/split events when present.
    """
    try:
        import pandas as pd  # type: ignore[import-not-found]
        import yfinance as yf  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "Missing optional packages for --source yfinance. "
            "Install via virtual env: pip install -r engine/requirements.txt"
        ) from exc

    yahoo_sym = to_yahoo_ticker(symbol, market)
    raw = yf.download(
        yahoo_sym,
        period=period,
        interval="1d",
        auto_adjust=False,
        progress=False,
    )
    if raw is None or raw.empty:
        return [], []

    if isinstance(raw.columns, pd.MultiIndex):
        raw.columns = raw.columns.get_level_values(0)

    required_cols = ["Open", "High", "Low", "Close", "Adj Close", "Volume"]
    missing = [c for c in required_cols if c not in raw.columns]
    if missing:
        raise RuntimeError(f"{yahoo_sym}: missing yfinance columns {missing}")

    df = raw[required_cols].dropna().copy()
    df = df[(df["Close"] > 0) & (df["Adj Close"] > 0)]
    if df.empty:
        return [], []

    df = df.sort_index()
    now_utc = datetime.now(timezone.utc)
    today_iso = now_utc.date().isoformat()
    skip_today = drop_unclosed_today and _market_is_still_open_utc(market, now_utc)

    dedup: dict[str, OHLCVBar] = {}
    for idx, row in df.iterrows():
        trade_d = pd.Timestamp(idx).date().isoformat()
        if skip_today and trade_d == today_iso:
            continue

        raw_o = float(row["Open"])
        raw_h = float(row["High"])
        raw_l = float(row["Low"])
        raw_c = float(row["Close"])
        adj_c = float(row["Adj Close"])
        adj_ratio = adj_c / raw_c

        dedup[trade_d] = OHLCVBar(
            time=trade_d,
            open=raw_o,
            high=raw_h,
            low=raw_l,
            close=raw_c,
            adj_open=raw_o * adj_ratio,
            adj_high=raw_h * adj_ratio,
            adj_low=raw_l * adj_ratio,
            adj_close=adj_c,
            volume=int(row["Volume"]) if pd.notna(row["Volume"]) else 0,
        )

    sorted_bars = [dedup[k] for k in sorted(dedup.keys())]
    if len(sorted_bars) > preheat_bars:
        sorted_bars = sorted_bars[-preheat_bars:]

    # Best-effort corporate action metadata from yfinance actions
    actions: list[CorporateActionEvent] = []
    try:
        ticker_obj = yf.Ticker(yahoo_sym)
        act_df = ticker_obj.actions
        if act_df is not None and not act_df.empty:
            currency_sym = "฿" if market == "SET" else "$"
            for idx, arow in act_df.tail(10).iterrows():
                ex_iso = pd.Timestamp(idx).date().isoformat()
                div_val = float(arow.get("Dividends", 0.0) or 0.0)
                split_val = float(arow.get("Stock Splits", 0.0) or 0.0)
                if div_val > 0.0:
                    actions.append(
                        CorporateActionEvent(
                            type="XD",
                            ex_date=ex_iso,
                            detail=f"{currency_sym}{div_val:.2f}/sh",
                            raw_drop_amount=div_val,
                        )
                    )
                if split_val > 0.0:
                    actions.append(
                        CorporateActionEvent(
                            type="SPLIT",
                            ex_date=ex_iso,
                            detail=f"{split_val:g}:1",
                            split_factor=split_val,
                        )
                    )
    except Exception:
        # Corporate actions from DB (`corporate_actions` table) remain authoritative
        pass

    return sorted_bars, actions


def _generate_sample_bars(
    item: WatchlistSymbol,
    preheat_bars: int = RECOMMENDED_PREHEAT_BARS,
    end_date_iso: Optional[str] = None,
) -> tuple[list[OHLCVBar], list[CorporateActionEvent]]:
    """Deterministic 400-bar sample generator for offline CI & dry-run verification."""
    cursor = date.fromisoformat(end_date_iso) if end_date_iso else date.today()
    dates: list[str] = []
    while len(dates) < preheat_bars:
        if cursor.weekday() < 5:
            dates.append(cursor.isoformat())
        cursor -= timedelta(days=1)
    dates.reverse()

    seed = sum((idx + 1) * ord(ch) for idx, ch in enumerate(item.symbol)) * 2654435761 & 0xFFFFFFFF

    def rand_unit() -> float:
        nonlocal seed
        seed = (1664525 * seed + 1013904223) & 0xFFFFFFFF
        return seed / 4294967296.0

    base_map: dict[str, float] = {
        "ADVANC": 265.0,
        "PTT": 32.0,
        "BEM": 7.8,
        "BDMS": 23.5,
        "DELTA": 155.0,
        "KBANK": 146.0,
        "CPALL": 66.0,
        "METCO": 540.0,
        "AOT": 62.0,
        "GULF": 56.0,
        "NVDA": 124.0,
        "MSFT": 458.0,
        "AAPL": 244.0,
        "META": 635.0,
        "AMZN": 216.0,
        "AVGO": 218.0,
        "TSLA": 288.0,
        "AMD": 158.0,
    }
    price = base_map.get(item.symbol, 50.0)
    vol_pct = 0.012 if item.market == "SET" else 0.016

    bars: list[OHLCVBar] = []
    for i, d_str in enumerate(dates):
        regime = 0.0006 if (i // 55) % 2 == 0 else -0.0004
        ret = regime + (rand_unit() - 0.5) * vol_pct * 2.0
        adj_close = max(1.0, price * (1.0 + ret))
        adj_open = price + (adj_close - price) * (0.2 + rand_unit() * 0.25)
        body_hi = max(adj_open, adj_close)
        body_lo = min(adj_open, adj_close)
        adj_high = body_hi * (1.0 + rand_unit() * vol_pct * 0.8)
        adj_low = max(0.5, body_lo * (1.0 - rand_unit() * vol_pct * 0.8))

        tick = get_tick_size(adj_close, item.market)
        raw_close = max(tick, round(round(adj_close / tick) * tick, 2))
        raw_open = max(tick, round(round(adj_open / tick) * tick, 2))
        raw_high = max(raw_open, raw_close, round(round(adj_high / tick) * tick, 2))
        raw_low = min(raw_open, raw_close, max(tick, round(round(adj_low / tick) * tick, 2)))

        bars.append(
            OHLCVBar(
                time=d_str,
                open=raw_open,
                high=raw_high,
                low=raw_low,
                close=raw_close,
                adj_open=round(adj_open, 4),
                adj_high=round(adj_high, 4),
                adj_low=round(adj_low, 4),
                adj_close=round(adj_close, 4),
                volume=int(5_000_000 * (0.6 + rand_unit() * 0.9)),
            )
        )
        price = adj_close

    actions: list[CorporateActionEvent] = []
    if item.symbol == "ADVANC":
        ex_d = (date.fromisoformat(dates[-1]) + timedelta(days=7)).isoformat()
        actions.append(CorporateActionEvent(type="XD", ex_date=ex_d, detail="฿4.80/sh"))
    elif item.symbol == "CPALL":
        actions.append(
            CorporateActionEvent(
                type="XD", ex_date=dates[-1], detail="฿2.50/sh", raw_drop_amount=2.5
            )
        )

    return bars, actions


def evaluate_symbol(
    item: WatchlistSymbol,
    bars: Sequence[OHLCVBar],
    corporate_actions: Sequence[CorporateActionEvent],
    *,
    set_capital_thb: float = 1_000_000.0,
    us_capital_usd: float = 50_000.0,
    risk_per_trade_pct: float = 1.5,
    max_position_pct: float = 20.0,
    div_config: Optional[DivergenceConfig] = None,
    role_config: Optional[RoleMachineConfig] = None,
) -> tuple[PipelineSignalRecord, RoleMachineSnapshot, list[DivergenceEvent]]:
    """Run full zero-drift pipeline for a single symbol (enforcing >= 250 preheated bars)."""
    if len(bars) < MIN_PREHEAT_BARS:
        raise ValueError(
            f"{item.symbol}: requires >= {MIN_PREHEAT_BARS} preheated daily bars, got {len(bars)}"
        )

    r_cfg = role_config or RoleMachineConfig()
    computed: list[ComputedBar] = compute_indicators(
        bars,
        ema_fast_period=12,
        ema_slow_period=26,
        rsi_period=14,
        atr_period=14,
        atr_multiplier=r_cfg.atr_multiplier,
    )
    divergences = detect_non_repainting_divergences(computed, div_config or DivergenceConfig())
    ex_date_set = {a.ex_date for a in corporate_actions}
    role_snapshot = run_role_based_state_machine(
        computed,
        divergences,
        r_cfg,
        market=item.market,
        ex_dates=ex_date_set,
    )

    latest = computed[-1]
    prev = computed[-2] if len(computed) >= 2 else latest

    zone_streak = 1
    for i in range(len(computed) - 2, -1, -1):
        if computed[i].zone == latest.zone:
            zone_streak += 1
        else:
            break

    eff_atr = latest.atr if latest.atr is not None else latest.adj_close * 0.025
    adj_stop = max(0.01, latest.adj_close - eff_atr * role_snapshot.effective_atr_multiplier)
    raw_stop = compute_raw_atr_stop(
        raw_close=latest.close,
        adj_close=latest.adj_close,
        atr_adj=eff_atr,
        atr_multiplier=role_snapshot.effective_atr_multiplier,
        market=item.market,
    )

    guard: CorporateActionGuardStatus = evaluate_corporate_action_guard(
        latest_date=latest.time,
        actions=corporate_actions,
        raw_close=latest.close,
        raw_stop_loss=raw_stop,
        adj_close=latest.adj_close,
        adj_stop_loss=adj_stop,
    )

    capital = set_capital_thb if item.market == "SET" else us_capital_usd
    sizing: PositionSizingResult = calculate_position_size(
        raw_entry_price=latest.close,
        raw_stop_loss=raw_stop,
        portfolio_capital=capital,
        risk_per_trade_pct=risk_per_trade_pct,
        max_position_pct=max_position_pct,
        market=item.market,
        enforce_set_lot=True,
        scale_in_blocked=role_snapshot.scale_in_blocked,
    )

    change_pct = ((latest.close - prev.close) / prev.close * 100.0) if prev.close > 0 else 0.0
    now_utc = datetime.now(timezone.utc).isoformat(timespec="seconds")

    record = PipelineSignalRecord(
        symbol=item.symbol,
        market=item.market,
        currency=item.currency,
        as_of_date=latest.time,
        preheat_bars=len(computed),
        raw_close=round(latest.close, 4),
        adj_close=round(latest.adj_close, 4),
        change_pct=round(change_pct, 4),
        ema_fast=round(latest.ema_fast or 0.0, 6),
        ema_slow=round(latest.ema_slow or 0.0, 6),
        wilder_rsi=round(latest.rsi or 50.0, 4),
        wilder_atr=round(eff_atr, 6),
        cdc_zone=latest.zone.upper(),
        zone_streak=zone_streak,
        is_first_green=latest.is_first_green,
        is_first_red=latest.is_first_red,
        regime_state=role_snapshot.regime_state,
        role_state=role_snapshot.role,
        active_signal=role_snapshot.active_signal,
        primary_signal=role_snapshot.primary_signal,
        secondary_signals=list(role_snapshot.secondary_signals),
        scale_in_blocked=role_snapshot.scale_in_blocked,
        effective_atr_multiplier=role_snapshot.effective_atr_multiplier,
        raw_atr_stop=raw_stop,
        adj_atr_stop=round(adj_stop, 4),
        tick_size=get_tick_size(latest.close, item.market),
        board_lot=get_board_lot_size(latest.close, item.market),
        recommended_shares=sizing.recommended_shares,
        position_value=sizing.position_value,
        actual_risk_amount=sizing.actual_risk_amount,
        bull_div_memory_active=role_snapshot.bull_div_memory.active,
        bull_div_invalidation_low=role_snapshot.bull_div_memory.pivot_low_raw_price,
        memory_bars_remaining=role_snapshot.bull_div_memory.memory_bars_remaining,
        corp_action_flagged_14d=guard.flagged_within_14_days,
        corp_action_ex_date_today=guard.is_ex_date_today,
        corp_action_suppress_stop=guard.suppress_stop_alert,
        corp_action_badge=guard.badge_text,
        summary_th=role_snapshot.summary_th,
        updated_at_utc=now_utc,
    )
    return record, role_snapshot, divergences


# ==============================================================================
# PostgreSQL Helpers (psycopg2 + execute_values, matching DB schema contract)
# ==============================================================================

def _load_dotenv_if_available() -> None:
    try:
        from dotenv import load_dotenv  # type: ignore[import-not-found]

        load_dotenv()
    except ImportError:
        pass


def get_postgres_conn():
    """Open PostgreSQL connection using `DATABASE_URL` environment variable."""
    _load_dotenv_if_available()
    db_url = os.environ.get("DATABASE_URL")
    if not db_url:
        raise RuntimeError("DATABASE_URL environment variable is required for --sink postgres")
    try:
        import psycopg2  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "psycopg2-binary is required for --sink postgres. "
            "Install via virtual env: pip install -r engine/requirements.txt"
        ) from exc
    return psycopg2.connect(db_url)


def load_pg_settings(cur: Any) -> tuple[RoleMachineConfig, DivergenceConfig]:
    """Load strategy parameters from `user_settings (id = 1)` with safe tightening guard."""
    cur.execute(
        """
        SELECT buy_trigger_mode, pivot_lbl, pivot_lbr, bull_memory_bars,
               use_rsi_zone_filter, atr_stop_multiplier, atr_caution_multiplier,
               corp_action_guard_enabled
        FROM user_settings
        WHERE id = 1
        """
    )
    row = cur.fetchone()
    if not row:
        return RoleMachineConfig(), DivergenceConfig()

    raw_mode = str(row[0] or "CONSERVATIVE").upper()
    mode: BuyTriggerMode = "AGGRESSIVE" if raw_mode == "AGGRESSIVE" else "CONSERVATIVE"
    stop_mult = max(0.5, float(row[5]))
    caution_mult = max(0.5, float(row[6]))
    if caution_mult >= stop_mult:
        # Enforce .antigravityrules: BEAR_CAUTION MUST tighten Trailing Stop
        adjusted = max(0.5, round(stop_mult * 0.65, 2))
        print(
            f"[WARN] user_settings atr_caution_multiplier ({caution_mult}) >= "
            f"atr_stop_multiplier ({stop_mult}); tightening to {adjusted}",
            file=sys.stderr,
        )
        caution_mult = adjusted

    role_cfg = RoleMachineConfig(
        buy_trigger_mode=mode,
        bull_memory_bars=max(1, int(row[3])),
        atr_multiplier=stop_mult,
        bear_caution_atr_multiplier=caution_mult,
        corp_action_guard_enabled=bool(row[7]),
    )
    div_cfg = DivergenceConfig(
        pivot_left=max(2, int(row[1])),
        pivot_right=max(2, int(row[2])),
        enable_rsi_zone_filter=bool(row[4]),
    )
    return role_cfg, div_cfg


def load_pg_active_symbols(
    cur: Any, market_filter: Optional[str] = None
) -> list[WatchlistSymbol]:
    """Load active watchlist symbols from PostgreSQL `watchlist_symbols`."""
    if market_filter in ("SET", "US"):
        cur.execute(
            """
            SELECT symbol, market FROM watchlist_symbols
            WHERE is_active = TRUE AND (market = %s OR market = 'INDEX')
            """,
            (market_filter,),
        )
    else:
        cur.execute(
            "SELECT symbol, market FROM watchlist_symbols WHERE is_active = TRUE"
        )
    out: list[WatchlistSymbol] = []
    for sym, mkt in cur.fetchall():
        mkt_code: MarketCode = "SET" if str(mkt).upper() == "SET" else "US"
        currency: Literal["THB", "USD"] = "THB" if mkt_code == "SET" else "USD"
        out.append(
            WatchlistSymbol(
                symbol=str(sym),
                market=mkt_code,
                currency=currency,
                yahoo_ticker=to_yahoo_ticker(str(sym), str(mkt).upper()),
            )
        )
    return out


def load_pg_corporate_actions(cur: Any, symbol: str) -> list[CorporateActionEvent]:
    """Load upcoming/historical corporate actions from PostgreSQL `corporate_actions`."""
    cur.execute(
        "SELECT ex_date, action_type, detail FROM corporate_actions WHERE symbol = %s",
        (symbol,),
    )
    events: list[CorporateActionEvent] = []
    for row in cur.fetchall():
        ex_d = row[0].isoformat() if hasattr(row[0], "isoformat") else str(row[0])
        act_type = "SPLIT" if str(row[1] or "").upper() == "SPLIT" else "XD"
        events.append(
            CorporateActionEvent(
                type=act_type,
                ex_date=ex_d,
                detail=str(row[2] or act_type),
            )
        )
    return events


def upsert_pg_daily_ohlcv(cur: Any, symbol: str, bars: Sequence[OHLCVBar]) -> None:
    """Upsert latest 400 closed daily bars into PostgreSQL `daily_ohlcv`."""
    from psycopg2.extras import execute_values  # type: ignore[import-not-found]

    records = [
        (
            symbol,
            b.time,
            round(b.open, 4),
            round(b.high, 4),
            round(b.low, 4),
            round(b.close, 4),
            round(b.adj_close, 4),
            int(b.volume),
            True,
        )
        for b in bars[-RECOMMENDED_PREHEAT_BARS:]
    ]
    execute_values(
        cur,
        """
        INSERT INTO daily_ohlcv (
            symbol, trade_date, raw_open, raw_high, raw_low,
            raw_close, adj_close, volume, is_finalized
        ) VALUES %s
        ON CONFLICT (symbol, trade_date) DO UPDATE SET
            raw_open = EXCLUDED.raw_open,
            raw_high = EXCLUDED.raw_high,
            raw_low = EXCLUDED.raw_low,
            raw_close = EXCLUDED.raw_close,
            adj_close = EXCLUDED.adj_close,
            volume = EXCLUDED.volume,
            is_finalized = EXCLUDED.is_finalized
        """,
        records,
    )


def upsert_pg_indicator_state(
    cur: Any,
    record: PipelineSignalRecord,
    snapshot: RoleMachineSnapshot,
) -> None:
    """Upsert latest indicator & state-machine snapshot into PostgreSQL `indicator_states`."""
    payload = {
        "symbol": record.symbol,
        "last_trade_date": record.as_of_date,
        "last_raw_close": record.raw_close,
        "pct_change": record.change_pct,
        "ema12": record.ema_fast,
        "ema26": record.ema_slow,
        "cdc_zone": record.cdc_zone,
        "regime_state": snapshot.regime_state,
        "rsi14": record.wilder_rsi,
        "atr14": record.wilder_atr,
        "bull_div_memory": snapshot.bull_div_memory.active,
        "pivot_low_price": (
            round(snapshot.bull_div_memory.pivot_low_raw_price, 4)
            if snapshot.bull_div_memory.pivot_low_raw_price is not None
            else None
        ),
        "memory_bars_remaining": snapshot.bull_div_memory.memory_bars_remaining,
        "hidden_bull_detected": snapshot.re_entry_armed,
        "bear_div_caution": snapshot.bear_caution_active,
        "active_signal": snapshot.active_signal,
    }
    cur.execute(
        """
        INSERT INTO indicator_states (
            symbol, last_trade_date, last_raw_close, pct_change,
            ema12, ema26, cdc_zone, regime_state, rsi14, atr14,
            bull_div_memory, pivot_low_price, memory_bars_remaining,
            hidden_bull_detected, bear_div_caution, active_signal, updated_at
        ) VALUES (
            %(symbol)s, %(last_trade_date)s, %(last_raw_close)s, %(pct_change)s,
            %(ema12)s, %(ema26)s, %(cdc_zone)s, %(regime_state)s, %(rsi14)s, %(atr14)s,
            %(bull_div_memory)s, %(pivot_low_price)s, %(memory_bars_remaining)s,
            %(hidden_bull_detected)s, %(bear_div_caution)s, %(active_signal)s, NOW()
        )
        ON CONFLICT (symbol) DO UPDATE SET
            last_trade_date = EXCLUDED.last_trade_date,
            last_raw_close = EXCLUDED.last_raw_close,
            pct_change = EXCLUDED.pct_change,
            ema12 = EXCLUDED.ema12,
            ema26 = EXCLUDED.ema26,
            cdc_zone = EXCLUDED.cdc_zone,
            regime_state = EXCLUDED.regime_state,
            rsi14 = EXCLUDED.rsi14,
            atr14 = EXCLUDED.atr14,
            bull_div_memory = EXCLUDED.bull_div_memory,
            pivot_low_price = EXCLUDED.pivot_low_price,
            memory_bars_remaining = EXCLUDED.memory_bars_remaining,
            hidden_bull_detected = EXCLUDED.hidden_bull_detected,
            bear_div_caution = EXCLUDED.bear_div_caution,
            active_signal = EXCLUDED.active_signal,
            updated_at = NOW()
        """,
        payload,
    )


def upsert_pg_signals_log(
    cur: Any,
    symbol: str,
    snapshot: RoleMachineSnapshot,
    tail_limit: int = 30,
) -> None:
    """Upsert recent state-machine transitions into PostgreSQL `signals_log`."""
    if not snapshot.signals_log:
        return
    from psycopg2.extras import execute_values  # type: ignore[import-not-found]

    records = [
        (
            symbol,
            s.trade_date,
            s.signal_type,
            s.cdc_zone.upper(),
            s.trigger_price,
            s.suggested_stop_loss,
            s.rsi14,
            s.atr14,
            s.notes,
        )
        for s in snapshot.signals_log[-tail_limit:]
    ]
    execute_values(
        cur,
        """
        INSERT INTO signals_log (
            symbol, trade_date, signal_type, cdc_zone,
            trigger_price, suggested_stop_loss, rsi14, atr14, notes
        ) VALUES %s
        ON CONFLICT (symbol, trade_date, signal_type) DO NOTHING
        """,
        records,
    )


# ==============================================================================
# SQLite Local / Offline Sink (Zero External Dependencies)
# ==============================================================================

def upsert_sqlite(
    db_path: Path,
    records: Sequence[PipelineSignalRecord],
    divergences_by_symbol: dict[str, list[DivergenceEvent]],
    source: str,
) -> None:
    """Idempotently upsert EOD signals and confirmed divergences into SQLite."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS signals_snapshot (
                symbol TEXT NOT NULL,
                market TEXT NOT NULL,
                currency TEXT NOT NULL,
                as_of_date TEXT NOT NULL,
                preheat_bars INTEGER NOT NULL,
                raw_close REAL NOT NULL,
                adj_close REAL NOT NULL,
                change_pct REAL NOT NULL,
                ema_fast REAL NOT NULL,
                ema_slow REAL NOT NULL,
                wilder_rsi REAL NOT NULL,
                wilder_atr REAL NOT NULL,
                cdc_zone TEXT NOT NULL,
                zone_streak INTEGER NOT NULL,
                is_first_green INTEGER NOT NULL,
                is_first_red INTEGER NOT NULL,
                regime_state TEXT NOT NULL,
                role_state TEXT NOT NULL,
                active_signal TEXT NOT NULL,
                primary_signal TEXT NOT NULL,
                secondary_signals_json TEXT NOT NULL,
                scale_in_blocked INTEGER NOT NULL,
                effective_atr_multiplier REAL NOT NULL,
                raw_atr_stop REAL NOT NULL,
                adj_atr_stop REAL NOT NULL,
                tick_size REAL NOT NULL,
                board_lot INTEGER NOT NULL,
                recommended_shares INTEGER NOT NULL,
                position_value REAL NOT NULL,
                actual_risk_amount REAL NOT NULL,
                bull_div_memory_active INTEGER NOT NULL,
                bull_div_invalidation_low REAL,
                memory_bars_remaining INTEGER NOT NULL,
                corp_action_flagged_14d INTEGER NOT NULL,
                corp_action_ex_date_today INTEGER NOT NULL,
                corp_action_suppress_stop INTEGER NOT NULL,
                corp_action_badge TEXT,
                summary_th TEXT NOT NULL,
                updated_at_utc TEXT NOT NULL,
                PRIMARY KEY (symbol, market)
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS divergences_log (
                symbol TEXT NOT NULL,
                div_id TEXT NOT NULL,
                div_type TEXT NOT NULL,
                label TEXT NOT NULL,
                pivot1_time TEXT NOT NULL,
                pivot2_time TEXT NOT NULL,
                confirm_time TEXT NOT NULL,
                pivot1_raw_price REAL NOT NULL,
                pivot2_raw_price REAL NOT NULL,
                pivot1_rsi REAL NOT NULL,
                pivot2_rsi REAL NOT NULL,
                bars_between INTEGER NOT NULL,
                zone_at_confirm TEXT NOT NULL,
                PRIMARY KEY (symbol, div_id)
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS pipeline_runs (
                run_id INTEGER PRIMARY KEY AUTOINCREMENT,
                ran_at_utc TEXT NOT NULL,
                source TEXT NOT NULL,
                symbols_processed INTEGER NOT NULL
            )
            """
        )

        for r in records:
            conn.execute(
                """
                INSERT INTO signals_snapshot (
                    symbol, market, currency, as_of_date, preheat_bars,
                    raw_close, adj_close, change_pct, ema_fast, ema_slow,
                    wilder_rsi, wilder_atr, cdc_zone, zone_streak,
                    is_first_green, is_first_red, regime_state, role_state,
                    active_signal, primary_signal, secondary_signals_json,
                    scale_in_blocked, effective_atr_multiplier,
                    raw_atr_stop, adj_atr_stop, tick_size, board_lot,
                    recommended_shares, position_value, actual_risk_amount,
                    bull_div_memory_active, bull_div_invalidation_low,
                    memory_bars_remaining, corp_action_flagged_14d,
                    corp_action_ex_date_today, corp_action_suppress_stop,
                    corp_action_badge, summary_th, updated_at_utc
                ) VALUES (
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?
                )
                ON CONFLICT(symbol, market) DO UPDATE SET
                    currency = excluded.currency,
                    as_of_date = excluded.as_of_date,
                    preheat_bars = excluded.preheat_bars,
                    raw_close = excluded.raw_close,
                    adj_close = excluded.adj_close,
                    change_pct = excluded.change_pct,
                    ema_fast = excluded.ema_fast,
                    ema_slow = excluded.ema_slow,
                    wilder_rsi = excluded.wilder_rsi,
                    wilder_atr = excluded.wilder_atr,
                    cdc_zone = excluded.cdc_zone,
                    zone_streak = excluded.zone_streak,
                    is_first_green = excluded.is_first_green,
                    is_first_red = excluded.is_first_red,
                    regime_state = excluded.regime_state,
                    role_state = excluded.role_state,
                    active_signal = excluded.active_signal,
                    primary_signal = excluded.primary_signal,
                    secondary_signals_json = excluded.secondary_signals_json,
                    scale_in_blocked = excluded.scale_in_blocked,
                    effective_atr_multiplier = excluded.effective_atr_multiplier,
                    raw_atr_stop = excluded.raw_atr_stop,
                    adj_atr_stop = excluded.adj_atr_stop,
                    tick_size = excluded.tick_size,
                    board_lot = excluded.board_lot,
                    recommended_shares = excluded.recommended_shares,
                    position_value = excluded.position_value,
                    actual_risk_amount = excluded.actual_risk_amount,
                    bull_div_memory_active = excluded.bull_div_memory_active,
                    bull_div_invalidation_low = excluded.bull_div_invalidation_low,
                    memory_bars_remaining = excluded.memory_bars_remaining,
                    corp_action_flagged_14d = excluded.corp_action_flagged_14d,
                    corp_action_ex_date_today = excluded.corp_action_ex_date_today,
                    corp_action_suppress_stop = excluded.corp_action_suppress_stop,
                    corp_action_badge = excluded.corp_action_badge,
                    summary_th = excluded.summary_th,
                    updated_at_utc = excluded.updated_at_utc
                """,
                (
                    r.symbol,
                    r.market,
                    r.currency,
                    r.as_of_date,
                    r.preheat_bars,
                    r.raw_close,
                    r.adj_close,
                    r.change_pct,
                    r.ema_fast,
                    r.ema_slow,
                    r.wilder_rsi,
                    r.wilder_atr,
                    r.cdc_zone,
                    r.zone_streak,
                    int(r.is_first_green),
                    int(r.is_first_red),
                    r.regime_state,
                    r.role_state,
                    r.active_signal,
                    r.primary_signal,
                    json.dumps(r.secondary_signals),
                    int(r.scale_in_blocked),
                    r.effective_atr_multiplier,
                    r.raw_atr_stop,
                    r.adj_atr_stop,
                    r.tick_size,
                    r.board_lot,
                    r.recommended_shares,
                    r.position_value,
                    r.actual_risk_amount,
                    int(r.bull_div_memory_active),
                    r.bull_div_invalidation_low,
                    r.memory_bars_remaining,
                    int(r.corp_action_flagged_14d),
                    int(r.corp_action_ex_date_today),
                    int(r.corp_action_suppress_stop),
                    r.corp_action_badge,
                    r.summary_th,
                    r.updated_at_utc,
                ),
            )

        for sym, divs in divergences_by_symbol.items():
            for d in divs[-10:]:
                conn.execute(
                    """
                    INSERT INTO divergences_log (
                        symbol, div_id, div_type, label,
                        pivot1_time, pivot2_time, confirm_time,
                        pivot1_raw_price, pivot2_raw_price,
                        pivot1_rsi, pivot2_rsi, bars_between, zone_at_confirm
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(symbol, div_id) DO UPDATE SET
                        confirm_time = excluded.confirm_time,
                        pivot2_raw_price = excluded.pivot2_raw_price,
                        pivot2_rsi = excluded.pivot2_rsi,
                        zone_at_confirm = excluded.zone_at_confirm
                    """,
                    (
                        sym,
                        d.id,
                        d.type,
                        d.label,
                        d.pivot1_time,
                        d.pivot2_time,
                        d.confirm_time,
                        round(d.pivot1_raw_price, 2),
                        round(d.pivot2_raw_price, 2),
                        round(d.pivot1_rsi, 2),
                        round(d.pivot2_rsi, 2),
                        d.bars_between,
                        d.zone_at_confirm.upper(),
                    ),
                )

        conn.execute(
            "INSERT INTO pipeline_runs (ran_at_utc, source, symbols_processed) VALUES (?, ?, ?)",
            (datetime.now(timezone.utc).isoformat(timespec="seconds"), source, len(records)),
        )
        conn.commit()


def run_pipeline(
    *,
    source: Literal["yfinance", "sample"] = "yfinance",
    sink: Literal["postgres", "sqlite", "none"] = "postgres",
    market: Literal["ALL", "SET", "US"] = "ALL",
    preheat_bars: int = RECOMMENDED_PREHEAT_BARS,
    db_path: str = "data/cdc_signals.db",
    json_out: Optional[str] = None,
) -> list[PipelineSignalRecord]:
    """Execute the complete daily EOD signal pipeline (250-400 preheated bars -> DB Upsert)."""
    if not (MIN_PREHEAT_BARS <= preheat_bars <= RECOMMENDED_PREHEAT_BARS):
        raise ValueError(
            f"preheat_bars must be between {MIN_PREHEAT_BARS} and {RECOMMENDED_PREHEAT_BARS}"
        )

    records: list[PipelineSignalRecord] = []
    divergences_by_symbol: dict[str, list[DivergenceEvent]] = {}
    errors: list[str] = []

    if sink == "postgres":
        conn = get_postgres_conn()
        try:
            with conn.cursor() as cur:
                role_cfg, div_cfg = load_pg_settings(cur)
                symbols = load_pg_active_symbols(cur, None if market == "ALL" else market)
                print(
                    f"[Pipeline] Processing {len(symbols)} symbols "
                    f"(market={market}, source={source}, preheat={preheat_bars}, sink=postgres)"
                )
                for item in symbols:
                    try:
                        if source == "yfinance":
                            bars, yf_actions = fetch_ohlcv_yfinance(
                                item.symbol, item.market, preheat_bars=preheat_bars
                            )
                        else:
                            bars, yf_actions = _generate_sample_bars(
                                item, preheat_bars=preheat_bars
                            )

                        if len(bars) < MIN_PREHEAT_BARS:
                            print(
                                f"  [SKIP] {item.symbol}: insufficient preheat bars "
                                f"({len(bars)} < {MIN_PREHEAT_BARS})"
                            )
                            continue

                        db_actions = load_pg_corporate_actions(cur, item.symbol)
                        merged_actions = db_actions if db_actions else yf_actions

                        rec, snapshot, divs = evaluate_symbol(
                            item,
                            bars,
                            merged_actions,
                            div_config=div_cfg,
                            role_config=role_cfg,
                        )
                        upsert_pg_daily_ohlcv(cur, item.symbol, bars)
                        upsert_pg_indicator_state(cur, rec, snapshot)
                        upsert_pg_signals_log(cur, item.symbol, snapshot, tail_limit=30)
                        conn.commit()

                        records.append(rec)
                        divergences_by_symbol[item.symbol] = divs
                        print(f"  [OK] {item.symbol}: {rec.cdc_zone} | {rec.active_signal}")
                    except Exception as exc:
                        conn.rollback()
                        errors.append(f"{item.symbol} ({item.market}): {exc}")
                        print(f"  [ERROR] {item.symbol}: {exc}", file=sys.stderr)
        finally:
            conn.close()
    else:
        symbols = [w for w in DEFAULT_WATCHLIST if market == "ALL" or w.market == market]
        for item in symbols:
            try:
                if source == "yfinance":
                    bars, actions = fetch_ohlcv_yfinance(
                        item.symbol, item.market, preheat_bars=preheat_bars
                    )
                else:
                    bars, actions = _generate_sample_bars(item, preheat_bars=preheat_bars)

                if len(bars) < MIN_PREHEAT_BARS:
                    print(
                        f"  [SKIP] {item.symbol}: insufficient preheat bars "
                        f"({len(bars)} < {MIN_PREHEAT_BARS})"
                    )
                    continue

                rec, _, divs = evaluate_symbol(item, bars, actions)
                records.append(rec)
                divergences_by_symbol[item.symbol] = divs
            except Exception as exc:
                errors.append(f"{item.symbol} ({item.market}): {exc}")

        if sink == "sqlite":
            upsert_sqlite(Path(db_path), records, divergences_by_symbol, source=source)

    if json_out:
        out_path = Path(json_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        payload: dict[str, Any] = {
            "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source": source,
            "preheat_bars": preheat_bars,
            "count": len(records),
            "signals": [asdict(r) for r in records],
            "errors": errors,
        }
        out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    print(
        f"[CDC Signal Desk] Completed {len(records)} symbols "
        f"(source={source}, preheat={preheat_bars}, sink={sink}, errors={len(errors)})"
    )
    return records


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="CDC Signal Desk daily EOD runner (Preheating 400 bars -> DB Upsert)"
    )
    parser.add_argument(
        "market_pos",
        nargs="?",
        default=None,
        help="Optional positional market filter: SET | US | ALL (for GitHub Actions shorthand)",
    )
    parser.add_argument("--source", choices=("yfinance", "sample"), default="yfinance")
    parser.add_argument("--sink", choices=("postgres", "sqlite", "none"), default="postgres")
    parser.add_argument("--market", choices=("ALL", "SET", "US"), default=None)
    parser.add_argument("--bars", type=int, default=RECOMMENDED_PREHEAT_BARS)
    parser.add_argument("--db-path", default="data/cdc_signals.db")
    parser.add_argument("--json-out", default=None)
    args = parser.parse_args(argv)

    raw_mkt = (args.market or args.market_pos or "ALL").upper()
    resolved_market: Literal["ALL", "SET", "US"] = (
        "SET" if raw_mkt == "SET" else "US" if raw_mkt == "US" else "ALL"
    )

    run_pipeline(
        source=args.source,
        sink=args.sink,
        market=resolved_market,
        preheat_bars=args.bars,
        db_path=args.db_path,
        json_out=args.json_out,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
