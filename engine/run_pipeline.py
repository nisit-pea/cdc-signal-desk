"""GitHub Actions Daily EOD Runner (5Y History -> Phase 1 Enriched DB Upsert).

Strictly Web-Only Decision Support (.antigravityrules Section 1):
- Pure read / analyze / persist daily EOD signal pipeline (no real-money execution).
- Single source of truth: delegates math to `engine.indicators`, `engine.divergence`,
  `engine.state_machine`, `engine.market_rules`, `engine.regime`, `engine.stage_weekly`.

PostgreSQL Tables Supported (`--sink postgres`):
- Reads:  `user_settings`, `watchlist_symbols`, `corporate_actions`
- Writes: `corporate_actions`, `daily_ohlcv`, `indicator_states`, `signals_log`
"""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import sqlite3
import sys
from typing import Any, Literal, Optional, Sequence
from urllib.parse import quote

from .divergence import DivergenceConfig, DivergenceEvent, detect_non_repainting_divergences
from .hub_notifier import send_hub_alert
from .indicators import (
    MIN_PREHEAT_BARS,
    PHASE1_MAX_HISTORY_BARS,
    ComputedBar,
    OHLCVBar,
    compute_indicators,
)
from .market_rules import (
    CRYPTO_TICK_SIZE,
    CorporateActionEvent,
    CorporateActionGuardStatus,
    MarketCode,
    PositionSizingResult,
    calculate_position_size,
    compute_raw_atr_stop,
    evaluate_corporate_action_guard,
    evaluate_entry_blackout,
    get_tick_size,
    merge_corporate_actions,
)
from .mansfield_rs import compute_latest_mansfield_rs
from .regime import RegimeConfig, RegimeLabel, RegimePoint, compute_regime_series
from .stage_weekly import (
    WeeklyStageConfig,
    WeeklyStagePoint,
    WeeklySubstage,
    compute_weekly_stage_series,
)
from .state_machine import (
    BuyTriggerMode,
    RoleMachineConfig,
    RoleMachineSnapshot,
    run_role_based_state_machine,
)

MarketFilter = Literal["ALL", "SET", "US", "CRYPTO", "GOLD"]
GateMode = Literal["A", "B", "C", "D"]
SignalDirection = Literal["LONG", "SHORT", "NEUTRAL"]
GateStatus = Literal[
    "PASS",
    "CHOP_GATED",
    "STAGE_VETO",
    "BLACKOUT_XD",
    "BLACKOUT_SPLIT",
    "INSUFFICIENT_HISTORY",
]

_LONG_ENTRY_TYPES = frozenset({"BUY_SIGNAL", "FIRST_GREEN_BUY", "RE_ENTRY"})
_DEFAULT_HISTORY_PERIOD = "5y"
_DEFAULT_BATCH_SIZE = 25


@dataclass(frozen=True, slots=True)
class WatchlistSymbol:
    """Tracked SET, US, CRYPTO, or INDEX symbol definition."""

    symbol: str
    market: MarketCode  # Execution/calendar market (SET | US | CRYPTO)
    currency: Literal["THB", "USD"]
    yahoo_ticker: str
    is_tradable: bool = True
    qty_step: Optional[float] = None
    is_index: bool = False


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
    # Crypto (1D UTC closed bars)
    WatchlistSymbol("BTC-USD", "CRYPTO", "USD", "BTC-USD"),
    WatchlistSymbol("ETH-USD", "CRYPTO", "USD", "ETH-USD"),
    # Gold (COMEX Gold Futures GC=F, Mode A Long-Only)
    WatchlistSymbol("GC=F", "GOLD", "USD", "GC=F", qty_step=0.01),
)


@dataclass(frozen=True, slots=True)
class PipelineSettings:
    """Full strategy, capital, fee (1-way), WHT, and slippage settings from DB."""

    role_config: RoleMachineConfig = field(default_factory=RoleMachineConfig)
    div_config: DivergenceConfig = field(default_factory=DivergenceConfig)
    set_capital_thb: float = 566_000.0
    us_capital_usd: float = 18_350.0
    crypto_capital_usd: float = 4_780.0
    gold_capital_usd: float = 19_460.0
    usd_thb_rate: float = 34.5
    risk_per_trade_pct: float = 1.0
    max_position_pct: float = 20.0
    max_portfolio_risk_pct: float = 6.0
    set_risk_per_trade_pct: float = 1.0
    us_risk_per_trade_pct: float = 1.0
    crypto_risk_per_trade_pct: float = 0.5
    gold_risk_per_trade_pct: float = 1.0
    set_atr_stop_multiplier: float = 2.5
    us_atr_stop_multiplier: float = 2.5
    crypto_atr_stop_multiplier: float = 2.0
    gold_atr_stop_multiplier: float = 2.0
    set_commission_pct: float = 0.075
    us_commission_pct: float = 0.15
    crypto_commission_pct: float = 0.25
    gold_commission_pct: float = 0.10
    set_dividend_wht_pct: float = 10.0
    us_dividend_wht_pct: float = 15.0
    slippage_bps_set: int = 5
    slippage_bps_us: int = 5
    slippage_bps_crypto: int = 10
    slippage_bps_gold: int = 5
    round_set_lot: bool = True
    set_gate_mode: GateMode = "B"
    us_gate_mode: GateMode = "C"
    crypto_gate_mode: GateMode = "A"
    gold_gate_mode: GateMode = "B"

    def capital_for_market(self, market: MarketCode) -> float:
        if market == "SET":
            return self.set_capital_thb
        if market == "CRYPTO":
            return self.crypto_capital_usd
        if market == "GOLD":
            return self.gold_capital_usd
        return self.us_capital_usd

    def commission_pct_for_market(self, market: MarketCode) -> float:
        if market == "SET":
            return self.set_commission_pct
        if market == "CRYPTO":
            return self.crypto_commission_pct
        if market == "GOLD":
            return self.gold_commission_pct
        return self.us_commission_pct

    def slippage_bps_for_market(self, market: MarketCode) -> int:
        if market == "SET":
            return self.slippage_bps_set
        if market == "CRYPTO":
            return self.slippage_bps_crypto
        if market == "GOLD":
            return self.slippage_bps_gold
        return self.slippage_bps_us

    def gate_mode_for_market(self, market: MarketCode) -> GateMode:
        if market == "SET":
            return self.set_gate_mode
        if market == "US":
            return self.us_gate_mode
        if market == "CRYPTO":
            return self.crypto_gate_mode
        if market == "GOLD":
            return self.gold_gate_mode
        return "D"

    def risk_per_trade_pct_for_market(self, market: MarketCode) -> float:
        if market == "SET":
            return self.set_risk_per_trade_pct
        if market == "CRYPTO":
            return self.crypto_risk_per_trade_pct
        if market == "GOLD":
            return self.gold_risk_per_trade_pct
        return self.us_risk_per_trade_pct

    def atr_stop_multiplier_for_market(self, market: MarketCode) -> float:
        if market == "SET":
            return self.set_atr_stop_multiplier
        if market == "CRYPTO":
            return self.crypto_atr_stop_multiplier
        if market == "GOLD":
            return self.gold_atr_stop_multiplier
        return self.us_atr_stop_multiplier

    def role_config_for_market(self, market: MarketCode) -> RoleMachineConfig:
        stop_mult = max(0.5, float(self.atr_stop_multiplier_for_market(market)))
        caution_mult = max(0.5, float(self.role_config.bear_caution_atr_multiplier))
        if caution_mult >= stop_mult:
            caution_mult = max(0.5, round(stop_mult * 0.65, 2))
        return RoleMachineConfig(
            buy_trigger_mode=self.role_config.buy_trigger_mode,
            bull_memory_bars=self.role_config.bull_memory_bars,
            atr_multiplier=stop_mult,
            bear_caution_atr_multiplier=caution_mult,
            corp_action_guard_enabled=self.role_config.corp_action_guard_enabled,
        )


@dataclass(frozen=True, slots=True)
class EnrichedSignalLogRow:
    """Phase 1 enriched signal record ready for `signals_log` upsert."""

    symbol: str
    trade_date: str
    signal_type: str
    cdc_zone: str
    trigger_price: float
    suggested_stop_loss: Optional[float]
    rsi14: float
    atr14: float
    notes: str
    direction: SignalDirection
    is_executable: bool
    block_reason: Optional[str]
    weekly_stage: Optional[int]
    weekly_substage: Optional[WeeklySubstage]
    stage_size_mult: Optional[float]
    regime_label: Optional[RegimeLabel]
    chop14: Optional[float]
    er20: Optional[float]


@dataclass(frozen=True, slots=True)
class PipelineSignalRecord:
    """Flattened EOD signal record persisted to PostgreSQL / SQLite / JSON."""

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
    board_lot: int | float
    recommended_shares: int | float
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
    # Phase 1 fields
    chop14: Optional[float] = None
    er20: Optional[float] = None
    is_squeeze: Optional[bool] = None
    regime_label: Optional[RegimeLabel] = None
    weekly_bar_date: Optional[str] = None
    weekly_stage: Optional[int] = None
    weekly_substage: Optional[WeeklySubstage] = None
    ema30_w: Optional[float] = None
    ema30_slope_pct: Optional[float] = None
    dist_from_ma30_pct: Optional[float] = None
    s3_support_floor: Optional[float] = None
    intraweek_floor_breach: bool = False
    vol_ratio_w: Optional[float] = None
    stage_size_mult_long: Optional[float] = None
    stage_size_mult_short_study: Optional[float] = None
    gate_status: Optional[GateStatus] = None
    mansfield_rs: Optional[float] = None
    mansfield_rs_benchmark: Optional[str] = None


def _clamp_numeric(
    val: Optional[float], lo: float, hi: float, digits: int
) -> Optional[float]:
    if val is None or not math.isfinite(val):
        return None
    return round(min(hi, max(lo, float(val))), digits)


def _fmt_hub_price(value: float, currency: str) -> str:
    if currency == "THB":
        return f"฿{value:,.2f}"
    if 0 < abs(value) < 1:
        return f"${value:.6f}".rstrip("0").rstrip(".")
    return f"${value:,.2f}"


