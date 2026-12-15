"""Non-Repainting Wilder's RSI Divergence Detector + 4-Tier False-Signal Filter.

Formula locks (.antigravityrules Section 3):
- Dual-confirmed pivots: BOTH Price (`adj_low`/`adj_high`) and Wilder's RSI must form
  genuine `(lb_l, lb_r)` confirmed pivots (default lb_l=5, lb_r=5).
- 100% Non-Repainting: signals are emitted strictly at the confirmation bar
  `t = max(price_pivot2.confirm_idx, rsi_pivot2.confirm_idx)`, never look-ahead.
- Symmetric alignment trigger: fires whether RSI Pivot leads Price Pivot by <= 2 bars
  OR lags Price Pivot by <= 2 bars (preventing silent misses when RSI confirms 1-2 bars later).
- 4-Tier False-Signal Filter:
    1. Pivot distance between `min_range` and `max_range` (default 5-60 bars)
    2. Real Price & RSI pivot alignment `|price_idx - rsi_idx| <= max_alignment_bars` (2 bars)
    3. Strict No-Crossing Check between Pivot 1 and Pivot 2 on both Price and RSI
    4. Configurable RSI Zone Filter (`< bull_rsi_max` [50] Bullish / `> bear_rsi_min` [50] Bearish)
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Literal, Optional, Sequence

from .indicators import CDCZone, ComputedBar

DivergenceType = Literal["regular_bull", "hidden_bull", "regular_bear"]
DivergenceLabel = Literal["Bull Div Confirmed", "Hidden Bull Div", "Bear Div Caution"]


@dataclass(frozen=True, slots=True)
class PivotPoint:
    """Confirmed swing pivot locked at `confirm_idx = bar_idx + lb_r`."""

    bar_idx: int  # Actual swing bar index (t - lb_r)
    confirm_idx: int  # Closed bar index where pivot becomes confirmed (t)
    value: float


@dataclass(frozen=True, slots=True)
class DivergenceConfig:
    """Configuration for 4-Tier Non-Repainting Wilder's RSI Divergence."""

    pivot_left: int = 5  # lbL
    pivot_right: int = 5  # lbR
    min_range: int = 5
    max_range: int = 60
    max_alignment_bars: int = 2
    enable_rsi_zone_filter: bool = True  # < bull_rsi_max Bullish / > bear_rsi_min Bearish
    bull_rsi_max: float = 50.0
    bear_rsi_min: float = 50.0
    enable_hidden_bull: bool = True
    enable_bear_caution: bool = True
    min_rsi_delta: float = 0.0


@dataclass(frozen=True, slots=True)
class DivergenceEvent:
    """A strictly confirmed, non-repainting divergence locked at `confirm_index`."""

    id: str
    type: DivergenceType
    label: DivergenceLabel
    pivot1_index: int  # RSI pivot 1 bar index
    pivot2_index: int  # RSI pivot 2 bar index
    price_pivot1_index: int  # Price pivot 1 bar index
    price_pivot2_index: int  # Price pivot 2 bar index
    confirm_index: int  # Bar index where BOTH p2 and r2 are confirmed (non-repainting)
    pivot1_time: str
    pivot2_time: str
    confirm_time: str
    pivot1_price: float  # adj_low / adj_high (used for mathematical integrity)
    pivot2_price: float
    pivot1_raw_price: float  # raw low / high (for human display)
    pivot2_raw_price: float
    pivot1_rsi: float
    pivot2_rsi: float
    bars_between: int
    zone_at_confirm: CDCZone
    passed_zone_filter: bool


def _is_valid_number(v: Optional[float]) -> bool:
    return v is not None and math.isfinite(v)


def _is_pivot_low(values: Sequence[Optional[float]], p: int, lb_l: int, lb_r: int) -> bool:
    """Confirmed swing low at `p` over `[p - lb_l, p + lb_r]`.

    Uses `<=` on left bars and strictly `<` on right bars so flat double-bottom
    bars emit exactly one canonical pivot (the rightmost bar of the trough),
    matching TradingView plateau deduplication with zero false flats.
    """
    val = values[p]
    if not _is_valid_number(val):
        return False
    assert val is not None

    for k in range(p - lb_l, p):
        vk = values[k]
        if not _is_valid_number(vk) or vk < val:  # type: ignore[operator]
            return False

    for k in range(p + 1, p + lb_r + 1):
        vk = values[k]
        if not _is_valid_number(vk) or vk <= val:  # type: ignore[operator]
            return False

    return True


