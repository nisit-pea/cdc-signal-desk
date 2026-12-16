"""Role-Based State Machine for CDC Signal Desk (Long-Only).

Formula & state locks (.antigravityrules Section 3 & 4):
- NEVER combine `CDC_Buy AND RSI_Bullish_Divergence` on the same bar.
- Strict CDC State Alternation (`regime_state`: BEARISH <-> BULLISH via First Green / First Red).
- `bull_div_memory`:
    * Armed in Red / Light Blue / Blue with TTL `bull_memory_bars` (default 15 bars).
    * Invalidated immediately when TTL expires (`memory_bars_remaining <= 0`) OR
      `adj_low < pivot_low_adj_price`.
    * Triggered according to `buy_trigger_mode`:
        - "CONSERVATIVE": triggers strictly on First Green.
        - "AGGRESSIVE": triggers early on Blue (Pre-Buy) and confirms on First Green
          without prematurely locking out First Green.
- Hidden Bullish Divergence in Yellow / Orange -> Green triggers `RE_ENTRY`
  (blocked when `bear_caution_active` is True).
- Regular Bearish Divergence in Green triggers `BEAR_CAUTION` (tightens Trailing Stop
  to `bear_caution_atr_multiplier` [default 1.25 < 2.0] and sets `scale_in_blocked = True`),
  NOT immediate full exit.
- `First Red` (`sellcond`) triggers `EXIT_SIGNAL` / `FIRST_RED_EXIT` and resets cycle memory.
- Suggested Stop Loss always scaled from adj ATR to raw price and strictly floored to tick.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import AbstractSet, Literal, Optional, Sequence

from .divergence import DivergenceEvent
from .indicators import CDCZone, ComputedBar
from .market_rules import MarketCode, compute_raw_atr_stop

StrategyStateRole = Literal[
    "FIRST_GREEN_BUY",
    "BULL_DIV_MEMORY_TRIGGER",
    "BULL_DIV_MEMORY_ARMED",
    "RE_ENTRY",
    "HIDDEN_BULL_ARMED",
    "BEAR_CAUTION",
    "FIRST_RED_EXIT",
    "PRE_BUY_BLUE",
    "TREND_HOLD",
    "NEUTRAL_WATCH",
    "DOWNTREND_AVOID",
]

RegimeState = Literal["BULLISH", "BEARISH"]
BuyTriggerMode = Literal["CONSERVATIVE", "AGGRESSIVE"]
TriggerType = Literal["First Green", "Blue"]
TransitionSignalType = Literal[
    "BUY_SIGNAL",
    "FIRST_GREEN_BUY",
    "RE_ENTRY",
    "BEAR_CAUTION",
    "EXIT_SIGNAL",
]


@dataclass(frozen=True, slots=True)
class RoleMachineConfig:
    """Parameters controlling Role-Based State Machine transitions and risk multipliers."""

    buy_trigger_mode: BuyTriggerMode = "AGGRESSIVE"
    bull_memory_bars: int = 15  # TTL for bull_div_memory
    atr_multiplier: float = 2.0
    bear_caution_atr_multiplier: float = 1.25  # Strictly tighter than atr_multiplier
    corp_action_guard_enabled: bool = True
    recent_signal_window: int = 3
    recent_trigger_window: int = 5


@dataclass(frozen=True, slots=True)
class BullDivMemoryState:
    """Tracks Regular Bullish Divergence setup across bars until trigger, expiry, or break."""

    active: bool = False
    invalidated: bool = False
    expired: bool = False
    triggered: bool = False
    memory_bars_remaining: int = 0
    trigger_bar_index: Optional[int] = None
    trigger_type: Optional[TriggerType] = None
    setup_zone: Optional[CDCZone] = None
    pivot_low_adj_price: Optional[float] = None
    pivot_low_raw_price: Optional[float] = None
    confirm_time: Optional[str] = None
    event: Optional[DivergenceEvent] = None


@dataclass(frozen=True, slots=True)
class SignalLogRecord:
    """Immutable state-transition record ready for `signals_log` DB insertion."""

    trade_date: str
    signal_type: TransitionSignalType
    cdc_zone: CDCZone
    trigger_price: float  # raw_close
    suggested_stop_loss: Optional[float]  # Raw scale, strictly floored to valid market tick
    rsi14: float
    atr14: float
    ex_date_stop_suppressed: bool
    notes: str


@dataclass(frozen=True, slots=True)
class RoleMachineSnapshot:
    """Latest closed-bar decision state and full transition log from the State Machine."""

    role: StrategyStateRole
    regime_state: RegimeState
    active_signal: str
    primary_signal: str
    secondary_signals: tuple[str, ...]
    bull_div_memory: BullDivMemoryState
    re_entry_active: bool
    re_entry_armed: bool
    bear_caution_active: bool
    scale_in_blocked: bool
    effective_atr_multiplier: float
    summary_th: str
    signals_log: tuple[SignalLogRecord, ...]


def run_role_based_state_machine(
    bars: Sequence[ComputedBar],
    divergences: Sequence[DivergenceEvent],
    config: Optional[RoleMachineConfig] = None,
    *,
    market: MarketCode = "SET",
    ex_dates: Optional[AbstractSet[str]] = None,
) -> RoleMachineSnapshot:
    """Replay closed bars sequentially to produce a deterministic role-based state & log."""
    if not bars:
        raise ValueError("bars must not be empty")

    cfg = config or RoleMachineConfig()
    if cfg.bear_caution_atr_multiplier >= cfg.atr_multiplier:
        raise ValueError(
            "bear_caution_atr_multiplier must be strictly less than atr_multiplier "
            "to tighten Trailing Stop under BEAR_CAUTION"
        )

    ex_date_set: AbstractSet[str] = ex_dates if ex_dates is not None else frozenset()

    div_by_confirm: dict[int, list[DivergenceEvent]] = {}
    for d in divergences:
        div_by_confirm.setdefault(d.confirm_index, []).append(d)

    regime_state: RegimeState = "BEARISH"
    bull_div_memory = BullDivMemoryState()
    hidden_bull_armed = False
    hidden_bull_invalid_low: Optional[float] = None
    re_entry_bar_index: Optional[int] = None

    bear_caution_active = False
    bear_invalid_high: Optional[float] = None

    signals_log: list[SignalLogRecord] = []
    latest_active_signal = "NEUTRAL"

    for i, bar in enumerate(bars):
        prev_bar = bars[i - 1] if i > 0 else None
        confirmed_now = div_by_confirm.get(i, ())
        is_ex_date = cfg.corp_action_guard_enabled and (bar.time in ex_date_set)

        bar_signal: Optional[TransitionSignalType] = None
        signal_note = ""

        # 1. TTL Decay & Invalidation checks FIRST on the newly closed bar
        if bull_div_memory.active:
            next_ttl = bull_div_memory.memory_bars_remaining - 1
            broke_pivot_low = (
                bull_div_memory.pivot_low_adj_price is not None
                and bar.adj_low < bull_div_memory.pivot_low_adj_price
            )
            if broke_pivot_low:
                bull_div_memory = BullDivMemoryState(
                    active=False,
                    invalidated=True,
                    expired=False,
                    triggered=False,
                    memory_bars_remaining=0,
                    setup_zone=bull_div_memory.setup_zone,
                    pivot_low_adj_price=bull_div_memory.pivot_low_adj_price,
                    pivot_low_raw_price=bull_div_memory.pivot_low_raw_price,
                    confirm_time=bull_div_memory.confirm_time,
                    event=bull_div_memory.event,
                )
            elif next_ttl <= 0 and not bull_div_memory.triggered:
                bull_div_memory = BullDivMemoryState(
                    active=False,
                    invalidated=False,
                    expired=True,
                    triggered=False,
                    memory_bars_remaining=0,
                    setup_zone=bull_div_memory.setup_zone,
                    pivot_low_adj_price=bull_div_memory.pivot_low_adj_price,
                    pivot_low_raw_price=bull_div_memory.pivot_low_raw_price,
                    confirm_time=bull_div_memory.confirm_time,
                    event=bull_div_memory.event,
                )
            else:
                bull_div_memory = BullDivMemoryState(
                    active=True,
                    invalidated=False,
                    expired=False,
                    triggered=bull_div_memory.triggered,
                    memory_bars_remaining=max(0, next_ttl),
                    trigger_bar_index=bull_div_memory.trigger_bar_index,
                    trigger_type=bull_div_memory.trigger_type,
                    setup_zone=bull_div_memory.setup_zone,
                    pivot_low_adj_price=bull_div_memory.pivot_low_adj_price,
                    pivot_low_raw_price=bull_div_memory.pivot_low_raw_price,
                    confirm_time=bull_div_memory.confirm_time,
                    event=bull_div_memory.event,
                )

        if hidden_bull_armed and (
            bar.zone == "red"
            or (hidden_bull_invalid_low is not None and bar.adj_low < hidden_bull_invalid_low)
        ):
            hidden_bull_armed = False
            hidden_bull_invalid_low = None

        if bear_caution_active:
            if bar.is_first_red or bar.zone == "red":
                bear_caution_active = False
                bear_invalid_high = None
            elif (
                bear_invalid_high is not None
                and bar.atr is not None
                and bar.adj_close > bear_invalid_high + bar.atr
            ):
                bear_caution_active = False
                bear_invalid_high = None

        # 2. Evaluate EXISTING memory triggers BEFORE arming new same-bar divergence
        # (Guarantees CDC_Buy AND RSI_Bullish_Divergence are NEVER combined on the same bar.)
        if bar.is_first_green:
            regime_state = "BULLISH"
            hidden_bull_armed = False
            bear_caution_active = False
            bear_invalid_high = None

            if bull_div_memory.active and bull_div_memory.trigger_type != "First Green":
                bull_div_memory = BullDivMemoryState(
                    active=True,
                    invalidated=False,
                    expired=False,
                    triggered=True,
                    memory_bars_remaining=bull_div_memory.memory_bars_remaining,
                    trigger_bar_index=i,
                    trigger_type="First Green",
                    setup_zone=bull_div_memory.setup_zone,
                    pivot_low_adj_price=bull_div_memory.pivot_low_adj_price,
                    pivot_low_raw_price=bull_div_memory.pivot_low_raw_price,
                    confirm_time=bull_div_memory.confirm_time,
                    event=bull_div_memory.event,
                )
                bar_signal = "BUY_SIGNAL"
                signal_note = "First Green + Bull Div Memory (Setup-Memory Trigger)"
            else:
                bar_signal = "FIRST_GREEN_BUY"
                signal_note = "First Green (CDC State Alternation buycond)"

        elif (
            cfg.buy_trigger_mode == "AGGRESSIVE"
            and regime_state == "BEARISH"
            and bull_div_memory.active
            and not bull_div_memory.triggered
            and bar.zone == "blue"
            and prev_bar is not None
            and prev_bar.zone != "blue"
        ):
            # Keep regime_state = BEARISH until First Green confirms the EMA bull cycle,
            # so First Green is never locked out after an Aggressive Blue pre-entry.
            bull_div_memory = BullDivMemoryState(
                active=True,
                invalidated=False,
                expired=False,
                triggered=True,
                memory_bars_remaining=bull_div_memory.memory_bars_remaining,
                trigger_bar_index=i,
                trigger_type="Blue",
                setup_zone=bull_div_memory.setup_zone,
                pivot_low_adj_price=bull_div_memory.pivot_low_adj_price,
                pivot_low_raw_price=bull_div_memory.pivot_low_raw_price,
                confirm_time=bull_div_memory.confirm_time,
                event=bull_div_memory.event,
            )
            bar_signal = "BUY_SIGNAL"
            signal_note = "Aggressive Blue Pre-Buy + Bull Div Memory"

        # Path 2: Hidden Bullish Re-Entry (Yellow/Orange -> Green while BULLISH & not BEAR_CAUTION)
        if (
            regime_state == "BULLISH"
            and not bear_caution_active
            and hidden_bull_armed
            and bar.zone == "green"
            and prev_bar is not None
            and prev_bar.zone in ("yellow", "orange")
            and bar_signal is None
        ):
            re_entry_bar_index = i
            hidden_bull_armed = False
            bar_signal = "RE_ENTRY"
            signal_note = "Hidden Bullish Div Re-Entry (Yellow/Orange -> Green)"

        # Path 3a: First Red Exit (CDC State Alternation sellcond on adj_close)
        if bar.is_first_red:
            regime_state = "BEARISH"
            bull_div_memory = BullDivMemoryState()
            hidden_bull_armed = False
            hidden_bull_invalid_low = None
            re_entry_bar_index = None
            bear_caution_active = False
            bear_invalid_high = None
            bar_signal = "EXIT_SIGNAL"
            signal_note = "First Red — ปิดสถานะจบรอบขาขึ้น (State Alternation)"

        # 3. Arm new role states from Non-Repainting Divergences confirmed on bar `i`
        for div in confirmed_now:
            if (
                div.type == "regular_bull"
                and bar.zone in ("red", "light_blue", "blue")
                and not bar.is_first_green
            ):
                bull_div_memory = BullDivMemoryState(
                    active=True,
                    invalidated=False,
                    expired=False,
                    triggered=False,
                    memory_bars_remaining=cfg.bull_memory_bars,
                    trigger_bar_index=None,
                    trigger_type=None,
                    setup_zone=bar.zone,
                    pivot_low_adj_price=div.pivot2_price,
                    pivot_low_raw_price=div.pivot2_raw_price,
                    confirm_time=div.confirm_time,
                    event=div,
                )
            elif (
                div.type == "hidden_bull"
                and regime_state == "BULLISH"
                and not bear_caution_active
                and (
                    bar.zone in ("yellow", "orange")
                    or (
                        bar.ema_fast is not None
                        and bar.ema_slow is not None
                        and bar.ema_fast > bar.ema_slow
                    )
                )
            ):
                hidden_bull_armed = True
                hidden_bull_invalid_low = div.pivot2_price
                pivot_zone = bars[div.pivot2_index].zone
                if bar.zone == "green" and pivot_zone in ("yellow", "orange") and bar_signal is None:
                    re_entry_bar_index = i
                    hidden_bull_armed = False
                    bar_signal = "RE_ENTRY"
                    signal_note = "Hidden Bullish Div Re-Entry (Confirmed on Green reclaim)"
            elif (
                div.type == "regular_bear"
                and regime_state == "BULLISH"
                and (bar.zone == "green" or bars[div.pivot2_index].zone == "green")
                and bar.zone != "red"
            ):
                if not bear_caution_active:
                    bear_caution_active = True
                    bear_invalid_high = div.pivot2_price
                    hidden_bull_armed = False  # Block scale-in immediately
                    if bar_signal is None:
                        bar_signal = "BEAR_CAUTION"
                        signal_note = (
                            f"Regular Bearish Div in Green Zone — กระชับ Trailing Stop เป็น "
                            f"{cfg.bear_caution_atr_multiplier:.2f}× ATR และงดเพิ่มไม้"
                        )

        # Record state transition in signals_log (with tick-floored raw stop)
        if bar_signal is not None:
            mult = (
                cfg.bear_caution_atr_multiplier
                if bar_signal == "BEAR_CAUTION"
                else cfg.atr_multiplier
            )
            suggested_stop = (
                compute_raw_atr_stop(
                    raw_close=bar.close,
                    adj_close=bar.adj_close,
                    atr_adj=bar.atr,
                    atr_multiplier=mult,
                    market=market,
                )
                if bar_signal in ("BUY_SIGNAL", "FIRST_GREEN_BUY", "RE_ENTRY", "BEAR_CAUTION")
                and bar.atr is not None
                and bar.atr > 0.0
                else None
            )
            price_digits = 8 if market == "CRYPTO" else 4
            atr_digits = 8 if market == "CRYPTO" else 6
            signals_log.append(
                SignalLogRecord(
                    trade_date=bar.time,
                    signal_type=bar_signal,
                    cdc_zone=bar.zone,
                    trigger_price=round(bar.close, price_digits),
                    suggested_stop_loss=suggested_stop,
                    rsi14=round(bar.rsi if bar.rsi is not None else 50.0, 4),
                    atr14=round(bar.atr if bar.atr is not None else 0.0, atr_digits),
                    ex_date_stop_suppressed=is_ex_date,
                    notes=signal_note,
                )
            )

        # Track dashboard active_signal state
        if bar_signal is not None:
            latest_active_signal = bar_signal
        elif bull_div_memory.active and not bull_div_memory.triggered:
            latest_active_signal = "WATCHING_BULL_DIV"
        elif bear_caution_active:
            latest_active_signal = "BEAR_CAUTION"
        elif hidden_bull_armed:
            latest_active_signal = "DIP_WATCHING"
        else:
            latest_active_signal = "NEUTRAL"

    last_idx = len(bars) - 1
    latest = bars[last_idx]

    recent_first_green = any(
        b.is_first_green and latest.zone == "green"
        for b in bars[max(0, len(bars) - cfg.recent_signal_window) :]
    )
    recent_first_red = any(
        b.is_first_red and latest.zone == "red"
        for b in bars[max(0, len(bars) - cfg.recent_signal_window) :]
    )
    recent_bull_trigger = (
        bull_div_memory.triggered
        and bull_div_memory.trigger_bar_index is not None
        and (last_idx - bull_div_memory.trigger_bar_index) <= cfg.recent_trigger_window
    )
    recent_re_entry = (
        re_entry_bar_index is not None
        and (last_idx - re_entry_bar_index) <= cfg.recent_trigger_window
        and latest.zone == "green"
    )

    effective_atr_mult = (
        cfg.bear_caution_atr_multiplier if bear_caution_active else cfg.atr_multiplier
    )

    role: StrategyStateRole
    primary_signal: str
    secondary: list[str] = []
    summary_th: str

    if recent_first_red:
        role = "FIRST_RED_EXIT"
        primary_signal = "First Red"
        summary_th = "สัญญาณขาย First Red (State Alternation) — ปิดสถานะหรือลดความเสี่ยงตามระบบ"
    elif bear_caution_active and latest.zone != "red":
        role = "BEAR_CAUTION"
        primary_signal = "Bear Div Caution"
        if latest.zone == "green":
            secondary.append("Uptrend Hold")
        summary_th = (
            f"BEAR_CAUTION: พบ Bear Div ในโซนเขียว — กระชับ Trailing Stop เป็น "
            f"{effective_atr_mult:.2f}× ATR และงดเพิ่มไม้ (ยังไม่ขายล้างพอร์ตทันที)"
        )
    elif recent_bull_trigger and bull_div_memory.trigger_type is not None:
        role = "BULL_DIV_MEMORY_TRIGGER"
        primary_signal = (
            "First Green"
            if bull_div_memory.trigger_type == "First Green"
            else "Aggressive Pre-Buy"
        )
        secondary.append("Bull Div Memory")
        summary_th = (
            f"Bull Div Memory ({bull_div_memory.setup_zone}) ถูกกระตุ้นด้วย "
            f"{bull_div_memory.trigger_type} โดยราคาไม่หลุดฐาน Pivot Low"
        )
    elif recent_re_entry:
        role = "RE_ENTRY"
        primary_signal = "Re-Entry (Hidden Bull)"
        secondary.append("Uptrend Hold")
        summary_th = "RE_ENTRY: Hidden Bull Div จากการย่อตัว Yellow/Orange กลับเข้าโซนเขียวสำเร็จ"
    elif recent_first_green:
        role = "FIRST_GREEN_BUY"
        primary_signal = "First Green"
        summary_th = "First Green (buycond) — เริ่มรอบขาขึ้นใหม่ตาม State Alternation"
    elif hidden_bull_armed and latest.zone in ("yellow", "orange"):
        role = "HIDDEN_BULL_ARMED"
        primary_signal = "Hidden Bull Div"
        summary_th = "Hidden Bull Div เตรียมพร้อมในโซนย่อตัว — รอแท่งกลับเข้าโซนเขียวเพื่อ RE_ENTRY"
    elif bull_div_memory.active and not bull_div_memory.triggered:
        role = "BULL_DIV_MEMORY_ARMED"
        primary_signal = "Bull Div Memory"
        if latest.zone == "blue":
            secondary.append("Aggressive Pre-Buy")
        elif latest.zone == "light_blue":
            secondary.append("Watching Rebound")
        summary_th = (
            f"Bull Div Memory ตั้งลำในโซน {bull_div_memory.setup_zone} "
            f"(เหลือ {bull_div_memory.memory_bars_remaining} แท่ง) — "
            "รอจุดเข้า Blue หรือ First Green (ห้ามหลุดฐาน)"
        )
    elif latest.zone == "blue":
        role = "PRE_BUY_BLUE"
        primary_signal = "Aggressive Pre-Buy"
        summary_th = "โซนน้ำเงิน (Blue) — รีบาวด์เหนือ EMA26 เตรียมจับตาจังหวะ Aggressive Pre-Buy"
    elif latest.zone in ("green", "yellow"):
        role = "TREND_HOLD"
        primary_signal = "Uptrend Hold"
        summary_th = "รันเทรนด์ขาขึ้น (Long-Only Hold) — ติดตาม ATR Trailing Stop"
    elif latest.zone == "red":
        role = "DOWNTREND_AVOID"
        primary_signal = "Downtrend Avoid"
        summary_th = "โซนแดง (Downtrend) — หลีกเลี่ยงการเปิดสถานะซื้อจนกว่าจะเกิดโครงสร้างกลับตัว"
    else:
        role = "NEUTRAL_WATCH"
        primary_signal = "Watching Rebound"
        summary_th = "เฝ้าติดตามโครงสร้างราคาและ Wilder RSI Divergence"

    return RoleMachineSnapshot(
        role=role,
        regime_state=regime_state,
        active_signal=latest_active_signal,
        primary_signal=primary_signal,
        secondary_signals=tuple(secondary),
        bull_div_memory=bull_div_memory,
        re_entry_active=recent_re_entry,
        re_entry_armed=hidden_bull_armed,
        bear_caution_active=bear_caution_active,
        scale_in_blocked=bear_caution_active,
        effective_atr_multiplier=effective_atr_mult,
        summary_th=summary_th,
        signals_log=tuple(signals_log),
    )