def _notify_new_trade_signals(
    signals: Sequence[tuple[WatchlistSymbol, PipelineSignalRecord, EnrichedSignalLogRow]],
) -> None:
    """Group newly inserted executable BUY/SELL signals by market and push to Hub."""
    if not signals:
        return

    grouped: dict[MarketCode, list[tuple[WatchlistSymbol, PipelineSignalRecord, EnrichedSignalLogRow]]] = {}
    for entry in signals:
        grouped.setdefault(entry[0].market, []).append(entry)

    app_id = os.getenv("HUB_APP_ID", "cdc-signal-desk").strip() or "cdc-signal-desk"
    app_public_url = (
        os.getenv("APP_PUBLIC_URL", "https://cdc-signal-desk.vercel.app").strip().rstrip("/")
    )

    for mkt, group in grouped.items():
        try:
            # ให้ SELL (EXIT_SIGNAL) ขึ้นก่อน BUY และเรียงตาม symbol
            ordered = sorted(
                group,
                key=lambda x: (0 if x[2].signal_type == "EXIT_SIGNAL" else 1, x[2].symbol),
            )
            buy_count = sum(1 for _, _, r in ordered if r.signal_type in _LONG_ENTRY_TYPES)
            sell_count = sum(1 for _, _, r in ordered if r.signal_type == "EXIT_SIGNAL")
            alert_status = "critical" if sell_count > 0 else "warning"
            latest_date = max(r.trade_date for _, _, r in ordered)

            sig_keys = sorted(f"{r.symbol}:{r.trade_date}:{r.signal_type}" for _, _, r in ordered)
            sig_hash = hashlib.sha256(",".join(sig_keys).encode("utf-8")).hexdigest()[:16]
            dedup_key = f"{app_id}:signals:{mkt}:{latest_date}:{sig_hash}"[:128]

            if len(ordered) == 1:
                item0, _, r0 = ordered[0]
                action_th = "ขายออก" if r0.signal_type == "EXIT_SIGNAL" else "เข้าซื้อ"
                summary = (
                    f"สัญญาณ{action_th}ใหม่ ({mkt}): {r0.symbol} [{r0.signal_type}] "
                    f"@ {_fmt_hub_price(r0.trigger_price, item0.currency)} ({r0.trade_date})"
                )[:300]
            else:
                parts: list[str] = []
                if buy_count > 0:
                    parts.append(f"ซื้อ {buy_count}")
                if sell_count > 0:
                    parts.append(f"ขาย {sell_count}")
                summary = (
                    f"สัญญาณใหม่ตลาด {mkt} {len(ordered)} รายการ ({' / '.join(parts)}) ณ {latest_date}"
                )[:300]

            metrics: list[dict[str, Any]] = []
            if buy_count > 0:
                metrics.append(
                    {"key": "buy_signals", "label": "สัญญาณซื้อใหม่", "value": buy_count, "unit": "ตัว"}
                )
            if sell_count > 0:
                metrics.append(
                    {"key": "sell_signals", "label": "สัญญาณขายใหม่", "value": sell_count, "unit": "ตัว"}
                )

            items: list[dict[str, Any]] = []
            for it, _, r in ordered[:20]:
                is_sell = r.signal_type == "EXIT_SIGNAL"
                action_tag = "SELL" if is_sell else "BUY"
                detail_parts = [f"Zone: {r.cdc_zone}"]
                if not is_sell and r.suggested_stop_loss is not None:
                    detail_parts.append(f"Stop: {_fmt_hub_price(r.suggested_stop_loss, it.currency)}")
                detail_parts.append(f"RSI: {r.rsi14:.1f}")
                if r.weekly_substage:
                    detail_parts.append(f"S{r.weekly_substage}")
                if r.regime_label:
                    detail_parts.append(r.regime_label)
                detail_parts.append(f"Date: {r.trade_date}")

                deep_link = f"{app_public_url}/stock/{quote(r.symbol, safe='-._~')}"
                item_obj: dict[str, Any] = {
                    "id": f"{r.symbol}:{r.signal_type}:{r.trade_date}"[:64],
                    "severity": "critical" if is_sell else "warning",
                    "title": f"[{action_tag}] {r.symbol} — {r.signal_type} @ {_fmt_hub_price(r.trigger_price, it.currency)}"[:200],
                    "detail": " | ".join(detail_parts)[:500],
                    "action_required": True,
                    "occurred_at": f"{r.trade_date}T00:00:00Z",
                }
                if len(deep_link) <= 512:
                    item_obj["deep_link"] = deep_link
                items.append(item_obj)

            result = send_hub_alert(
                status=alert_status,
                dedup_key=dedup_key,
                summary=summary,
                cooldown_minutes=60,
                metrics=metrics,
                items=items,
            )
            if result.get("skipped"):
                print(f"  [HUB] Skipped {mkt} signal alert ({result.get('error')})")
            elif result.get("ok"):
                print(f"  [HUB] Sent {mkt} signal alert ({len(ordered)} signal(s))")
            else:
                print(
                    f"  [WARN] [HUB] Failed {mkt} signal alert: HTTP {result.get('http_status')} {result.get('body')}",
                    file=sys.stderr,
                )
        except Exception as exc:
            print(f"  [WARN] [HUB] Alert error for market={mkt}: {exc}", file=sys.stderr)


def to_yahoo_ticker(symbol: str, market: str) -> str:
    """Normalize DB symbol to Yahoo Finance ticker (append `.BK` for SET equities)."""
    clean = symbol.strip().upper()
    if market == "SET" and not clean.endswith(".BK") and not clean.startswith("^"):
        return f"{clean}.BK"
    return clean


def resolve_symbol_calendar(
    symbol: str, db_market: str, currency: str = "USD"
) -> tuple[MarketCode, Literal["THB", "USD"], bool]:
    """Map DB market (`SET`/`US`/`CRYPTO`/`INDEX`) to execution calendar & currency."""
    mkt = db_market.strip().upper()
    sym = symbol.strip().upper()
    curr = currency.strip().upper()
    if mkt == "CRYPTO":
        return "CRYPTO", "USD", False
    if mkt == "GOLD":
        return "GOLD", "USD", False
    if mkt == "SET":
        return "SET", "THB", False
    if mkt == "INDEX":
        if sym.endswith(".BK") or curr == "THB":
            return "SET", "THB", True
        return "US", "USD", True
    return "US", "USD", False


def _market_is_still_open_utc(market: str, now_utc: datetime) -> bool:
    """Return True if today's UTC bar should be considered unclosed.

    - CRYPTO (24/7): Always True (today's UTC bar closes only at next 00:00 UTC).
    - SET close: 16:30 ICT = 09:30 UTC (Mon-Fri, guard until 09:45 UTC).
    - US close:  16:00 ET  ~ 21:00 UTC (Mon-Fri, conservative EST guard until 21:15 UTC).
    """
    mkt = market.strip().upper()
    if mkt == "CRYPTO":
        return True
    if now_utc.weekday() >= 5:
        return False
    if mkt == "SET":
        return (now_utc.hour, now_utc.minute) < (9, 45)
    if mkt == "GOLD":
        # COMEX Gold settles ~17:00 ET (22:00 UTC EST); conservative guard until 22:15 UTC
        return (now_utc.hour, now_utc.minute) < (22, 15)
    return (now_utc.hour, now_utc.minute) < (21, 15)


def should_drop_unclosed_bar(
    trade_date_iso: str, market: str, now_utc: datetime
) -> bool:
    """Closed-bar guard: drop unclosed today/future bars (CRYPTO always drops >= today UTC)."""
    today_iso = now_utc.date().isoformat()
    mkt = market.strip().upper()
    if mkt == "CRYPTO":
        return trade_date_iso >= today_iso
    if _market_is_still_open_utc(mkt, now_utc):
        return trade_date_iso >= today_iso
    return trade_date_iso > today_iso


def _normalize_gate_mode(raw: Any, default: GateMode = "D") -> GateMode:
    val = str(raw or "").strip().upper()
    if val in ("A", "B", "C", "D"):
        return val  # type: ignore[return-value]
    return default


def evaluate_long_gate_status(
    trade_date: str,
    market: MarketCode,
    regime_pt: Optional[RegimePoint],
    stage_pt: Optional[WeeklyStagePoint],
    corporate_actions: Sequence[CorporateActionEvent],
    gate_mode: GateMode = "D",
) -> GateStatus:
    """Evaluate combined Phase 1 long-entry gate status under Per-Market Gate Policy (A/B/C/D).

    - A (CDC Baseline):  Skip Weekly Stage veto & Regime CHOP gate (Blackout still applies to SET/US)
    - B (+Weekly Stage): Enforce Weekly Stage veto & sizing; skip Regime CHOP gate
    - C (+Regime Gate):  Enforce Regime CHOP gate; skip Weekly Stage veto
    - D (+Stage +Regime): Enforce both Weekly Stage and Regime Gate (default for backward compat)
    """
    mode = _normalize_gate_mode(gate_mode, "D")
    use_stage = mode in ("B", "D")
    use_regime = mode in ("C", "D")

    if use_stage and (
        stage_pt is None
        or stage_pt.weekly_stage is None
        or stage_pt.stage_size_mult_long is None
    ):
        return "INSUFFICIENT_HISTORY"

    if use_regime and (regime_pt is None or regime_pt.regime_label is None):
        return "INSUFFICIENT_HISTORY"

    blackout = evaluate_entry_blackout(trade_date, corporate_actions, market)
    if blackout is not None:
        return blackout

    if use_stage and stage_pt is not None and stage_pt.stage_size_mult_long is not None:
        if stage_pt.stage_size_mult_long <= 0.0:
            return "STAGE_VETO"

    if use_regime and regime_pt is not None and regime_pt.regime_label == "CHOP":
        return "CHOP_GATED"

    return "PASS"


def _short_study_block_reason(
    is_tradable: bool,
    regime_pt: Optional[RegimePoint],
    stage_pt: Optional[WeeklyStagePoint],
) -> str:
    if not is_tradable:
        return "NON_TRADABLE"
    if (
        stage_pt is None
        or stage_pt.weekly_stage is None
        or stage_pt.stage_size_mult_short_study is None
        or regime_pt is None
        or regime_pt.regime_label is None
    ):
        return "STUDY_ONLY:INSUFFICIENT_HISTORY"
    if stage_pt.stage_size_mult_short_study <= 0.0:
        return "STUDY_ONLY:STAGE_VETO"
    if regime_pt.regime_label == "CHOP":
        return "STUDY_ONLY:CHOP_GATED"
    return "STUDY_ONLY"


def build_signal_log_rows(
    symbol: str,
    market: MarketCode,
    is_tradable: bool,
    snapshot: RoleMachineSnapshot,
    regime_series: Sequence[RegimePoint],
    stage_series: Sequence[WeeklyStagePoint],
    corporate_actions: Sequence[CorporateActionEvent],
    *,
    tail_limit: int = 100,
    gate_mode: GateMode = "D",
) -> list[EnrichedSignalLogRow]:
    """Build enriched `signals_log` rows plus companion `FIRST_RED_SHORT_STUDY` records."""
    if not snapshot.signals_log:
        return []

    regime_by_date = {r.time: r for r in regime_series}
    stage_by_date = {s.time: s for s in stage_series}
    actions_for_gate: Sequence[CorporateActionEvent] = (
        () if market in ("CRYPTO", "GOLD") else corporate_actions
    )
    price_digits = 8 if market == "CRYPTO" else 4
    atr_digits = 8 if market == "CRYPTO" else 6

    dedup: dict[tuple[str, str], EnrichedSignalLogRow] = {}
    mode = _normalize_gate_mode(gate_mode, "D")
    use_stage = mode in ("B", "D")

    for sig in snapshot.signals_log[-tail_limit:]:
        r_pt = regime_by_date.get(sig.trade_date)
        s_pt = stage_by_date.get(sig.trade_date)
        gate = evaluate_long_gate_status(
            sig.trade_date, market, r_pt, s_pt, actions_for_gate, gate_mode=mode
        )

        w_stage = s_pt.weekly_stage if s_pt else None
        w_sub = s_pt.weekly_substage if s_pt else None
        long_mult = (s_pt.stage_size_mult_long if s_pt else None) if use_stage else 1.0
        short_mult = s_pt.stage_size_mult_short_study if s_pt else None
        r_label = r_pt.regime_label if r_pt else None
        chop_val = r_pt.chop14 if r_pt else None
        er_val = r_pt.er20 if r_pt else None

        direction: SignalDirection
        is_exec: bool
        block_reason: Optional[str]
        if sig.signal_type in _LONG_ENTRY_TYPES:
            direction = "LONG"
            if not is_tradable:
                is_exec, block_reason = False, "NON_TRADABLE"
            elif gate != "PASS":
                is_exec, block_reason = False, gate
            else:
                is_exec, block_reason = True, None
        elif sig.signal_type == "EXIT_SIGNAL":
            direction = "LONG"
            # Exits on tradable symbols are never blocked by blackout/veto/chop
            if not is_tradable:
                is_exec, block_reason = False, "NON_TRADABLE"
            else:
                is_exec, block_reason = True, None
        else:
            direction = "NEUTRAL"
            is_exec, block_reason = False, "CAUTION_ONLY"

        dedup[(sig.trade_date, sig.signal_type)] = EnrichedSignalLogRow(
            symbol=symbol,
            trade_date=sig.trade_date,
            signal_type=sig.signal_type,
            cdc_zone=sig.cdc_zone.upper(),
            trigger_price=round(sig.trigger_price, price_digits),
            suggested_stop_loss=(
                round(sig.suggested_stop_loss, price_digits)
                if sig.suggested_stop_loss is not None
                else None
            ),
            rsi14=round(sig.rsi14, 4),
            atr14=round(sig.atr14, atr_digits),
            notes=sig.notes,
            direction=direction,
            is_executable=is_exec,
            block_reason=block_reason,
            weekly_stage=w_stage,
            weekly_substage=w_sub,
            stage_size_mult=long_mult,
            regime_label=r_label,
            chop14=chop_val,
            er20=er_val,
        )

        if sig.signal_type == "EXIT_SIGNAL":
            dedup[(sig.trade_date, "FIRST_RED_SHORT_STUDY")] = EnrichedSignalLogRow(
                symbol=symbol,
                trade_date=sig.trade_date,
                signal_type="FIRST_RED_SHORT_STUDY",
                cdc_zone=sig.cdc_zone.upper(),
                trigger_price=round(sig.trigger_price, price_digits),
                suggested_stop_loss=None,
                rsi14=round(sig.rsi14, 4),
                atr14=round(sig.atr14, atr_digits),
                notes="First Red — บันทึกศึกษาฝั่ง Short (Study-Only, ไม่ส่งออเดอร์)",
                direction="SHORT",
                is_executable=False,
                block_reason=_short_study_block_reason(is_tradable, r_pt, s_pt),
                weekly_stage=w_stage,
                weekly_substage=w_sub,
                stage_size_mult=short_mult,
                regime_label=r_label,
                chop14=chop_val,
                er20=er_val,
            )

    return [dedup[k] for k in sorted(dedup.keys())]