def _is_pivot_high(values: Sequence[Optional[float]], p: int, lb_l: int, lb_r: int) -> bool:
    """Confirmed swing high at `p` over `[p - lb_l, p + lb_r]` (plateau-deduplicated)."""
    val = values[p]
    if not _is_valid_number(val):
        return False
    assert val is not None

    for k in range(p - lb_l, p):
        vk = values[k]
        if not _is_valid_number(vk) or vk > val:  # type: ignore[operator]
            return False

    for k in range(p + 1, p + lb_r + 1):
        vk = values[k]
        if not _is_valid_number(vk) or vk >= val:  # type: ignore[operator]
            return False

    return True


def _no_crossing_low(values: Sequence[Optional[float]], idx1: int, idx2: int) -> bool:
    """Tier 3 (Low): No intermediate bar may cut below the straight line idx1 -> idx2."""
    span = idx2 - idx1
    if span <= 1:
        return True
    v1 = values[idx1]
    v2 = values[idx2]
    if not (_is_valid_number(v1) and _is_valid_number(v2)):
        return False
    assert v1 is not None and v2 is not None

    slope = (v2 - v1) / span
    eps = 1e-9
    for k in range(idx1 + 1, idx2):
        vk = values[k]
        if not _is_valid_number(vk):
            return False
        line_val = v1 + slope * (k - idx1)
        if vk < line_val - eps:  # type: ignore[operator]
            return False
    return True


def _no_crossing_high(values: Sequence[Optional[float]], idx1: int, idx2: int) -> bool:
    """Tier 3 (High): No intermediate bar may cut above the straight line idx1 -> idx2."""
    span = idx2 - idx1
    if span <= 1:
        return True
    v1 = values[idx1]
    v2 = values[idx2]
    if not (_is_valid_number(v1) and _is_valid_number(v2)):
        return False
    assert v1 is not None and v2 is not None

    slope = (v2 - v1) / span
    eps = 1e-9
    for k in range(idx1 + 1, idx2):
        vk = values[k]
        if not _is_valid_number(vk):
            return False
        line_val = v1 + slope * (k - idx1)
        if vk > line_val + eps:  # type: ignore[operator]
            return False
    return True


def _find_aligned_pivot(
    target_pivots: Sequence[PivotPoint],
    ref_bar_idx: int,
    max_align_diff: int = 2,
) -> Optional[PivotPoint]:
    """Tier 2: Find the closest real confirmed pivot within `<= max_align_diff` bars."""
    best: Optional[PivotPoint] = None
    best_dist = max_align_diff + 1
    for pv in reversed(target_pivots):
        dist = abs(pv.bar_idx - ref_bar_idx)
        if dist <= max_align_diff and dist < best_dist:
            best = pv
            best_dist = dist
        elif ref_bar_idx - pv.bar_idx > max_align_diff:
            break
    return best


