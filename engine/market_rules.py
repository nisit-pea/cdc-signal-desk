"""Market Microstructure Rules, ATR Position Sizing, and Corporate Action Guard.

Rules locked by .antigravityrules Section 4:
- Display prices, Tick Size rounding, and Position Sizing strictly on `raw_close`.
- SET Tick Size (Effective 16 Nov 2026 / 16 พ.ย. 2569):
    < 2.00:          0.01
    2.00 - < 5.00:   0.02
    5.00 - < 10.00:  0.02  (Nov 2026 reform)
    10.00 - < 25.00: 0.05  (Nov 2026 reform)
    25.00 - < 50.00: 0.10  (Nov 2026 reform)
    50.00 - < 100:   0.25
    100 - < 200:     0.50
    200 - < 400:     1.00
    >= 400:          2.00
  US Equities:       0.01
  CRYPTO:            0.00000001 (NUMERIC(18, 8), minimum floor 1e-8)
- Stop Loss MUST ALWAYS be floored down to the valid market tick.
- Board Lot / qty_step:
    SET:    dynamic by raw_close (< 500 THB = 100 shares, >= 500 THB = 50 shares)
    US:     0.000001 (6-decimal fractional, Dime!)
    CRYPTO: 0.00000001 (8-decimal precision)
- Corporate Action Guard: Flag XD/Split within 14 calendar days & suppress false
  Stop Loss alerts on Ex-Date.
- Entry Blackout (SET/US only, evaluated at T+1 next business day Mon-Fri):
    XD:    [ex_date - 3 business days, ex_date]
    SPLIT: [ex_date - 3 business days, ex_date + 1 business day]
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal, ROUND_FLOOR
import math
from typing import Literal, Optional, Sequence

MarketCode = Literal["SET", "US", "CRYPTO", "GOLD"]
CorporateActionType = Literal["XD", "SPLIT"]
CorporateActionSource = Literal["YFINANCE", "MANUAL"]
BlackoutStatus = Literal["BLACKOUT_XD", "BLACKOUT_SPLIT"]

CRYPTO_TICK_SIZE: float = 1e-8
GOLD_TICK_SIZE: float = 0.10
US_QTY_STEP: float = 0.000001
CRYPTO_QTY_STEP: float = 0.00000001
GOLD_QTY_STEP: float = 0.01
_CRYPTO_TICK_DEC = Decimal("0.00000001")


@dataclass(frozen=True, slots=True)
class CorporateActionEvent:
    """Upcoming or historical Ex-Date corporate action."""

    type: CorporateActionType
    ex_date: str  # YYYY-MM-DD
    detail: str
    raw_drop_amount: Optional[float] = None
    split_factor: Optional[float] = None
    source: CorporateActionSource = "YFINANCE"


@dataclass(frozen=True, slots=True)
class CorporateActionGuardStatus:
    """14-day Corporate Action Guard evaluation result."""

    flagged_within_14_days: bool
    is_ex_date_today: bool
    days_until_ex_date: Optional[int]
    action: Optional[CorporateActionEvent]
    suppress_stop_alert: bool
    badge_text: Optional[str]


@dataclass(frozen=True, slots=True)
class PositionSizingResult:
    """ATR Risk Position Sizing output (computed strictly on raw_close)."""

    entry_price: float
    stop_loss: float  # Strictly floored to valid market tick
    tick_size: float
    board_lot: int | float
    recommended_shares: int | float
    position_value: float
    max_risk_budget: float
    actual_risk_amount: float
    actual_risk_pct: float
    max_position_pct: float
    capped_by_max_position: bool
    portfolio_weight_pct: float
    stop_distance_pct: float
    risk_per_share: float
    target_2r: float
    target_3r: float
    is_valid: bool
    scale_in_blocked: bool

    def to_dict(self) -> dict[str, float | int | bool]:
        """Return compact dict representation for API / pipeline consumers."""
        return {
            "entry_price": self.entry_price,
            "stop_loss": self.stop_loss,
            "tick_size": self.tick_size,
            "board_lot": self.board_lot,
            "shares": self.recommended_shares,
            "position_value": self.position_value,
            "actual_risk": self.actual_risk_amount,
            "actual_risk_pct": self.actual_risk_pct,
            "portfolio_weight_pct": self.portfolio_weight_pct,
            "capped_by_max_position": self.capped_by_max_position,
            "target_2r": self.target_2r,
            "target_3r": self.target_3r,
            "is_valid": self.is_valid,
            "scale_in_blocked": self.scale_in_blocked,
        }

    def __getitem__(self, key: str) -> float | int | bool:
        """Allow dict-style indexing (`res['stop_loss']`, `res['shares']`, etc.)."""
        return self.to_dict()[key]


def get_set_tick_size_2026(price: float) -> float:
    """ตาราง Tick Size ใหม่ ตลท. (SET) มีผล 16 พฤศจิกายน 2569 (16 Nov 2026)."""
    if price < 2.0:
        return 0.01
    if price < 5.0:
        return 0.02
    if price < 10.0:
        return 0.02  # เกณฑ์ใหม่ (เดิม 0.05)
    if price < 25.0:
        return 0.05  # เกณฑ์ใหม่ (เดิม 0.10)
    if price < 50.0:
        return 0.10  # เกณฑ์ใหม่ (เดิม 0.25)
    if price < 100.0:
        return 0.25
    if price < 200.0:
        return 0.50
    if price < 400.0:
        return 1.00
    return 2.00


def get_tick_size(price: float, market: MarketCode = "SET") -> float:
    """Return valid tick size for SET (effective 16 Nov 2026), US, or CRYPTO."""
    if market == "CRYPTO":
        return CRYPTO_TICK_SIZE
    if market == "GOLD":
        return GOLD_TICK_SIZE
    if market == "US":
        return 0.01
    return get_set_tick_size_2026(price)


def floor_to_valid_tick(price: float, market: MarketCode = "SET") -> float:
    """Strictly floor a price (e.g. Stop Loss) down to the nearest valid tick.

    - CRYPTO uses exact Decimal flooring at 1e-8 (never clamped to 0.01).
    - SET/US use integer scaling (x10,000) to avoid IEEE-754 drift such as
      `math.floor(29.70 / 0.10) == 296`.
    """
    if market == "CRYPTO":
        if not math.isfinite(price) or price <= 0.0:
            return CRYPTO_TICK_SIZE
        floored_dec = Decimal(str(price)).quantize(_CRYPTO_TICK_DEC, rounding=ROUND_FLOOR)
        return max(CRYPTO_TICK_SIZE, float(floored_dec))

    min_floor = GOLD_TICK_SIZE if market == "GOLD" else 0.01
    if not math.isfinite(price) or price <= 0.0:
        return min_floor

    tick = get_tick_size(price, market)
    scale = 10_000
    # Strict floor (never round up a Stop Loss, even at 24.99999 -> 24.95)
    scaled_price = math.floor(price * scale + 1e-9)
    scaled_tick = round(tick * scale)
    floored = (scaled_price // scaled_tick) * scaled_tick
    return max(min_floor, round(floored / scale, 2))


# Canonical short alias matching pipeline / spec naming
floor_to_tick = floor_to_valid_tick


def get_qty_step(raw_price: float, market: MarketCode) -> float:
    """Return canonical quantity step for a market."""
    if market == "CRYPTO":
        return CRYPTO_QTY_STEP
    if market == "GOLD":
        return GOLD_QTY_STEP
    if market == "US":
        return US_QTY_STEP
    return 50.0 if raw_price >= 500.0 else 100.0


def get_board_lot_size(raw_price: float, market: MarketCode) -> int | float:
    """Return Board Lot / qty_step: SET < 500 = 100, >= 500 = 50; US = 1e-6; CRYPTO = 1e-8."""
    if market == "SET":
        return 50 if raw_price >= 500.0 else 100
    return get_qty_step(raw_price, market)


def floor_to_qty_step(raw_qty: float, step: float) -> float:
    """Strictly floor a fractional quantity down to an exact multiple of `step`."""
    if (
        not math.isfinite(raw_qty)
        or raw_qty <= 0.0
        or not math.isfinite(step)
        or step <= 0.0
    ):
        return 0.0
    qty_dec = Decimal(str(raw_qty))
    step_dec = Decimal(str(step))
    units = (qty_dec / step_dec).to_integral_value(rounding=ROUND_FLOOR)
    return float(units * step_dec)


def floor_to_board_lot(
    raw_shares: float,
    raw_price: float,
    market: MarketCode,
    enforce_set_lot: bool = True,
    qty_step: Optional[float] = None,
) -> int | float:
    """Floor share/coin count down to a valid SET board lot or US/CRYPTO qty_step."""
    if market == "SET":
        if not math.isfinite(raw_shares) or raw_shares <= 0.0:
            return 0
        safe_shares = int(math.floor(raw_shares))
        if not enforce_set_lot:
            return safe_shares
        lot = 50 if raw_price >= 500.0 else 100
        return (safe_shares // lot) * lot

    resolved_step = (
        qty_step
        if (qty_step is not None and math.isfinite(qty_step) and qty_step > 0.0)
        else get_qty_step(raw_price, market)
    )
    return floor_to_qty_step(raw_shares, resolved_step)


def compute_raw_atr_stop(
    raw_close: float,
    adj_close: float,
    atr_adj: float,
    atr_multiplier: float,
    market: MarketCode,
) -> float:
    """Translate adjusted Wilder ATR distance to raw price space and floor to tick."""
    floor_min = CRYPTO_TICK_SIZE if market == "CRYPTO" else (GOLD_TICK_SIZE if market == "GOLD" else 0.01)
    raw_ratio = (raw_close / adj_close) if adj_close > 0.0 else 1.0
    raw_stop_unrounded = max(floor_min, raw_close - atr_adj * atr_multiplier * raw_ratio)
    return floor_to_valid_tick(raw_stop_unrounded, market)


def calculate_position_size(
    *,
    raw_entry_price: Optional[float] = None,
    portfolio_capital: Optional[float] = None,
    risk_per_trade_pct: Optional[float] = None,
    market: MarketCode = "SET",
    raw_stop_loss: Optional[float] = None,
    atr14: Optional[float] = None,
    atr_multiplier: Optional[float] = None,
    adj_close: Optional[float] = None,
    max_position_pct: Optional[float] = None,
    enforce_set_lot: bool = True,
    scale_in_blocked: bool = False,
    qty_step: Optional[float] = None,
    # Ergonomic shorthand aliases matching unit test & spec signatures
    equity: Optional[float] = None,
    entry_price: Optional[float] = None,
    risk_pct: Optional[float] = None,
    max_pos_pct: Optional[float] = None,
    atr_mult: Optional[float] = None,
) -> PositionSizingResult:
    """Calculate ATR risk-based Position Size on raw_close with tick, cap, and lot locks.

    Enforces:
    - Stop Loss strictly floored to valid market tick (SET 2026 / US 0.01 / CRYPTO 1e-8)
    - Dual cap: `min(shares_by_risk, shares_by_max_position_pct)`
    - SET dynamic board lot (< 500 = 100, >= 500 = 50); US = 0.000001; CRYPTO = 0.00000001
    - Zero quantity if stop >= entry, invalid capital/risk, or `scale_in_blocked`
    """
    resolved_entry = raw_entry_price if raw_entry_price is not None else entry_price
    resolved_capital = portfolio_capital if portfolio_capital is not None else equity
    resolved_risk_pct = (
        risk_per_trade_pct
        if risk_per_trade_pct is not None
        else (risk_pct if risk_pct is not None else 1.0)
    )
    resolved_max_pos_pct = (
        max_position_pct
        if max_position_pct is not None
        else (max_pos_pct if max_pos_pct is not None else 20.0)
    )
    resolved_atr_mult = (
        atr_multiplier
        if atr_multiplier is not None
        else (atr_mult if atr_mult is not None else 2.0)
    )

    if resolved_entry is None or resolved_capital is None:
        raise TypeError(
            "calculate_position_size requires entry_price/raw_entry_price and equity/portfolio_capital"
        )

    floor_min = CRYPTO_TICK_SIZE if market == "CRYPTO" else (GOLD_TICK_SIZE if market == "GOLD" else 0.01)
    price_decimals = 8 if market == "CRYPTO" else 2
    risk_decimals = 8 if market == "CRYPTO" else 4

    entry = max(floor_min, resolved_entry)
    if raw_stop_loss is not None:
        stop = floor_to_valid_tick(raw_stop_loss, market)
    elif atr14 is not None and atr14 > 0.0:
        stop = compute_raw_atr_stop(
            raw_close=entry,
            adj_close=adj_close if (adj_close is not None and adj_close > 0.0) else entry,
            atr_adj=atr14,
            atr_multiplier=resolved_atr_mult,
            market=market,
        )
    else:
        stop = entry  # Forces is_valid = False (no silent fallback)

    tick = get_tick_size(stop, market)
    board_lot = (
        qty_step
        if (market != "SET" and qty_step is not None and math.isfinite(qty_step) and qty_step > 0.0)
        else get_board_lot_size(entry, market)
    )
    risk_per_share = entry - stop
    is_valid = (
        math.isfinite(risk_per_share)
        and risk_per_share > 0.0
        and resolved_capital > 0.0
        and resolved_risk_pct > 0.0
        and resolved_max_pos_pct > 0.0
    )
    max_risk_budget = max(0.0, resolved_capital * resolved_risk_pct / 100.0)

    if not is_valid or scale_in_blocked:
        return PositionSizingResult(
            entry_price=round(entry, price_decimals),
            stop_loss=stop,
            tick_size=tick,
            board_lot=board_lot,
            recommended_shares=0 if market == "SET" else 0.0,
            position_value=0.0,
            max_risk_budget=round(max_risk_budget, 2),
            actual_risk_amount=0.0,
            actual_risk_pct=0.0,
            max_position_pct=resolved_max_pos_pct,
            capped_by_max_position=False,
            portfolio_weight_pct=0.0,
            stop_distance_pct=round(((entry - stop) / entry) * 100.0, 2) if entry > 0 else 0.0,
            risk_per_share=round(max(0.0, risk_per_share), risk_decimals),
            target_2r=round(entry + max(0.0, risk_per_share) * 2.0, price_decimals),
            target_3r=round(entry + max(0.0, risk_per_share) * 3.0, price_decimals),
            is_valid=is_valid,
            scale_in_blocked=scale_in_blocked,
        )

    shares_by_risk = max_risk_budget / risk_per_share
    max_pos_budget = resolved_capital * (min(resolved_max_pos_pct, 100.0) / 100.0)
    shares_by_cap = max_pos_budget / entry
    capped_by_max_pos = shares_by_cap < shares_by_risk

    raw_shares = min(shares_by_risk, shares_by_cap)
    shares = floor_to_board_lot(
        raw_shares,
        entry,
        market,
        enforce_set_lot=enforce_set_lot,
        qty_step=qty_step,
    )

    shares_f = float(shares)
    position_value = shares_f * entry
    actual_risk = shares_f * risk_per_share
    actual_risk_pct = (actual_risk / resolved_capital) * 100.0 if resolved_capital > 0 else 0.0
    weight_pct = (position_value / resolved_capital) * 100.0 if resolved_capital > 0 else 0.0
    stop_dist_pct = ((entry - stop) / entry) * 100.0 if entry > 0 else 0.0

    return PositionSizingResult(
        entry_price=round(entry, price_decimals),
        stop_loss=stop,
        tick_size=tick,
        board_lot=board_lot,
        recommended_shares=shares,
        position_value=round(position_value, 2),
        max_risk_budget=round(max_risk_budget, 2),
        actual_risk_amount=round(actual_risk, 2),
        actual_risk_pct=round(actual_risk_pct, 2),
        max_position_pct=resolved_max_pos_pct,
        capped_by_max_position=capped_by_max_pos,
        portfolio_weight_pct=round(weight_pct, 2),
        stop_distance_pct=round(stop_dist_pct, 2),
        risk_per_share=round(risk_per_share, risk_decimals),
        target_2r=round(entry + risk_per_share * 2.0, price_decimals),
        target_3r=round(entry + risk_per_share * 3.0, price_decimals),
        is_valid=True,
        scale_in_blocked=False,
    )


def calendar_days_between(reference_iso_date: str, target_iso_date: str) -> int:
    """Calendar days from reference_iso_date to target_iso_date (YYYY-MM-DD)."""
    try:
        ref = date.fromisoformat(reference_iso_date)
        tgt = date.fromisoformat(target_iso_date)
    except ValueError:
        return 999
    return (tgt - ref).days


def add_business_days(ref: date, n: int) -> date:
    """Shift a date by `n` weekday business days (Mon-Fri, no exchange holiday calendar)."""
    if n == 0:
        return ref
    step = 1 if n > 0 else -1
    remaining = abs(n)
    cursor = ref
    while remaining > 0:
        cursor += timedelta(days=step)
        if cursor.weekday() < 5:
            remaining -= 1
    return cursor


def evaluate_entry_blackout(
    signal_date: str,
    actions: Optional[Sequence[CorporateActionEvent]],
    market: MarketCode,
) -> Optional[BlackoutStatus]:
    """Evaluate Phase 1 entry blackout at T+1 next business day (Mon-Fri).

    - Skipped for CRYPTO (returns None).
    - XD:    T+1 in [ex_date - 3 business days, ex_date]
    - SPLIT: T+1 in [ex_date - 3 business days, ex_date + 1 business day]
    - If both overlap, BLACKOUT_SPLIT takes precedence.
    """
    if market in ("CRYPTO", "GOLD") or not actions:
        return None
    try:
        ref = date.fromisoformat(signal_date)
    except ValueError:
        return None

    t_plus_1 = add_business_days(ref, 1)
    xd_hit = False

    for act in actions:
        try:
            ex_d = date.fromisoformat(act.ex_date)
        except ValueError:
            continue
        start = add_business_days(ex_d, -3)
        if act.type == "SPLIT":
            end = add_business_days(ex_d, 1)
            if start <= t_plus_1 <= end:
                return "BLACKOUT_SPLIT"
        elif act.type == "XD":
            if start <= t_plus_1 <= ex_d:
                xd_hit = True

    return "BLACKOUT_XD" if xd_hit else None


def merge_corporate_actions(
    db_actions: Sequence[CorporateActionEvent],
    yf_actions: Sequence[CorporateActionEvent],
) -> list[CorporateActionEvent]:
    """Merge DB and yfinance corporate actions so MANUAL rows always take precedence."""
    merged: dict[tuple[str, CorporateActionType], CorporateActionEvent] = {}
    for act in db_actions:
        merged[(act.ex_date, act.type)] = act

    for act in yf_actions:
        key = (act.ex_date, act.type)
        existing = merged.get(key)
        if existing is None or existing.source != "MANUAL":
            merged[key] = CorporateActionEvent(
                type=act.type,
                ex_date=act.ex_date,
                detail=act.detail,
                raw_drop_amount=act.raw_drop_amount,
                split_factor=act.split_factor,
                source="YFINANCE",
            )

    return sorted(merged.values(), key=lambda a: (a.ex_date, a.type))


def evaluate_corporate_action_guard(
    latest_date: str,
    actions: Optional[Sequence[CorporateActionEvent]],
    raw_close: float,
    raw_stop_loss: float,
    adj_close: float,
    adj_stop_loss: float,
) -> CorporateActionGuardStatus:
    """Evaluate 14-day Corporate Action Guard and Ex-Date false-stop suppression."""
    if not actions:
        return CorporateActionGuardStatus(
            flagged_within_14_days=False,
            is_ex_date_today=False,
            days_until_ex_date=None,
            action=None,
            suppress_stop_alert=False,
            badge_text=None,
        )

    closest_action: Optional[CorporateActionEvent] = None
    closest_days: Optional[int] = None

    for act in actions:
        days = calendar_days_between(latest_date, act.ex_date)
        if 0 <= days <= 14:
            if closest_days is None or days < closest_days:
                closest_days = days
                closest_action = act

    if closest_action is None or closest_days is None:
        return CorporateActionGuardStatus(
            flagged_within_14_days=False,
            is_ex_date_today=False,
            days_until_ex_date=None,
            action=None,
            suppress_stop_alert=False,
            badge_text=None,
        )

    is_ex_date_today = closest_days == 0
    raw_breached = raw_close <= raw_stop_loss
    adj_intact = adj_close > adj_stop_loss
    # Suppress false stop alerts on Ex-Date whenever adjusted structure remains intact
    suppress_stop_alert = is_ex_date_today and (adj_intact if raw_breached else True)

    short_date = closest_action.ex_date[5:]  # MM-DD
    badge_text = (
        f"{closest_action.type} Today ({closest_action.detail})"
        if is_ex_date_today
        else f"{closest_action.type} in {closest_days}d ({short_date})"
    )

    return CorporateActionGuardStatus(
        flagged_within_14_days=True,
        is_ex_date_today=is_ex_date_today,
        days_until_ex_date=closest_days,
        action=closest_action,
        suppress_stop_alert=suppress_stop_alert,
        badge_text=badge_text,
    )