def _chunk_sequence(items: Sequence[Any], chunk_size: int) -> list[list[Any]]:
    """Split a sequence into fixed-size chunks (chunk_size >= 1)."""
    size = max(1, int(chunk_size))
    return [list(items[i : i + size]) for i in range(0, len(items), size)]


def _extract_ticker_frame(raw: Any, yahoo_sym: str, single_ticker: bool, pd: Any) -> Any:
    """Safely extract a single-ticker DataFrame from a `yf.download` result."""
    if raw is None or raw.empty:
        return None
    if isinstance(raw.columns, pd.MultiIndex):
        lvl0 = raw.columns.get_level_values(0)
        if yahoo_sym in lvl0:
            sub = raw[yahoo_sym]
            return sub if not sub.empty else None
        lvl1 = raw.columns.get_level_values(1)
        if yahoo_sym in lvl1:
            sub = raw.xs(yahoo_sym, axis=1, level=1)
            return sub if not sub.empty else None
        if single_ticker:
            sub = raw.copy()
            sub.columns = raw.columns.get_level_values(0)
            return sub
        return None
    return raw if single_ticker else None


def _parse_yfinance_ohlcv_frame(
    raw: Any,
    market: str,
    *,
    yahoo_sym: str,
    preheat_bars: int = PHASE1_MAX_HISTORY_BARS,
    drop_unclosed_today: bool = True,
    now_utc: Optional[datetime] = None,
) -> list[OHLCVBar]:
    """Parse a single-ticker yfinance DataFrame into deduplicated closed OHLCV bars."""
    import pandas as pd  # type: ignore[import-not-found]

    if raw is None or raw.empty:
        return []

    frame = raw.copy()
    if isinstance(frame.columns, pd.MultiIndex):
        frame.columns = frame.columns.get_level_values(0)

    required_cols = ["Open", "High", "Low", "Close", "Adj Close", "Volume"]
    missing = [c for c in required_cols if c not in frame.columns]
    if missing:
        raise RuntimeError(f"{yahoo_sym}: missing yfinance columns {missing}")

    df = frame[required_cols].dropna(subset=required_cols).copy()
    df = df[(df["Close"] > 0) & (df["Adj Close"] > 0)]
    if df.empty:
        return []

    df = df.sort_index()
    mkt = market.strip().upper()
    ref_utc = now_utc or datetime.now(timezone.utc)

    dedup: dict[str, OHLCVBar] = {}
    for idx, o, h, lo, c, ac, vol in zip(
        df.index,
        df["Open"].to_numpy(dtype=float),
        df["High"].to_numpy(dtype=float),
        df["Low"].to_numpy(dtype=float),
        df["Close"].to_numpy(dtype=float),
        df["Adj Close"].to_numpy(dtype=float),
        df["Volume"].to_numpy(dtype=float),
    ):
        trade_d = pd.Timestamp(idx).date().isoformat()
        if drop_unclosed_today and should_drop_unclosed_bar(trade_d, mkt, ref_utc):
            continue
        if not (math.isfinite(c) and math.isfinite(ac) and c > 0.0 and ac > 0.0):
            continue

        adj_ratio = ac / c
        safe_vol = max(0.0, float(vol)) if math.isfinite(vol) else 0.0
        dedup[trade_d] = OHLCVBar(
            time=trade_d,
            open=float(o),
            high=float(h),
            low=float(lo),
            close=float(c),
            adj_open=float(o) * adj_ratio,
            adj_high=float(h) * adj_ratio,
            adj_low=float(lo) * adj_ratio,
            adj_close=float(ac),
            volume=round(safe_vol, 4),
        )

    sorted_bars = [dedup[k] for k in sorted(dedup.keys())]
    if len(sorted_bars) > preheat_bars:
        sorted_bars = sorted_bars[-preheat_bars:]
    return sorted_bars


def _extract_actions_from_frame(
    raw: Any,
    market: str,
    min_bar_date: str,
) -> Optional[list[CorporateActionEvent]]:
    """Extract XD/SPLIT actions directly from a yfinance DataFrame if action columns exist."""
    import pandas as pd  # type: ignore[import-not-found]

    if raw is None or raw.empty:
        return None
    frame = raw
    if isinstance(frame.columns, pd.MultiIndex):
        frame = frame.copy()
        frame.columns = frame.columns.get_level_values(0)

    has_div = "Dividends" in frame.columns
    has_split = "Stock Splits" in frame.columns
    if not has_div and not has_split:
        return None

    mkt = market.strip().upper()
    currency_sym = "฿" if mkt == "SET" else "$"
    actions: list[CorporateActionEvent] = []

    if has_div:
        div_series = frame["Dividends"].dropna()
        for idx, raw_val in div_series.items():
            div_val = float(raw_val or 0.0)
            if not (math.isfinite(div_val) and div_val > 0.0):
                continue
            ex_iso = pd.Timestamp(idx).date().isoformat()
            if ex_iso < min_bar_date:
                continue
            actions.append(
                CorporateActionEvent(
                    type="XD",
                    ex_date=ex_iso,
                    detail=f"{currency_sym}{div_val:.2f}/sh",
                    raw_drop_amount=round(div_val, 4),
                    source="YFINANCE",
                )
            )

    if has_split:
        split_series = frame["Stock Splits"].dropna()
        for idx, raw_val in split_series.items():
            split_val = float(raw_val or 0.0)
            if not (math.isfinite(split_val) and split_val > 0.0):
                continue
            ex_iso = pd.Timestamp(idx).date().isoformat()
            if ex_iso < min_bar_date:
                continue
            actions.append(
                CorporateActionEvent(
                    type="SPLIT",
                    ex_date=ex_iso,
                    detail=f"{split_val:g}:1",
                    split_factor=round(split_val, 4),
                    source="YFINANCE",
                )
            )

    actions.sort(key=lambda a: (a.ex_date, a.type))
    return actions


def _fetch_yfinance_corporate_actions(
    symbol: str,
    yahoo_sym: str,
    market: str,
    min_bar_date: str,
) -> list[CorporateActionEvent]:
    """Fallback per-symbol fetch for Dividends & Stock Splits via `yf.Ticker().actions`."""
    try:
        import pandas as pd  # type: ignore[import-not-found]
        import yfinance as yf  # type: ignore[import-not-found]
    except ImportError:
        return []

    mkt = market.strip().upper()
    actions: list[CorporateActionEvent] = []
    try:
        act_df = yf.Ticker(yahoo_sym).actions
        if act_df is not None and not act_df.empty:
            currency_sym = "฿" if mkt == "SET" else "$"
            for idx, arow in act_df.iterrows():
                ex_iso = pd.Timestamp(idx).date().isoformat()
                if ex_iso < min_bar_date:
                    continue
                div_val = float(arow.get("Dividends", 0.0) or 0.0)
                split_val = float(arow.get("Stock Splits", 0.0) or 0.0)
                if math.isfinite(div_val) and div_val > 0.0:
                    actions.append(
                        CorporateActionEvent(
                            type="XD",
                            ex_date=ex_iso,
                            detail=f"{currency_sym}{div_val:.2f}/sh",
                            raw_drop_amount=round(div_val, 4),
                            source="YFINANCE",
                        )
                    )
                if math.isfinite(split_val) and split_val > 0.0:
                    actions.append(
                        CorporateActionEvent(
                            type="SPLIT",
                            ex_date=ex_iso,
                            detail=f"{split_val:g}:1",
                            split_factor=round(split_val, 4),
                            source="YFINANCE",
                        )
                    )
    except Exception as exc:
        print(f"  [WARN] {symbol}: corporate actions fetch skipped ({exc})", file=sys.stderr)
    return actions


def fetch_ohlcv_yfinance(
    symbol: str,
    market: str,
    *,
    period: str = _DEFAULT_HISTORY_PERIOD,
    preheat_bars: int = PHASE1_MAX_HISTORY_BARS,
    drop_unclosed_today: bool = True,
    now_utc: Optional[datetime] = None,
) -> tuple[list[OHLCVBar], list[CorporateActionEvent]]:
    """Fetch 5y daily OHLCV via `yfinance` (`auto_adjust=False`) with closed-bar guard."""
    try:
        import yfinance as yf  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "Missing optional packages for --source yfinance. "
            "Install via virtual env: pip install -r engine/requirements.txt"
        ) from exc

    mkt = market.strip().upper()
    yahoo_sym = to_yahoo_ticker(symbol, mkt)
    raw = yf.download(
        yahoo_sym,
        period=period,
        interval="1d",
        auto_adjust=False,
        actions=True,
        progress=False,
    )
    if raw is None or raw.empty:
        return [], []

    sorted_bars = _parse_yfinance_ohlcv_frame(
        raw,
        mkt,
        yahoo_sym=yahoo_sym,
        preheat_bars=preheat_bars,
        drop_unclosed_today=drop_unclosed_today,
        now_utc=now_utc,
    )
    if not sorted_bars or mkt in ("CRYPTO", "GOLD") or yahoo_sym.startswith("^"):
        return sorted_bars, []

    min_bar_date = sorted_bars[0].time
    inline_actions = _extract_actions_from_frame(raw, mkt, min_bar_date)
    if inline_actions is not None:
        return sorted_bars, inline_actions
    return sorted_bars, _fetch_yfinance_corporate_actions(symbol, yahoo_sym, mkt, min_bar_date)