def detect_non_repainting_divergences(
    bars: Sequence[ComputedBar],
    config: Optional[DivergenceConfig] = None,
) -> list[DivergenceEvent]:
    """Detect confirmed, non-repainting Wilder's RSI divergences with 4-tier filtering.

    Dual-pivot symmetric confirmation:
    - Evaluates a `(p2, r2)` pair at `t = max(p2.confirm_idx, r2.confirm_idx)`, so
      whether the RSI pivot leads or lags the Price pivot by 1-2 bars, the signal
      is captured on the exact closed bar where both pivots are locked.
    """
    cfg = config or DivergenceConfig()
    lb_l = cfg.pivot_left
    lb_r = cfg.pivot_right

    lows: list[Optional[float]] = [b.adj_low for b in bars]
    highs: list[Optional[float]] = [b.adj_high for b in bars]
    rsi_vals: list[Optional[float]] = [b.rsi for b in bars]

    price_lows: list[PivotPoint] = []
    rsi_lows: list[PivotPoint] = []
    price_highs: list[PivotPoint] = []
    rsi_highs: list[PivotPoint] = []

    emitted_keys: set[tuple[str, int, int, int, int]] = set()
    events: list[DivergenceEvent] = []

    def _try_emit_low_divergence(p2: PivotPoint, r2: PivotPoint, confirm_t: int) -> None:
        if len(price_lows) < 2:
            return
        for p1 in reversed(price_lows):
            if p1.bar_idx >= p2.bar_idx:
                continue
            dist = p2.bar_idx - p1.bar_idx
            if dist < cfg.min_range:
                continue
            if dist > cfg.max_range:
                break

            r1 = _find_aligned_pivot(rsi_lows, p1.bar_idx, cfg.max_alignment_bars)
            if r1 is None or r1.bar_idx >= r2.bar_idx:
                continue

            # Tier 3: Strict No-Crossing Check on both adjusted price and RSI
            if not (
                _no_crossing_low(lows, p1.bar_idx, p2.bar_idx)
                and _no_crossing_low(rsi_vals, r1.bar_idx, r2.bar_idx)
            ):
                continue

            # Tier 4: Configurable RSI Zone Filter (< bull_rsi_max)
            passes_zone = (not cfg.enable_rsi_zone_filter) or (
                r1.value < cfg.bull_rsi_max and r2.value < cfg.bull_rsi_max
            )
            if not passes_zone:
                continue

            # Regular Bullish: Price Lower Low + RSI Higher Low
            if p2.value < p1.value and r2.value > r1.value + cfg.min_rsi_delta:
                key = ("regular_bull", p1.bar_idx, p2.bar_idx, r1.bar_idx, r2.bar_idx)
                if key not in emitted_keys:
                    emitted_keys.add(key)
                    events.append(
                        DivergenceEvent(
                            id=f"bull-{r1.bar_idx}-{r2.bar_idx}",
                            type="regular_bull",
                            label="Bull Div Confirmed",
                            pivot1_index=r1.bar_idx,
                            pivot2_index=r2.bar_idx,
                            price_pivot1_index=p1.bar_idx,
                            price_pivot2_index=p2.bar_idx,
                            confirm_index=confirm_t,
                            pivot1_time=bars[p1.bar_idx].time,
                            pivot2_time=bars[p2.bar_idx].time,
                            confirm_time=bars[confirm_t].time,
                            pivot1_price=p1.value,
                            pivot2_price=p2.value,
                            pivot1_raw_price=bars[p1.bar_idx].low,
                            pivot2_raw_price=bars[p2.bar_idx].low,
                            pivot1_rsi=r1.value,
                            pivot2_rsi=r2.value,
                            bars_between=dist,
                            zone_at_confirm=bars[confirm_t].zone,
                            passed_zone_filter=passes_zone,
                        )
                    )
                return

            # Hidden Bullish: Price Higher Low + RSI Lower Low
            if (
                cfg.enable_hidden_bull
                and p2.value > p1.value
                and r2.value < r1.value - cfg.min_rsi_delta
            ):
                key = ("hidden_bull", p1.bar_idx, p2.bar_idx, r1.bar_idx, r2.bar_idx)
                if key not in emitted_keys:
                    emitted_keys.add(key)
                    events.append(
                        DivergenceEvent(
                            id=f"hbull-{r1.bar_idx}-{r2.bar_idx}",
                            type="hidden_bull",
                            label="Hidden Bull Div",
                            pivot1_index=r1.bar_idx,
                            pivot2_index=r2.bar_idx,
                            price_pivot1_index=p1.bar_idx,
                            price_pivot2_index=p2.bar_idx,
                            confirm_index=confirm_t,
                            pivot1_time=bars[p1.bar_idx].time,
                            pivot2_time=bars[p2.bar_idx].time,
                            confirm_time=bars[confirm_t].time,
                            pivot1_price=p1.value,
                            pivot2_price=p2.value,
                            pivot1_raw_price=bars[p1.bar_idx].low,
                            pivot2_raw_price=bars[p2.bar_idx].low,
                            pivot1_rsi=r1.value,
                            pivot2_rsi=r2.value,
                            bars_between=dist,
                            zone_at_confirm=bars[confirm_t].zone,
                            passed_zone_filter=passes_zone,
                        )
                    )
                return

    def _try_emit_high_divergence(p2: PivotPoint, r2: PivotPoint, confirm_t: int) -> None:
        if not cfg.enable_bear_caution or len(price_highs) < 2:
            return
        for p1 in reversed(price_highs):
            if p1.bar_idx >= p2.bar_idx:
                continue
            dist = p2.bar_idx - p1.bar_idx
            if dist < cfg.min_range:
                continue
            if dist > cfg.max_range:
                break

            r1 = _find_aligned_pivot(rsi_highs, p1.bar_idx, cfg.max_alignment_bars)
            if r1 is None or r1.bar_idx >= r2.bar_idx:
                continue

            # Tier 3: Strict No-Crossing Check on both adjusted price and RSI
            if not (
                _no_crossing_high(highs, p1.bar_idx, p2.bar_idx)
                and _no_crossing_high(rsi_vals, r1.bar_idx, r2.bar_idx)
            ):
                continue

            # Tier 4: Configurable RSI Zone Filter (> bear_rsi_min)
            passes_zone = (not cfg.enable_rsi_zone_filter) or (
                r1.value > cfg.bear_rsi_min and r2.value > cfg.bear_rsi_min
            )
            if not passes_zone:
                continue

            # Regular Bearish: Price Higher High + RSI Lower High
            if p2.value > p1.value and r2.value < r1.value - cfg.min_rsi_delta:
                key = ("regular_bear", p1.bar_idx, p2.bar_idx, r1.bar_idx, r2.bar_idx)
                if key not in emitted_keys:
                    emitted_keys.add(key)
                    events.append(
                        DivergenceEvent(
                            id=f"bear-{r1.bar_idx}-{r2.bar_idx}",
                            type="regular_bear",
                            label="Bear Div Caution",
                            pivot1_index=r1.bar_idx,
                            pivot2_index=r2.bar_idx,
                            price_pivot1_index=p1.bar_idx,
                            price_pivot2_index=p2.bar_idx,
                            confirm_index=confirm_t,
                            pivot1_time=bars[p1.bar_idx].time,
                            pivot2_time=bars[p2.bar_idx].time,
                            confirm_time=bars[confirm_t].time,
                            pivot1_price=p1.value,
                            pivot2_price=p2.value,
                            pivot1_raw_price=bars[p1.bar_idx].high,
                            pivot2_raw_price=bars[p2.bar_idx].high,
                            pivot1_rsi=r1.value,
                            pivot2_rsi=r2.value,
                            bars_between=dist,
                            zone_at_confirm=bars[confirm_t].zone,
                            passed_zone_filter=passes_zone,
                        )
                    )
                return

    n = len(bars)
    for t in range(lb_l + lb_r, n):
        p = t - lb_r

        # --- 1. Confirm Pivot Lows on closed bar `t` ---
        new_price_low = False
        new_rsi_low = False
        if _is_pivot_low(lows, p, lb_l, lb_r):
            price_lows.append(PivotPoint(bar_idx=p, confirm_idx=t, value=bars[p].adj_low))
            new_price_low = True
        if _is_pivot_low(rsi_vals, p, lb_l, lb_r):
            rsi_val = bars[p].rsi
            assert rsi_val is not None
            rsi_lows.append(PivotPoint(bar_idx=p, confirm_idx=t, value=rsi_val))
            new_rsi_low = True

        # Symmetric confirmation: handles both RSI-leads-Price and RSI-lags-Price by <= 2 bars
        if new_price_low:
            p2 = price_lows[-1]
            r2 = _find_aligned_pivot(rsi_lows, p2.bar_idx, cfg.max_alignment_bars)
            if r2 is not None:
                _try_emit_low_divergence(p2, r2, t)
        if new_rsi_low:
            r2 = rsi_lows[-1]
            p2 = _find_aligned_pivot(price_lows, r2.bar_idx, cfg.max_alignment_bars)
            if p2 is not None:
                _try_emit_low_divergence(p2, r2, t)

        # --- 2. Confirm Pivot Highs on closed bar `t` ---
        new_price_high = False
        new_rsi_high = False
        if _is_pivot_high(highs, p, lb_l, lb_r):
            price_highs.append(PivotPoint(bar_idx=p, confirm_idx=t, value=bars[p].adj_high))
            new_price_high = True
        if _is_pivot_high(rsi_vals, p, lb_l, lb_r):
            rsi_val = bars[p].rsi
            assert rsi_val is not None
            rsi_highs.append(PivotPoint(bar_idx=p, confirm_idx=t, value=rsi_val))
            new_rsi_high = True

        if new_price_high:
            p2 = price_highs[-1]
            r2 = _find_aligned_pivot(rsi_highs, p2.bar_idx, cfg.max_alignment_bars)
            if r2 is not None:
                _try_emit_high_divergence(p2, r2, t)
        if new_rsi_high:
            r2 = rsi_highs[-1]
            p2 = _find_aligned_pivot(price_highs, r2.bar_idx, cfg.max_alignment_bars)
            if p2 is not None:
                _try_emit_high_divergence(p2, r2, t)

    return events