def fetch_ohlcv_yfinance_batch(
    items: Sequence[WatchlistSymbol],
    *,
    period: str = _DEFAULT_HISTORY_PERIOD,
    preheat_bars: int = PHASE1_MAX_HISTORY_BARS,
    batch_size: int = _DEFAULT_BATCH_SIZE,
    drop_unclosed_today: bool = True,
    now_utc: Optional[datetime] = None,
) -> dict[str, tuple[list[OHLCVBar], list[CorporateActionEvent]]]:
    """Batch-download OHLCV + inline actions via `yf.download` in chunks (scales to SET100/US100).

    Any symbol missing or empty in a batch chunk is left absent so the caller can fall back
    to single-symbol `fetch_ohlcv_yfinance` with full per-symbol error reporting.
    """
    if not items:
        return {}
    try:
        import pandas as pd  # type: ignore[import-not-found]
        import yfinance as yf  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "Missing optional packages for --source yfinance. "
            "Install via virtual env: pip install -r engine/requirements.txt"
        ) from exc

    ref_utc = now_utc or datetime.now(timezone.utc)
    results: dict[str, tuple[list[OHLCVBar], list[CorporateActionEvent]]] = {}

    for chunk in _chunk_sequence(items, batch_size):
        tickers = [it.yahoo_ticker for it in chunk]
        single_ticker = len(tickers) == 1
        try:
            raw = yf.download(
                tickers=tickers[0] if single_ticker else tickers,
                period=period,
                interval="1d",
                auto_adjust=False,
                actions=True,
                group_by="ticker",
                threads=True,
                progress=False,
            )
        except Exception as exc:
            print(
                f"  [WARN] Batch download failed for {len(chunk)} ticker(s) ({exc}); "
                "falling back to per-symbol fetch",
                file=sys.stderr,
            )
            continue

        if raw is None or raw.empty:
            continue

        for it in chunk:
            try:
                sub = _extract_ticker_frame(raw, it.yahoo_ticker, single_ticker, pd)
                if sub is None:
                    continue
                bars = _parse_yfinance_ohlcv_frame(
                    sub,
                    it.market,
                    yahoo_sym=it.yahoo_ticker,
                    preheat_bars=preheat_bars,
                    drop_unclosed_today=drop_unclosed_today,
                    now_utc=ref_utc,
                )
                if not bars:
                    continue
                if it.market in ("CRYPTO", "GOLD") or it.yahoo_ticker.startswith("^") or it.is_index:
                    actions: list[CorporateActionEvent] = []
                else:
                    min_bar_date = bars[0].time
                    inline = _extract_actions_from_frame(sub, it.market, min_bar_date)
                    actions = (
                        inline
                        if inline is not None
                        else _fetch_yfinance_corporate_actions(
                            it.symbol, it.yahoo_ticker, it.market, min_bar_date
                        )
                    )
                results[it.symbol] = (bars, actions)
            except Exception as exc:
                print(
                    f"  [WARN] {it.symbol}: batch parse skipped ({exc}); will retry individually",
                    file=sys.stderr,
                )

    return results


def _generate_sample_bars(
    item: WatchlistSymbol,
    preheat_bars: int = PHASE1_MAX_HISTORY_BARS,
    end_date_iso: Optional[str] = None,
) -> tuple[list[OHLCVBar], list[CorporateActionEvent]]:
    """Deterministic multi-year sample generator for offline CI & dry-run verification."""
    cursor = date.fromisoformat(end_date_iso) if end_date_iso else date.today()
    is_crypto = item.market == "CRYPTO"
    dates: list[str] = []
    while len(dates) < preheat_bars:
        if is_crypto or cursor.weekday() < 5:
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
        "BTC-USD": 65_000.0,
        "ETH-USD": 3_200.0,
        "GC=F": 2_650.0,
    }
    price = base_map.get(item.symbol, 50.0)
    vol_pct = 0.024 if is_crypto else (0.012 if item.market == "SET" else 0.016)
    min_px = CRYPTO_TICK_SIZE if is_crypto else 1.0

    bars: list[OHLCVBar] = []
    for i, d_str in enumerate(dates):
        regime = 0.0007 if (i // 75) % 2 == 0 else -0.0004
        ret = regime + (rand_unit() - 0.5) * vol_pct * 2.0
        adj_close = max(min_px, price * (1.0 + ret))
        adj_open = price + (adj_close - price) * (0.2 + rand_unit() * 0.25)
        body_hi = max(adj_open, adj_close)
        body_lo = min(adj_open, adj_close)
        adj_high = body_hi * (1.0 + rand_unit() * vol_pct * 0.8)
        adj_low = max(min_px, body_lo * (1.0 - rand_unit() * vol_pct * 0.8))

        if is_crypto:
            raw_open = round(adj_open, 8)
            raw_high = round(adj_high, 8)
            raw_low = round(adj_low, 8)
            raw_close = round(adj_close, 8)
            adj_digits = 8
        else:
            tick = get_tick_size(adj_close, item.market)
            raw_close = max(tick, round(round(adj_close / tick) * tick, 2))
            raw_open = max(tick, round(round(adj_open / tick) * tick, 2))
            raw_high = max(raw_open, raw_close, round(round(adj_high / tick) * tick, 2))
            raw_low = min(raw_open, raw_close, max(tick, round(round(adj_low / tick) * tick, 2)))
            adj_digits = 4

        bars.append(
            OHLCVBar(
                time=d_str,
                open=raw_open,
                high=raw_high,
                low=raw_low,
                close=raw_close,
                adj_open=round(adj_open, adj_digits),
                adj_high=round(adj_high, adj_digits),
                adj_low=round(adj_low, adj_digits),
                adj_close=round(adj_close, adj_digits),
                volume=int(5_000_000 * (0.6 + rand_unit() * 0.9)),
            )
        )
        price = adj_close

    actions: list[CorporateActionEvent] = []
    if not is_crypto and item.symbol == "ADVANC":
        ex_d = (date.fromisoformat(dates[-1]) + timedelta(days=7)).isoformat()
        actions.append(
            CorporateActionEvent(type="XD", ex_date=ex_d, detail="฿4.80/sh", raw_drop_amount=4.8)
        )
    elif not is_crypto and item.symbol == "CPALL":
        actions.append(
            CorporateActionEvent(
                type="XD", ex_date=dates[-1], detail="฿2.50/sh", raw_drop_amount=2.5
            )
        )

    return bars, actions


def evaluate_symbol_phase1(
    item: WatchlistSymbol,
    bars: Sequence[OHLCVBar],
    corporate_actions: Sequence[CorporateActionEvent],
    *,
    set_capital_thb: float = 1_000_000.0,
    us_capital_usd: float = 10_000.0,
    crypto_capital_usd: float = 10_000.0,
    gold_capital_usd: float = 10_000.0,
    risk_per_trade_pct: float = 1.5,
    max_position_pct: float = 20.0,
    round_set_lot: bool = True,
    div_config: Optional[DivergenceConfig] = None,
    role_config: Optional[RoleMachineConfig] = None,
    regime_config: Optional[RegimeConfig] = None,
    stage_config: Optional[WeeklyStageConfig] = None,
    benchmark_bars: Optional[Sequence[OHLCVBar]] = None,
    benchmark_symbol: Optional[str] = None,
    gate_mode: GateMode = "D",
) -> tuple[
    PipelineSignalRecord,
    RoleMachineSnapshot,
    list[DivergenceEvent],
    list[RegimePoint],
    list[WeeklyStagePoint],
]:
    """Run full zero-drift baseline + Phase 1 pipeline for a single symbol."""
    if len(bars) < MIN_PREHEAT_BARS:
        raise ValueError(
            f"{item.symbol}: requires >= {MIN_PREHEAT_BARS} preheated daily bars, got {len(bars)}"
        )

    r_cfg = role_config or RoleMachineConfig()
    is_crypto = item.market == "CRYPTO"
    min_floor = CRYPTO_TICK_SIZE if is_crypto else 0.01
    price_digits = 8 if is_crypto else 4
    ind_digits = 8 if is_crypto else 6

    computed: list[ComputedBar] = compute_indicators(
        bars,
        ema_fast_period=12,
        ema_slow_period=26,
        rsi_period=14,
        atr_period=14,
        atr_multiplier=r_cfg.atr_multiplier,
        min_stop_floor=min_floor,
    )
    divergences = detect_non_repainting_divergences(computed, div_config or DivergenceConfig())
    active_actions: Sequence[CorporateActionEvent] = (
        () if item.market in ("CRYPTO", "GOLD") else corporate_actions
    )
    ex_date_set = {a.ex_date for a in active_actions}
    role_snapshot = run_role_based_state_machine(
        computed,
        divergences,
        r_cfg,
        market=item.market,
        ex_dates=ex_date_set,
    )

    regime_series = compute_regime_series(bars, regime_config)
    stage_series = compute_weekly_stage_series(bars, item.market, stage_config)

    latest = computed[-1]
    prev = computed[-2] if len(computed) >= 2 else latest
    latest_regime = regime_series[-1]
    latest_stage = stage_series[-1]

    zone_streak = 1
    for i in range(len(computed) - 2, -1, -1):
        if computed[i].zone == latest.zone:
            zone_streak += 1
        else:
            break

    eff_atr = latest.atr if latest.atr is not None else latest.adj_close * 0.025
    adj_stop = max(min_floor, latest.adj_close - eff_atr * role_snapshot.effective_atr_multiplier)
    raw_stop = compute_raw_atr_stop(
        raw_close=latest.close,
        adj_close=latest.adj_close,
        atr_adj=eff_atr,
        atr_multiplier=role_snapshot.effective_atr_multiplier,
        market=item.market,
    )

    guard: CorporateActionGuardStatus = evaluate_corporate_action_guard(
        latest_date=latest.time,
        actions=active_actions,
        raw_close=latest.close,
        raw_stop_loss=raw_stop,
        adj_close=latest.adj_close,
        adj_stop_loss=adj_stop,
    )

    capital = (
        set_capital_thb
        if item.market == "SET"
        else (
            crypto_capital_usd
            if is_crypto
            else (gold_capital_usd if item.market == "GOLD" else us_capital_usd)
        )
    )
    sizing: PositionSizingResult = calculate_position_size(
        raw_entry_price=latest.close,
        raw_stop_loss=raw_stop,
        portfolio_capital=capital,
        risk_per_trade_pct=risk_per_trade_pct,
        max_position_pct=max_position_pct,
        market=item.market,
        enforce_set_lot=round_set_lot,
        scale_in_blocked=role_snapshot.scale_in_blocked or not item.is_tradable,
        qty_step=item.qty_step,
    )

    change_pct = ((latest.close - prev.close) / prev.close * 100.0) if prev.close > 0 else 0.0
    gate = evaluate_long_gate_status(
        latest.time, item.market, latest_regime, latest_stage, active_actions, gate_mode=gate_mode
    )
    mrs_val: Optional[float] = None
    mrs_bench: Optional[str] = None
    if (
        benchmark_bars
        and benchmark_symbol
        and not item.is_index
        and item.symbol.upper() != benchmark_symbol.upper()
    ):
        mrs_val = _clamp_numeric(
            compute_latest_mansfield_rs(bars, benchmark_bars, item.market),
            -999_999.9999,
            999_999.9999,
            4,
        )
        if mrs_val is not None:
            mrs_bench = benchmark_symbol
    now_utc = datetime.now(timezone.utc).isoformat(timespec="seconds")

    inv_low = role_snapshot.bull_div_memory.pivot_low_raw_price
    record = PipelineSignalRecord(
        symbol=item.symbol,
        market=item.market,
        currency=item.currency,
        as_of_date=latest.time,
        preheat_bars=len(computed),
        raw_close=round(latest.close, price_digits),
        adj_close=round(latest.adj_close, price_digits),
        change_pct=_clamp_numeric(change_pct, -999_999.9999, 999_999.9999, 4) or 0.0,
        ema_fast=round(latest.ema_fast or 0.0, ind_digits),
        ema_slow=round(latest.ema_slow or 0.0, ind_digits),
        wilder_rsi=round(latest.rsi if latest.rsi is not None else 50.0, 4),
        wilder_atr=round(eff_atr, ind_digits),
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
        adj_atr_stop=round(adj_stop, price_digits),
        tick_size=get_tick_size(latest.close, item.market),
        board_lot=sizing.board_lot,
        recommended_shares=sizing.recommended_shares,
        position_value=sizing.position_value,
        actual_risk_amount=sizing.actual_risk_amount,
        bull_div_memory_active=role_snapshot.bull_div_memory.active,
        bull_div_invalidation_low=(round(inv_low, price_digits) if inv_low is not None else None),
        memory_bars_remaining=role_snapshot.bull_div_memory.memory_bars_remaining,
        corp_action_flagged_14d=guard.flagged_within_14_days,
        corp_action_ex_date_today=guard.is_ex_date_today,
        corp_action_suppress_stop=guard.suppress_stop_alert,
        corp_action_badge=guard.badge_text,
        summary_th=role_snapshot.summary_th,
        updated_at_utc=now_utc,
        chop14=latest_regime.chop14,
        er20=latest_regime.er20,
        is_squeeze=latest_regime.is_squeeze,
        regime_label=latest_regime.regime_label,
        weekly_bar_date=latest_stage.weekly_bar_date,
        weekly_stage=latest_stage.weekly_stage,
        weekly_substage=latest_stage.weekly_substage,
        ema30_w=latest_stage.ema30_w,
        ema30_slope_pct=_clamp_numeric(
            latest_stage.ema30_slope_pct, -999_999.9999, 999_999.9999, 4
        ),
        dist_from_ma30_pct=_clamp_numeric(
            latest_stage.dist_from_ma30_pct, -999_999.9999, 999_999.9999, 4
        ),
        s3_support_floor=latest_stage.s3_support_floor,
        intraweek_floor_breach=bool(latest_stage.intraweek_floor_breach),
        vol_ratio_w=_clamp_numeric(latest_stage.vol_ratio_w, 0.0, 999_999.9999, 4),
        stage_size_mult_long=latest_stage.stage_size_mult_long,
        stage_size_mult_short_study=latest_stage.stage_size_mult_short_study,
        gate_status=gate,
        mansfield_rs=mrs_val,
        mansfield_rs_benchmark=mrs_bench,
    )
    return record, role_snapshot, divergences, regime_series, stage_series


def evaluate_symbol(
    item: WatchlistSymbol,
    bars: Sequence[OHLCVBar],
    corporate_actions: Sequence[CorporateActionEvent],
    *,
    set_capital_thb: float = 1_000_000.0,
    us_capital_usd: float = 10_000.0,
    crypto_capital_usd: float = 10_000.0,
    gold_capital_usd: float = 10_000.0,
    risk_per_trade_pct: float = 1.5,
    max_position_pct: float = 20.0,
    round_set_lot: bool = True,
    div_config: Optional[DivergenceConfig] = None,
    role_config: Optional[RoleMachineConfig] = None,
) -> tuple[PipelineSignalRecord, RoleMachineSnapshot, list[DivergenceEvent]]:
    """Backward-compatible 3-tuple wrapper around `evaluate_symbol_phase1`."""
    rec, snapshot, divs, _, _ = evaluate_symbol_phase1(
        item,
        bars,
        corporate_actions,
        set_capital_thb=set_capital_thb,
        us_capital_usd=us_capital_usd,
        crypto_capital_usd=crypto_capital_usd,
        gold_capital_usd=gold_capital_usd,
        risk_per_trade_pct=risk_per_trade_pct,
        max_position_pct=max_position_pct,
        round_set_lot=round_set_lot,
        div_config=div_config,
        role_config=role_config,
    )
    return rec, snapshot, divs


# ==============================================================================
# PostgreSQL Helpers (psycopg2 + execute_values, matching Phase 1 schema)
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
    try:
        import numpy as np  # type: ignore[import-not-found]
        from psycopg2.extensions import adapt, register_adapter  # type: ignore[import-not-found]

        register_adapter(np.float64, lambda v: adapt(float(v)))
        register_adapter(np.float32, lambda v: adapt(float(v)))
        register_adapter(np.int64, lambda v: adapt(int(v)))
        register_adapter(np.int32, lambda v: adapt(int(v)))
        register_adapter(np.bool_, lambda v: adapt(bool(v)))
    except ImportError:
        pass
    return psycopg2.connect(db_url)


def load_pg_pipeline_settings(cur: Any) -> PipelineSettings:
    """Load complete strategy, capital, fee (1-way), and slippage settings from `user_settings`."""
    cur.execute(
        """
        SELECT buy_trigger_mode, pivot_lbl, pivot_lbr, bull_memory_bars,
               use_rsi_zone_filter, atr_stop_multiplier, atr_caution_multiplier,
               corp_action_guard_enabled,
               set_capital_thb, us_capital_usd, crypto_capital_usd, usd_thb_rate,
               risk_per_trade_pct, max_position_pct,
               set_commission_pct, us_commission_pct, crypto_commission_pct,
               set_dividend_wht_pct, us_dividend_wht_pct,
               slippage_bps_set, slippage_bps_us, slippage_bps_crypto,
               round_set_lot,
               gold_capital_usd, gold_commission_pct, slippage_bps_gold,
               set_gate_mode, us_gate_mode, crypto_gate_mode, gold_gate_mode,
               max_portfolio_risk_pct,
               set_risk_per_trade_pct, us_risk_per_trade_pct,
               crypto_risk_per_trade_pct, gold_risk_per_trade_pct,
               set_atr_stop_multiplier, us_atr_stop_multiplier,
               crypto_atr_stop_multiplier, gold_atr_stop_multiplier
        FROM user_settings
        WHERE id = 1
        """
    )
    row = cur.fetchone()
    if not row:
        return PipelineSettings()

    raw_mode = str(row[0] or "CONSERVATIVE").upper()
    mode: BuyTriggerMode = "AGGRESSIVE" if raw_mode == "AGGRESSIVE" else "CONSERVATIVE"
    stop_mult = max(0.5, float(row[5]))
    caution_mult = max(0.5, float(row[6]))
    if caution_mult >= stop_mult:
        adjusted = max(0.5, round(stop_mult * 0.65, 2))
        print(
            f"[WARN] user_settings atr_caution_multiplier ({caution_mult}) >= "
            f"atr_stop_multiplier ({stop_mult}); tightening to {adjusted}",
            file=sys.stderr,
        )
        caution_mult = adjusted

    return PipelineSettings(
        role_config=RoleMachineConfig(
            buy_trigger_mode=mode,
            bull_memory_bars=max(1, int(row[3])),
            atr_multiplier=stop_mult,
            bear_caution_atr_multiplier=caution_mult,
            corp_action_guard_enabled=bool(row[7]),
        ),
        div_config=DivergenceConfig(
            pivot_left=max(2, int(row[1])),
            pivot_right=max(2, int(row[2])),
            enable_rsi_zone_filter=bool(row[4]),
        ),
        set_capital_thb=float(row[8]),
        us_capital_usd=float(row[9]),
        crypto_capital_usd=float(row[10]),
        usd_thb_rate=float(row[11]),
        risk_per_trade_pct=float(row[12]),
        max_position_pct=float(row[13]),
        set_commission_pct=float(row[14]),
        us_commission_pct=float(row[15]),
        crypto_commission_pct=float(row[16]),
        set_dividend_wht_pct=float(row[17]),
        us_dividend_wht_pct=float(row[18]),
        slippage_bps_set=int(row[19]),
        slippage_bps_us=int(row[20]),
        slippage_bps_crypto=int(row[21]),
        round_set_lot=bool(row[22]),
        gold_capital_usd=float(row[23]) if row[23] is not None else 10_000.0,
        gold_commission_pct=float(row[24]) if row[24] is not None else 0.10,
        slippage_bps_gold=int(row[25]) if row[25] is not None else 5,
        set_gate_mode=_normalize_gate_mode(row[26], "B"),
        us_gate_mode=_normalize_gate_mode(row[27], "C"),
        crypto_gate_mode=_normalize_gate_mode(row[28], "A"),
        gold_gate_mode=_normalize_gate_mode(row[29], "B"),
        max_portfolio_risk_pct=float(row[30]) if len(row) > 30 and row[30] is not None else 6.0,
        set_risk_per_trade_pct=(
            float(row[31]) if len(row) > 31 and row[31] is not None else float(row[12])
        ),
        us_risk_per_trade_pct=(
            float(row[32]) if len(row) > 32 and row[32] is not None else float(row[12])
        ),
        crypto_risk_per_trade_pct=(
            float(row[33]) if len(row) > 33 and row[33] is not None else float(row[12])
        ),
        gold_risk_per_trade_pct=(
            float(row[34]) if len(row) > 34 and row[34] is not None else float(row[12])
        ),
        set_atr_stop_multiplier=(
            max(0.5, float(row[35])) if len(row) > 35 and row[35] is not None else stop_mult
        ),
        us_atr_stop_multiplier=(
            max(0.5, float(row[36])) if len(row) > 36 and row[36] is not None else stop_mult
        ),
        crypto_atr_stop_multiplier=(
            max(0.5, float(row[37])) if len(row) > 37 and row[37] is not None else stop_mult
        ),
        gold_atr_stop_multiplier=(
            max(0.5, float(row[38])) if len(row) > 38 and row[38] is not None else stop_mult
        ),
    )


def load_pg_settings(cur: Any) -> tuple[RoleMachineConfig, DivergenceConfig]:
    """Backward-compatible helper returning `(RoleMachineConfig, DivergenceConfig)`."""
    settings = load_pg_pipeline_settings(cur)
    return settings.role_config, settings.div_config


def load_pg_active_symbols(
    cur: Any, market_filter: Optional[str] = None
) -> list[WatchlistSymbol]:
    """Load active watchlist symbols, routing INDEX rows to their matching market calendar."""
    cur.execute(
        """
        SELECT symbol, market, currency, is_tradable, qty_step
        FROM watchlist_symbols
        WHERE is_active = TRUE
        ORDER BY market, symbol
        """
    )
    resolved_filter = market_filter.upper() if market_filter else None
    out: list[WatchlistSymbol] = []
    for sym, db_mkt, curr, is_tradable, qty_step in cur.fetchall():
        sym_s = str(sym).strip()
        mkt_s = str(db_mkt or "US").strip().upper()
        mkt_code, resolved_curr, is_index = resolve_symbol_calendar(sym_s, mkt_s, str(curr or ""))
        if resolved_filter in ("SET", "US", "CRYPTO", "GOLD") and mkt_code != resolved_filter:
            continue
        out.append(
            WatchlistSymbol(
                symbol=sym_s,
                market=mkt_code,
                currency=resolved_curr,
                yahoo_ticker=to_yahoo_ticker(sym_s, mkt_s),
                is_tradable=bool(is_tradable) and not is_index,
                qty_step=(float(qty_step) if qty_step is not None else None),
                is_index=is_index,
            )
        )
    return out


def load_pg_corporate_actions(cur: Any, symbol: str) -> list[CorporateActionEvent]:
    """Load corporate actions including `raw_drop_amount`, `split_factor`, and `source`."""
    cur.execute(
        """
        SELECT ex_date, action_type, detail, raw_drop_amount, split_factor, source
        FROM corporate_actions
        WHERE symbol = %s
        ORDER BY ex_date ASC, action_type ASC
        """,
        (symbol,),
    )
    events: list[CorporateActionEvent] = []
    for row in cur.fetchall():
        ex_d = row[0].isoformat() if hasattr(row[0], "isoformat") else str(row[0])
        act_type = "SPLIT" if str(row[1] or "").upper() == "SPLIT" else "XD"
        src = "MANUAL" if str(row[5] or "").upper() == "MANUAL" else "YFINANCE"
        events.append(
            CorporateActionEvent(
                type=act_type,
                ex_date=ex_d,
                detail=str(row[2] or act_type),
                raw_drop_amount=(float(row[3]) if row[3] is not None else None),
                split_factor=(float(row[4]) if row[4] is not None else None),
                source=src,
            )
        )
    return events


def load_pg_corporate_actions_bulk(
    cur: Any, symbols: Sequence[str]
) -> dict[str, list[CorporateActionEvent]]:
    """Preload corporate actions for many symbols in a single query (eliminates N+1)."""
    clean_syms = sorted({s.strip() for s in symbols if s and s.strip()})
    if not clean_syms:
        return {}
    cur.execute(
        """
        SELECT symbol, ex_date, action_type, detail, raw_drop_amount, split_factor, source
        FROM corporate_actions
        WHERE symbol = ANY(%s)
        ORDER BY symbol ASC, ex_date ASC, action_type ASC
        """,
        (clean_syms,),
    )
    grouped: dict[str, list[CorporateActionEvent]] = {s: [] for s in clean_syms}
    for row in cur.fetchall():
        sym = str(row[0]).strip()
        ex_d = row[1].isoformat() if hasattr(row[1], "isoformat") else str(row[1])
        act_type = "SPLIT" if str(row[2] or "").upper() == "SPLIT" else "XD"
        src = "MANUAL" if str(row[6] or "").upper() == "MANUAL" else "YFINANCE"
        grouped.setdefault(sym, []).append(
            CorporateActionEvent(
                type=act_type,
                ex_date=ex_d,
                detail=str(row[3] or act_type),
                raw_drop_amount=(float(row[4]) if row[4] is not None else None),
                split_factor=(float(row[5]) if row[5] is not None else None),
                source=src,
            )
        )
    return grouped


def upsert_pg_corporate_actions(
    cur: Any, symbol: str, yf_actions: Sequence[CorporateActionEvent]
) -> None:
    """Upsert `YFINANCE` corporate actions without overwriting `MANUAL` rows."""
    if not yf_actions:
        return
    from psycopg2.extras import execute_values  # type: ignore[import-not-found]

    dedup: dict[tuple[str, str], tuple[Any, ...]] = {}
    for act in yf_actions:
        drop_val = (
            round(act.raw_drop_amount, 4)
            if (act.raw_drop_amount is not None and math.isfinite(act.raw_drop_amount))
            else None
        )
        split_val = (
            round(act.split_factor, 4)
            if (act.split_factor is not None and math.isfinite(act.split_factor))
            else None
        )
        dedup[(act.ex_date, act.type)] = (
            symbol,
            act.ex_date,
            act.type,
            act.detail,
            drop_val,
            split_val,
            "YFINANCE",
        )

    execute_values(
        cur,
        """
        INSERT INTO corporate_actions (
            symbol, ex_date, action_type, detail, raw_drop_amount, split_factor, source
        ) VALUES %s
        ON CONFLICT (symbol, ex_date, action_type) DO UPDATE SET
            detail = EXCLUDED.detail,
            raw_drop_amount = EXCLUDED.raw_drop_amount,
            split_factor = EXCLUDED.split_factor,
            source = 'YFINANCE'
        WHERE corporate_actions.source <> 'MANUAL'
        """,
        list(dedup.values()),
    )


_BENCHMARK_CANDIDATES: dict[MarketCode, tuple[str, ...]] = {
    "SET": ("^SET.BK", "TDEX.BK"),
    "US": ("^GSPC",),
    "CRYPTO": ("BTC-USD",),
    "GOLD": ("^GSPC",),
}


def _benchmark_priority(symbol: str, market: MarketCode) -> Optional[int]:
    """Return 0-based benchmark rank if symbol is a benchmark for `market`, else None."""
    cands = _BENCHMARK_CANDIDATES.get(market, ())
    sym_u = symbol.strip().upper()
    for idx, cand in enumerate(cands):
        if sym_u == cand.upper():
            return idx
    return None


def sort_symbols_benchmarks_first(
    symbols: Sequence[WatchlistSymbol],
) -> list[WatchlistSymbol]:
    """Order benchmark/index symbols ahead of equities/altcoins so Mansfield RS uses today's bar."""

    def _sort_key(item: WatchlistSymbol) -> tuple[int, int, str, str]:
        rank = _benchmark_priority(item.symbol, item.market)
        is_bench = item.is_index or rank is not None
        return (0 if is_bench else 1, rank if rank is not None else 99, item.market, item.symbol)

    return sorted(symbols, key=_sort_key)


def load_pg_benchmark_bars(
    cur: Any,
    market: MarketCode,
    *,
    max_bars: int = PHASE1_MAX_HISTORY_BARS,
) -> tuple[Optional[str], list[OHLCVBar]]:
    """Load benchmark daily OHLCV from `daily_ohlcv` for Mansfield RS calculation."""
    for candidate in _BENCHMARK_CANDIDATES.get(market, ()):
        bars = load_pg_daily_ohlcv(cur, candidate, max_bars=max_bars)
        if len(bars) >= MIN_PREHEAT_BARS:
            return candidate, bars
    return None, []


def load_pg_daily_ohlcv(
    cur: Any,
    symbol: str,
    *,
    max_bars: int = PHASE1_MAX_HISTORY_BARS,
) -> list[OHLCVBar]:
    """Load up to `max_bars` latest finalized daily bars from `daily_ohlcv` ascending."""
    cur.execute(
        """
        SELECT trade_date, raw_open, raw_high, raw_low, raw_close, adj_close, volume
        FROM (
            SELECT trade_date, raw_open, raw_high, raw_low, raw_close, adj_close, volume
            FROM daily_ohlcv
            WHERE symbol = %s AND is_finalized = TRUE
            ORDER BY trade_date DESC
            LIMIT %s
        ) sub
        ORDER BY trade_date ASC
        """,
        (symbol, max_bars),
    )
    out: list[OHLCVBar] = []
    for td, o, h, lo, c, ac, vol in cur.fetchall():
        c_f, ac_f = float(c), float(ac)
        if not (math.isfinite(c_f) and math.isfinite(ac_f) and c_f > 0.0 and ac_f > 0.0):
            continue
        o_f, h_f, lo_f = float(o), float(h), float(lo)
        ratio = ac_f / c_f
        trade_iso = td.isoformat() if hasattr(td, "isoformat") else str(td)
        out.append(
            OHLCVBar(
                time=trade_iso,
                open=o_f,
                high=h_f,
                low=lo_f,
                close=c_f,
                adj_open=o_f * ratio,
                adj_high=h_f * ratio,
                adj_low=lo_f * ratio,
                adj_close=ac_f,
                volume=max(0.0, float(vol or 0.0)),
            )
        )
    return out


def upsert_pg_daily_ohlcv(
    cur: Any,
    symbol: str,
    bars: Sequence[OHLCVBar],
    *,
    max_bars: int = PHASE1_MAX_HISTORY_BARS,
) -> None:
    """Upsert full fetched closed daily history (up to 5y) into `daily_ohlcv`."""
    if not bars:
        return
    from psycopg2.extras import execute_values  # type: ignore[import-not-found]

    records = [
        (
            symbol,
            b.time,
            round(b.open, 8),
            round(b.high, 8),
            round(b.low, 8),
            round(b.close, 8),
            round(b.adj_close, 8),
            round(max(0.0, float(b.volume)), 4),
            True,
        )
        for b in bars[-max_bars:]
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
        page_size=500,
    )


def upsert_pg_indicator_state(
    cur: Any,
    record: PipelineSignalRecord,
    snapshot: RoleMachineSnapshot,
) -> None:
    """Upsert latest indicator, state-machine, and Phase 1 snapshot into `indicator_states`."""
    price_digits = 8 if record.market == "CRYPTO" else 4
    inv_low = snapshot.bull_div_memory.pivot_low_raw_price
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
        "pivot_low_price": (round(inv_low, price_digits) if inv_low is not None else None),
        "memory_bars_remaining": snapshot.bull_div_memory.memory_bars_remaining,
        "hidden_bull_detected": snapshot.re_entry_armed,
        "bear_div_caution": snapshot.bear_caution_active,
        "active_signal": snapshot.active_signal,
        "chop14": record.chop14,
        "er20": record.er20,
        "is_squeeze": record.is_squeeze,
        "regime_label": record.regime_label,
        "weekly_bar_date": record.weekly_bar_date,
        "weekly_stage": record.weekly_stage,
        "weekly_substage": record.weekly_substage,
        "ema30_w": record.ema30_w,
        "ema30_slope_pct": record.ema30_slope_pct,
        "dist_from_ma30_pct": record.dist_from_ma30_pct,
        "s3_support_floor": record.s3_support_floor,
        "intraweek_floor_breach": bool(record.intraweek_floor_breach),
        "vol_ratio_w": record.vol_ratio_w,
        "stage_size_mult_long": record.stage_size_mult_long,
        "stage_size_mult_short_study": record.stage_size_mult_short_study,
        "gate_status": record.gate_status,
        "mansfield_rs": record.mansfield_rs,
        "mansfield_rs_benchmark": record.mansfield_rs_benchmark,
    }
    cur.execute(
        """
        INSERT INTO indicator_states (
            symbol, last_trade_date, last_raw_close, pct_change,
            ema12, ema26, cdc_zone, regime_state, rsi14, atr14,
            bull_div_memory, pivot_low_price, memory_bars_remaining,
            hidden_bull_detected, bear_div_caution, active_signal, updated_at,
            chop14, er20, is_squeeze, regime_label,
            weekly_bar_date, weekly_stage, weekly_substage,
            ema30_w, ema30_slope_pct, dist_from_ma30_pct,
            s3_support_floor, intraweek_floor_breach, vol_ratio_w,
            stage_size_mult_long, stage_size_mult_short_study, gate_status,
            mansfield_rs, mansfield_rs_benchmark
        ) VALUES (
            %(symbol)s, %(last_trade_date)s, %(last_raw_close)s, %(pct_change)s,
            %(ema12)s, %(ema26)s, %(cdc_zone)s, %(regime_state)s, %(rsi14)s, %(atr14)s,
            %(bull_div_memory)s, %(pivot_low_price)s, %(memory_bars_remaining)s,
            %(hidden_bull_detected)s, %(bear_div_caution)s, %(active_signal)s, NOW(),
            %(chop14)s, %(er20)s, %(is_squeeze)s, %(regime_label)s,
            %(weekly_bar_date)s, %(weekly_stage)s, %(weekly_substage)s,
            %(ema30_w)s, %(ema30_slope_pct)s, %(dist_from_ma30_pct)s,
            %(s3_support_floor)s, %(intraweek_floor_breach)s, %(vol_ratio_w)s,
            %(stage_size_mult_long)s, %(stage_size_mult_short_study)s, %(gate_status)s,
            %(mansfield_rs)s, %(mansfield_rs_benchmark)s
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
            updated_at = NOW(),
            chop14 = EXCLUDED.chop14,
            er20 = EXCLUDED.er20,
            is_squeeze = EXCLUDED.is_squeeze,
            regime_label = EXCLUDED.regime_label,
            weekly_bar_date = EXCLUDED.weekly_bar_date,
            weekly_stage = EXCLUDED.weekly_stage,
            weekly_substage = EXCLUDED.weekly_substage,
            ema30_w = EXCLUDED.ema30_w,
            ema30_slope_pct = EXCLUDED.ema30_slope_pct,
            dist_from_ma30_pct = EXCLUDED.dist_from_ma30_pct,
            s3_support_floor = EXCLUDED.s3_support_floor,
            intraweek_floor_breach = EXCLUDED.intraweek_floor_breach,
            vol_ratio_w = EXCLUDED.vol_ratio_w,
            stage_size_mult_long = EXCLUDED.stage_size_mult_long,
            stage_size_mult_short_study = EXCLUDED.stage_size_mult_short_study,
            gate_status = EXCLUDED.gate_status,
            mansfield_rs = EXCLUDED.mansfield_rs,
            mansfield_rs_benchmark = EXCLUDED.mansfield_rs_benchmark
        """,
        payload,
    )