def detect_rsi_divergences(
    adj_low: object,
    adj_high: object,
    rsi: object,
    *,
    lb_l: int = 5,
    lb_r: int = 5,
    min_bars: int = 5,
    max_bars: int = 60,
    max_align_diff: int = 2,
    use_rsi_zone_filter: bool = True,
    bull_rsi_max: float = 50.0,
    bear_rsi_min: float = 50.0,
) -> object:
    """Pandas DataFrame wrapper over `detect_non_repainting_divergences` (100% non-repainting)."""
    import numpy as np  # type: ignore[import-not-found]
    import pandas as pd  # type: ignore[import-not-found]

    ls = pd.Series(adj_low, dtype=float)
    hs = pd.Series(adj_high, dtype=float)
    rs = pd.Series(rsi, dtype=float)
    n = len(rs)

    l_arr = ls.to_numpy(dtype=float)
    h_arr = hs.to_numpy(dtype=float)
    r_arr = rs.to_numpy(dtype=float)

    bars = [
        ComputedBar(
            index=i,
            time=str(i),
            open=float(l_arr[i]),
            high=float(h_arr[i]),
            low=float(l_arr[i]),
            close=float(l_arr[i]),
            adj_open=float(l_arr[i]),
            adj_high=float(h_arr[i]),
            adj_low=float(l_arr[i]),
            adj_close=float(l_arr[i]),
            volume=0,
            ema_fast=None,
            ema_slow=None,
            rsi=None if np.isnan(r_arr[i]) else float(r_arr[i]),
            atr=None,
            zone="light_blue",
            is_first_green=False,
            is_first_red=False,
            is_bull_cross=False,
            is_bear_cross=False,
            adj_atr_stop_loss=None,
        )
        for i in range(n)
    ]

    cfg = DivergenceConfig(
        pivot_left=lb_l,
        pivot_right=lb_r,
        min_range=min_bars,
        max_range=max_bars,
        max_alignment_bars=max_align_diff,
        enable_rsi_zone_filter=use_rsi_zone_filter,
        bull_rsi_max=bull_rsi_max,
        bear_rsi_min=bear_rsi_min,
    )
    events = detect_non_repainting_divergences(bars, cfg)

    reg_bull = np.zeros(n, dtype=bool)
    hid_bull = np.zeros(n, dtype=bool)
    reg_bear = np.zeros(n, dtype=bool)
    bull_pivot_low = np.full(n, np.nan, dtype=float)

    for ev in events:
        t = ev.confirm_index
        if ev.type == "regular_bull":
            reg_bull[t] = True
            bull_pivot_low[t] = ev.pivot2_price
        elif ev.type == "hidden_bull":
            hid_bull[t] = True
        elif ev.type == "regular_bear":
            reg_bear[t] = True

    return pd.DataFrame(
        {
            "regular_bullish": reg_bull,
            "hidden_bullish": hid_bull,
            "regular_bearish": reg_bear,
            "bull_pivot_low": bull_pivot_low,
        },
        index=rs.index,
    )