def upsert_pg_signals_log(
    cur: Any,
    rows: Sequence[EnrichedSignalLogRow],
    *,
    return_inserted: bool = False,
) -> list[EnrichedSignalLogRow]:
    """Upsert enriched transitions into `signals_log`, optionally returning newly inserted rows."""
    if not rows:
        return []
    from psycopg2.extras import execute_values  # type: ignore[import-not-found]

    records = [
        (
            r.symbol,
            r.trade_date,
            r.signal_type,
            r.cdc_zone,
            r.trigger_price,
            r.suggested_stop_loss,
            r.rsi14,
            r.atr14,
            r.notes,
            r.direction,
            r.is_executable,
            r.block_reason,
            r.weekly_stage,
            r.weekly_substage,
            r.stage_size_mult,
            r.regime_label,
            r.chop14,
            r.er20,
        )
        for r in rows
    ]
    base_sql = """
        INSERT INTO signals_log (
            symbol, trade_date, signal_type, cdc_zone,
            trigger_price, suggested_stop_loss, rsi14, atr14, notes,
            direction, is_executable, block_reason,
            weekly_stage, weekly_substage, stage_size_mult,
            regime_label, chop14, er20
        ) VALUES %s
        ON CONFLICT (symbol, trade_date, signal_type) DO UPDATE SET
            cdc_zone = EXCLUDED.cdc_zone,
            trigger_price = EXCLUDED.trigger_price,
            suggested_stop_loss = EXCLUDED.suggested_stop_loss,
            rsi14 = EXCLUDED.rsi14,
            atr14 = EXCLUDED.atr14,
            notes = EXCLUDED.notes,
            direction = EXCLUDED.direction,
            is_executable = EXCLUDED.is_executable,
            block_reason = EXCLUDED.block_reason,
            weekly_stage = EXCLUDED.weekly_stage,
            weekly_substage = EXCLUDED.weekly_substage,
            stage_size_mult = EXCLUDED.stage_size_mult,
            regime_label = EXCLUDED.regime_label,
            chop14 = EXCLUDED.chop14,
            er20 = EXCLUDED.er20
    """
    if not return_inserted:
        execute_values(cur, base_sql, records)
        return []

    returned = execute_values(
        cur,
        base_sql + "\n        RETURNING symbol, trade_date, signal_type, (xmax = 0) AS is_inserted",
        records,
        fetch=True,
    )
    inserted_keys = {
        (
            str(sym),
            td.isoformat() if hasattr(td, "isoformat") else str(td),
            str(sig_type),
        )
        for sym, td, sig_type, is_ins in (returned or [])
        if bool(is_ins)
    }
    return [r for r in rows if (r.symbol, r.trade_date, r.signal_type) in inserted_keys]


# ==============================================================================
# SQLite Local / Offline Sink (Zero External Dependencies)
# ==============================================================================


_SQLITE_PHASE1_COLS: tuple[tuple[str, str], ...] = (
    ("chop14", "REAL"),
    ("er20", "REAL"),
    ("is_squeeze", "INTEGER"),
    ("regime_label", "TEXT"),
    ("weekly_bar_date", "TEXT"),
    ("weekly_stage", "INTEGER"),
    ("weekly_substage", "TEXT"),
    ("ema30_w", "REAL"),
    ("ema30_slope_pct", "REAL"),
    ("dist_from_ma30_pct", "REAL"),
    ("s3_support_floor", "REAL"),
    ("intraweek_floor_breach", "INTEGER NOT NULL DEFAULT 0"),
    ("vol_ratio_w", "REAL"),
    ("stage_size_mult_long", "REAL"),
    ("stage_size_mult_short_study", "REAL"),
    ("gate_status", "TEXT"),
)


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
                board_lot REAL NOT NULL,
                recommended_shares REAL NOT NULL,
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
        existing_cols = {
            row[1] for row in conn.execute("PRAGMA table_info(signals_snapshot)").fetchall()
        }
        for col_name, col_def in _SQLITE_PHASE1_COLS:
            if col_name not in existing_cols:
                conn.execute(f"ALTER TABLE signals_snapshot ADD COLUMN {col_name} {col_def}")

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

        market_by_sym: dict[str, MarketCode] = {}
        for r in records:
            market_by_sym[r.symbol] = r.market
            row_map: dict[str, Any] = {
                "symbol": r.symbol,
                "market": r.market,
                "currency": r.currency,
                "as_of_date": r.as_of_date,
                "preheat_bars": r.preheat_bars,
                "raw_close": r.raw_close,
                "adj_close": r.adj_close,
                "change_pct": r.change_pct,
                "ema_fast": r.ema_fast,
                "ema_slow": r.ema_slow,
                "wilder_rsi": r.wilder_rsi,
                "wilder_atr": r.wilder_atr,
                "cdc_zone": r.cdc_zone,
                "zone_streak": r.zone_streak,
                "is_first_green": int(r.is_first_green),
                "is_first_red": int(r.is_first_red),
                "regime_state": r.regime_state,
                "role_state": r.role_state,
                "active_signal": r.active_signal,
                "primary_signal": r.primary_signal,
                "secondary_signals_json": json.dumps(r.secondary_signals),
                "scale_in_blocked": int(r.scale_in_blocked),
                "effective_atr_multiplier": r.effective_atr_multiplier,
                "raw_atr_stop": r.raw_atr_stop,
                "adj_atr_stop": r.adj_atr_stop,
                "tick_size": r.tick_size,
                "board_lot": float(r.board_lot),
                "recommended_shares": float(r.recommended_shares),
                "position_value": r.position_value,
                "actual_risk_amount": r.actual_risk_amount,
                "bull_div_memory_active": int(r.bull_div_memory_active),
                "bull_div_invalidation_low": r.bull_div_invalidation_low,
                "memory_bars_remaining": r.memory_bars_remaining,
                "corp_action_flagged_14d": int(r.corp_action_flagged_14d),
                "corp_action_ex_date_today": int(r.corp_action_ex_date_today),
                "corp_action_suppress_stop": int(r.corp_action_suppress_stop),
                "corp_action_badge": r.corp_action_badge,
                "summary_th": r.summary_th,
                "updated_at_utc": r.updated_at_utc,
                "chop14": r.chop14,
                "er20": r.er20,
                "is_squeeze": (None if r.is_squeeze is None else int(r.is_squeeze)),
                "regime_label": r.regime_label,
                "weekly_bar_date": r.weekly_bar_date,
                "weekly_stage": r.weekly_stage,
                "weekly_substage": r.weekly_substage,
                "ema30_w": r.ema30_w,
                "ema30_slope_pct": r.ema30_slope_pct,
                "dist_from_ma30_pct": r.dist_from_ma30_pct,
                "s3_support_floor": r.s3_support_floor,
                "intraweek_floor_breach": int(r.intraweek_floor_breach),
                "vol_ratio_w": r.vol_ratio_w,
                "stage_size_mult_long": r.stage_size_mult_long,
                "stage_size_mult_short_study": r.stage_size_mult_short_study,
                "gate_status": r.gate_status,
            }
            cols = list(row_map.keys())
            placeholders = ", ".join("?" for _ in cols)
            updates = ", ".join(
                f"{c} = excluded.{c}" for c in cols if c not in ("symbol", "market")
            )
            conn.execute(
                f"INSERT INTO signals_snapshot ({', '.join(cols)}) VALUES ({placeholders}) "
                f"ON CONFLICT(symbol, market) DO UPDATE SET {updates}",
                tuple(row_map[c] for c in cols),
            )

        for sym, divs in divergences_by_symbol.items():
            px_digits = 8 if market_by_sym.get(sym) == "CRYPTO" else 2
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
                        round(d.pivot1_raw_price, px_digits),
                        round(d.pivot2_raw_price, px_digits),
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
    market: MarketFilter = "ALL",
    period: str = _DEFAULT_HISTORY_PERIOD,
    preheat_bars: int = PHASE1_MAX_HISTORY_BARS,
    db_path: str = "data/cdc_signals.db",
    json_out: Optional[str] = None,
    signals_tail_limit: int = 100,
    batch_size: int = _DEFAULT_BATCH_SIZE,
) -> list[PipelineSignalRecord]:
    """Execute the daily EOD signal pipeline and raise RuntimeError if any symbol fails."""
    if not (MIN_PREHEAT_BARS <= preheat_bars <= PHASE1_MAX_HISTORY_BARS):
        raise ValueError(
            f"preheat_bars must be between {MIN_PREHEAT_BARS} and {PHASE1_MAX_HISTORY_BARS}"
        )

    records: list[PipelineSignalRecord] = []
    divergences_by_symbol: dict[str, list[DivergenceEvent]] = {}
    errors: list[str] = []
    new_trade_signals: list[tuple[WatchlistSymbol, PipelineSignalRecord, EnrichedSignalLogRow]] = []
    empty_fetches = 0
    total_symbols = 0

    if sink == "postgres":
        conn = get_postgres_conn()
        try:
            with conn.cursor() as cur:
                settings = load_pg_pipeline_settings(cur)
                symbols = sort_symbols_benchmarks_first(
                    load_pg_active_symbols(cur, None if market == "ALL" else market)
                )
                total_symbols = len(symbols)
                print(
                    f"[Pipeline] Processing {total_symbols} symbols "
                    f"(market={market}, source={source}, period={period}, "
                    f"max_bars={preheat_bars}, batch_size={batch_size}, sink=postgres)"
                )
                if not symbols:
                    print(f"  [WARN] No active symbols found for market={market}")

                # Preload corporate actions in 1 bulk query (eliminates N+1)
                ca_symbols = [
                    it.symbol for it in symbols if it.market not in ("CRYPTO", "GOLD") and not it.is_index
                ]
                db_actions_map = load_pg_corporate_actions_bulk(cur, ca_symbols)

                # Batch download from yfinance when enabled
                prefetched: dict[str, tuple[list[OHLCVBar], list[CorporateActionEvent]]] = {}
                if source == "yfinance" and batch_size > 1 and len(symbols) > 1:
                    prefetched = fetch_ohlcv_yfinance_batch(
                        symbols,
                        period=period,
                        preheat_bars=preheat_bars,
                        batch_size=batch_size,
                    )
                    print(
                        f"  [BATCH] Pre-fetched {len(prefetched)}/{len(symbols)} symbols "
                        f"(chunk_size={batch_size})"
                    )

                benchmark_cache: dict[MarketCode, tuple[Optional[str], list[OHLCVBar]]] = {}

                for item in symbols:
                    try:
                        if source == "yfinance":
                            if item.symbol in prefetched:
                                bars, yf_actions = prefetched[item.symbol]
                            else:
                                bars, yf_actions = fetch_ohlcv_yfinance(
                                    item.symbol,
                                    item.market,
                                    period=period,
                                    preheat_bars=preheat_bars,
                                )
                        else:
                            bars, yf_actions = _generate_sample_bars(
                                item, preheat_bars=preheat_bars
                            )

                        used_db_history = False
                        if len(bars) < MIN_PREHEAT_BARS and source == "yfinance" and item.is_index:
                            if bars:
                                upsert_pg_daily_ohlcv(cur, item.symbol, bars, max_bars=preheat_bars)
                                conn.commit()
                            db_bars = load_pg_daily_ohlcv(cur, item.symbol, max_bars=preheat_bars)
                            if db_bars:
                                print(
                                    f"  [INFO] {item.symbol}: fetched {len(bars)} bar(s); "
                                    f"merged {len(db_bars)} bar(s) from daily_ohlcv"
                                )
                                bars = db_bars
                                used_db_history = True

                        if not bars:
                            empty_fetches += 1

                        if len(bars) < MIN_PREHEAT_BARS:
                            if bars and not used_db_history:
                                upsert_pg_daily_ohlcv(cur, item.symbol, bars, max_bars=preheat_bars)
                                conn.commit()
                                print(
                                    f"  [SKIP] {item.symbol}: insufficient bars for signals "
                                    f"({len(bars)} < {MIN_PREHEAT_BARS}); "
                                    f"saved {len(bars)} bar(s) to daily_ohlcv for charting"
                                )
                            else:
                                print(
                                    f"  [SKIP] {item.symbol}: insufficient bars "
                                    f"({len(bars)} < {MIN_PREHEAT_BARS})"
                                )
                            continue

                        if item.market in ("CRYPTO", "GOLD") or item.is_index:
                            merged_actions: list[CorporateActionEvent] = []
                        else:
                            db_actions = db_actions_map.get(item.symbol, [])
                            upsert_pg_corporate_actions(cur, item.symbol, yf_actions)
                            merged_actions = merge_corporate_actions(db_actions, yf_actions)

                        # Update in-memory benchmark cache with today's freshly synced benchmark
                        cand_rank = _benchmark_priority(item.symbol, item.market)
                        if cand_rank is not None:
                            existing_sym = benchmark_cache.get(item.market, (None, []))[0]
                            existing_rank = (
                                _benchmark_priority(existing_sym, item.market)
                                if existing_sym
                                else None
                            )
                            if existing_rank is None or cand_rank <= existing_rank:
                                benchmark_cache[item.market] = (item.symbol, list(bars))

                        if item.market not in benchmark_cache:
                            benchmark_cache[item.market] = load_pg_benchmark_bars(
                                cur, item.market, max_bars=preheat_bars
                            )
                        bench_sym, bench_bars = benchmark_cache[item.market]

                        mkt_gate_mode = settings.gate_mode_for_market(item.market)
                        rec, snapshot, divs, regime_series, stage_series = evaluate_symbol_phase1(
                            item,
                            bars,
                            merged_actions,
                            set_capital_thb=settings.set_capital_thb,
                            us_capital_usd=settings.us_capital_usd,
                            crypto_capital_usd=settings.crypto_capital_usd,
                            gold_capital_usd=settings.gold_capital_usd,
                            risk_per_trade_pct=settings.risk_per_trade_pct_for_market(item.market),
                            max_position_pct=settings.max_position_pct,
                            round_set_lot=settings.round_set_lot,
                            div_config=settings.div_config,
                            role_config=settings.role_config_for_market(item.market),
                            benchmark_bars=bench_bars,
                            benchmark_symbol=bench_sym,
                            gate_mode=mkt_gate_mode,
                        )
                        sig_rows = build_signal_log_rows(
                            item.symbol,
                            item.market,
                            item.is_tradable,
                            snapshot,
                            regime_series,
                            stage_series,
                            merged_actions,
                            tail_limit=signals_tail_limit,
                            gate_mode=mkt_gate_mode,
                        )
                        if not used_db_history:
                            upsert_pg_daily_ohlcv(cur, item.symbol, bars, max_bars=preheat_bars)
                        upsert_pg_indicator_state(cur, rec, snapshot)
                        inserted_rows = upsert_pg_signals_log(
                            cur,
                            sig_rows,
                            return_inserted=(source == "yfinance"),
                        )
                        conn.commit()

                        if source == "yfinance" and inserted_rows:
                            for sr in inserted_rows:
                                if (
                                    sr.trade_date == rec.as_of_date
                                    and sr.is_executable
                                    and (
                                        sr.signal_type in _LONG_ENTRY_TYPES
                                        or sr.signal_type == "EXIT_SIGNAL"
                                    )
                                ):
                                    new_trade_signals.append((item, rec, sr))

                        records.append(rec)
                        divergences_by_symbol[item.symbol] = divs
                        stage_txt = rec.weekly_substage or "N/A"
                        print(
                            f"  [OK] {item.symbol} ({len(bars)} bars): "
                            f"{rec.cdc_zone} | {rec.active_signal} | "
                            f"S{stage_txt} | {rec.regime_label or 'N/A'} | {rec.gate_status} (Mode {mkt_gate_mode})"
                        )
                    except Exception as exc:
                        conn.rollback()
                        errors.append(f"{item.symbol} ({item.market}): {exc}")
                        print(f"  [ERROR] {item.symbol}: {exc}", file=sys.stderr)
        finally:
            conn.close()

        # Fail-soft Fundamentals Smart TTL Refresh (SET & US only — never fails main pipeline)
        if source == "yfinance" and market in ("ALL", "SET", "US"):
            try:
                from .fundamentals import sync_fundamentals_postgres

                sync_fundamentals_postgres(market=market)
            except Exception as exc:
                print(f"  [WARN][Fundamentals] Skipped due to error: {exc}", file=sys.stderr)

        # ส่ง Push Alert หลังปิด DB Connection แล้ว (ยิงเฉพาะสัญญาณ BUY/SELL ใหม่เท่านั้น)
        if source == "yfinance" and new_trade_signals:
            _notify_new_trade_signals(new_trade_signals)
    else:
        settings = PipelineSettings()
        symbols = sort_symbols_benchmarks_first(
            [w for w in DEFAULT_WATCHLIST if market == "ALL" or w.market == market]
        )
        total_symbols = len(symbols)
        prefetched = (
            fetch_ohlcv_yfinance_batch(
                symbols,
                period=period,
                preheat_bars=preheat_bars,
                batch_size=batch_size,
            )
            if (source == "yfinance" and batch_size > 1 and len(symbols) > 1)
            else {}
        )
        for item in symbols:
            try:
                if source == "yfinance":
                    if item.symbol in prefetched:
                        bars, actions = prefetched[item.symbol]
                    else:
                        bars, actions = fetch_ohlcv_yfinance(
                            item.symbol,
                            item.market,
                            period=period,
                            preheat_bars=preheat_bars,
                        )
                else:
                    bars, actions = _generate_sample_bars(item, preheat_bars=preheat_bars)

                if not bars:
                    empty_fetches += 1

                if len(bars) < MIN_PREHEAT_BARS:
                    print(
                        f"  [SKIP] {item.symbol}: insufficient bars "
                        f"({len(bars)} < {MIN_PREHEAT_BARS})"
                    )
                    continue

                rec, _, divs, _, _ = evaluate_symbol_phase1(
                    item,
                    bars,
                    actions,
                    set_capital_thb=settings.set_capital_thb,
                    us_capital_usd=settings.us_capital_usd,
                    crypto_capital_usd=settings.crypto_capital_usd,
                    gold_capital_usd=settings.gold_capital_usd,
                    risk_per_trade_pct=settings.risk_per_trade_pct_for_market(item.market),
                    max_position_pct=settings.max_position_pct,
                    round_set_lot=settings.round_set_lot,
                    div_config=settings.div_config,
                    role_config=settings.role_config_for_market(item.market),
                    gate_mode=settings.gate_mode_for_market(item.market),
                )
                records.append(rec)
                divergences_by_symbol[item.symbol] = divs
            except Exception as exc:
                errors.append(f"{item.symbol} ({item.market}): {exc}")
                print(f"  [ERROR] {item.symbol}: {exc}", file=sys.stderr)

        if sink == "sqlite":
            upsert_sqlite(Path(db_path), records, divergences_by_symbol, source=source)

    if total_symbols > 0 and len(records) == 0 and empty_fetches == total_symbols and not errors:
        errors.append(
            f"All {total_symbols} symbol(s) returned 0 bars (possible upstream feed outage)"
        )

    if json_out:
        out_path = Path(json_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        payload: dict[str, Any] = {
            "generated_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source": source,
            "market": market,
            "period": period,
            "max_bars": preheat_bars,
            "count": len(records),
            "signals": [asdict(r) for r in records],
            "errors": errors,
        }
        out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    print(
        f"[CDC Signal Desk] Completed {len(records)} symbols "
        f"(source={source}, period={period}, max_bars={preheat_bars}, "
        f"sink={sink}, errors={len(errors)})"
    )
    if errors:
        summary = "; ".join(errors[:5])
        if len(errors) > 5:
            summary += f" ... (+{len(errors) - 5} more)"
        raise RuntimeError(f"Pipeline completed with {len(errors)} error(s): {summary}")

    return records


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="CDC Signal Desk daily EOD runner (5Y History + Phase 1 -> DB Upsert)"
    )
    parser.add_argument(
        "market_pos",
        nargs="?",
        default=None,
        choices=("ALL", "SET", "US", "CRYPTO", "GOLD"),
        help="Optional positional market filter: SET | US | CRYPTO | GOLD | ALL",
    )
    parser.add_argument("--source", choices=("yfinance", "sample"), default="yfinance")
    parser.add_argument("--sink", choices=("postgres", "sqlite", "none"), default="postgres")
    parser.add_argument("--market", choices=("ALL", "SET", "US", "CRYPTO", "GOLD"), default=None)
    parser.add_argument("--period", default=_DEFAULT_HISTORY_PERIOD)
    parser.add_argument("--bars", type=int, default=PHASE1_MAX_HISTORY_BARS)
    parser.add_argument("--db-path", default="data/cdc_signals.db")
    parser.add_argument("--json-out", default=None)
    parser.add_argument("--signals-tail", type=int, default=100)
    parser.add_argument(
        "--batch-size",
        type=int,
        default=_DEFAULT_BATCH_SIZE,
        help="Tickers per yfinance batch download chunk (<=1 disables batching)",
    )
    args = parser.parse_args(argv)

    resolved_market: MarketFilter = args.market or args.market_pos or "ALL"

    try:
        run_pipeline(
            source=args.source,
            sink=args.sink,
            market=resolved_market,
            period=args.period,
            preheat_bars=args.bars,
            db_path=args.db_path,
            json_out=args.json_out,
            signals_tail_limit=max(1, args.signals_tail),
            batch_size=args.batch_size,
        )
    except Exception as exc:
        print(f"[FATAL] {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())