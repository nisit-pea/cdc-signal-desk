"""CDC ActionZone V3 (6 Zones + State Alternation) and Wilder's RMA RSI/ATR.

Formula locks (.antigravityrules Section 3):
- FastMA = EMA(adj_close, 12), SlowMA = EMA(adj_close, 26)
- State Alternation enforced between First Green (buycond) and First Red (sellcond)
- RSI(14) and ATR(14) strictly use Wilder's RMA (alpha = 1/n), NEVER standard EMA
- All indicator calculations run strictly on corporate-action adjusted prices (adj_*)
- Preheat indicator calculations with 250-400 historical daily bars
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Optional, Sequence

CDCZone = Literal["green", "yellow", "orange", "red", "light_blue", "blue"]

MIN_PREHEAT_BARS: int = 250
RECOMMENDED_PREHEAT_BARS: int = 400
PHASE1_MAX_HISTORY_BARS: int = 2000  # รองรับข้อมูล 5 ปี (SET/US ~1,250, CRYPTO ~1,826 แท่ง)

@dataclass(frozen=True, slots=True)
class OHLCVBar:
    """Single daily OHLCV bar carrying both raw market prices and adjusted prices."""

    time: str  # YYYY-MM-DD
    # Raw prices (used strictly for display, Tick Size flooring, and Position Sizing)
    open: float
    high: float
    low: float
    close: float
    # Corporate-action adjusted prices (used strictly for EMA, Wilder's RSI, Wilder's ATR)
    adj_open: float
    adj_high: float
    adj_low: float
    adj_close: float
    volume: int | float


@dataclass(frozen=True, slots=True)
class ComputedBar:
    """OHLCV bar enriched with CDC ActionZone V3 and Wilder's RMA indicators."""

    index: int
    time: str
    open: float
    high: float
    low: float
    close: float
    adj_open: float
    adj_high: float
    adj_low: float
    adj_close: float
    volume: int | float
    ema_fast: Optional[float]
    ema_slow: Optional[float]
    rsi: Optional[float]
    atr: Optional[float]
    zone: CDCZone
    is_first_green: bool  # buycond (State Alternation enforced)
    is_first_red: bool  # sellcond (State Alternation enforced)
    is_bull_cross: bool
    is_bear_cross: bool
    adj_atr_stop_loss: Optional[float]


def compute_ema(values: Sequence[float], period: int) -> list[Optional[float]]:
    """Standard Exponential Moving Average seeded with SMA of first `period` values."""
    n = len(values)
    result: list[Optional[float]] = [None] * n
    if period < 1 or n < period:
        return result

    ema = sum(values[:period]) / period
    result[period - 1] = ema

    alpha = 2.0 / (period + 1)
    for i in range(period, n):
        ema = (values[i] - ema) * alpha + ema
        result[i] = ema

    return result


def compute_wilder_rsi(adj_closes: Sequence[float], period: int = 14) -> list[Optional[float]]:
    """Wilder's Relative Strength Index using Wilder's RMA (alpha = 1/n).

    Provides exact cross-platform parity with TradingView `ta.rsi(source, length)`.
    NEVER substitutes standard EMA (2/(n+1)).
    """
    n = len(adj_closes)
    result: list[Optional[float]] = [None] * n
    if period < 1 or n <= period:
        return result

    gain_sum = 0.0
    loss_sum = 0.0
    for i in range(1, period + 1):
        diff = adj_closes[i] - adj_closes[i - 1]
        if diff >= 0.0:
            gain_sum += diff
        else:
            loss_sum += -diff

    avg_gain = gain_sum / period
    avg_loss = loss_sum / period
    result[period] = 100.0 if avg_loss == 0.0 else 100.0 - 100.0 / (1.0 + avg_gain / avg_loss)

    alpha = 1.0 / period
    one_minus_alpha = 1.0 - alpha

    for i in range(period + 1, n):
        diff = adj_closes[i] - adj_closes[i - 1]
        gain = diff if diff > 0.0 else 0.0
        loss = -diff if diff < 0.0 else 0.0

        # Wilder's RMA smoothing: rma_t = (1/n) * x_t + (1 - 1/n) * rma_{t-1}
        avg_gain = alpha * gain + one_minus_alpha * avg_gain
        avg_loss = alpha * loss + one_minus_alpha * avg_loss

        result[i] = 100.0 if avg_loss == 0.0 else 100.0 - 100.0 / (1.0 + avg_gain / avg_loss)

    return result


def compute_wilder_atr(bars: Sequence[OHLCVBar], period: int = 14) -> list[Optional[float]]:
    """Wilder's Average True Range using Wilder's RMA (alpha = 1/n) on adjusted OHLC.

    Provides exact cross-platform parity with TradingView `ta.atr(length)` while
    preventing XD/split jumps from distorting volatility.
    """
    n = len(bars)
    result: list[Optional[float]] = [None] * n
    if period < 1 or n <= period:
        return result

    true_ranges: list[float] = [0.0] * n
    true_ranges[0] = bars[0].adj_high - bars[0].adj_low
    for i in range(1, n):
        high_low = bars[i].adj_high - bars[i].adj_low
        high_prev = abs(bars[i].adj_high - bars[i - 1].adj_close)
        low_prev = abs(bars[i].adj_low - bars[i - 1].adj_close)
        true_ranges[i] = max(high_low, high_prev, low_prev)

    atr = sum(true_ranges[:period]) / period
    result[period - 1] = atr

    alpha = 1.0 / period
    one_minus_alpha = 1.0 - alpha

    for i in range(period, n):
        atr = alpha * true_ranges[i] + one_minus_alpha * atr
        result[i] = atr

    return result


def classify_cdc_zone(
    adj_close: float,
    ema_fast: Optional[float],
    ema_slow: Optional[float],
) -> CDCZone:
    """Classify a closed bar into one of the 6 CDC ActionZone V3 zones (TradingView parity).

    - Green:      Fast > Slow and adj_close > Fast           (Strong uptrend / Buy)
    - Yellow:     Fast > Slow and Slow < adj_close <= Fast   (Short-term pullback)
    - Orange:     Fast > Slow and adj_close <= Slow          (Deep pullback)
    - Red:        Fast < Slow and adj_close < Fast           (Downtrend / Exit; also tie default)
    - Light Blue: Fast < Slow and Fast <= adj_close < Slow   (Early rebound)
    - Blue:       Fast < Slow and adj_close >= Slow          (Strong rebound / Pre-Buy)
    """
    if ema_fast is None or ema_slow is None:
        return "light_blue"

    if ema_fast > ema_slow:
        if adj_close > ema_fast:
            return "green"
        if adj_close > ema_slow:
            return "yellow"
        return "orange"

    if ema_fast < ema_slow:
        if adj_close < ema_fast:
            return "red"
        if adj_close >= ema_slow:
            return "blue"
        return "light_blue"

    # Exact EMA tie (ema_fast == ema_slow) defaults to 'red' (conservative Long-Only)
    return "red"


def compute_indicators(
    bars: Sequence[OHLCVBar],
    *,
    ema_fast_period: int = 12,
    ema_slow_period: int = 26,
    rsi_period: int = 14,
    atr_period: int = 14,
    atr_multiplier: float = 2.0,
    min_stop_floor: float = 0.01,
) -> list[ComputedBar]:
    """Run CDC ActionZone V3 (with strict State Alternation) + Wilder's RSI & ATR."""
    adj_closes = [b.adj_close for b in bars]
    ema_fast_arr = compute_ema(adj_closes, ema_fast_period)
    ema_slow_arr = compute_ema(adj_closes, ema_slow_period)
    rsi_arr = compute_wilder_rsi(adj_closes, rsi_period)
    atr_arr = compute_wilder_atr(bars, atr_period)

    # Strict State Alternation between First Green (buycond) and First Red (sellcond)
    last_cycle_signal: Optional[Literal["buy", "sell"]] = None
    computed: list[ComputedBar] = []

    for i, bar in enumerate(bars):
        fast = ema_fast_arr[i]
        slow = ema_slow_arr[i]
        rsi = rsi_arr[i]
        atr = atr_arr[i]
        zone = classify_cdc_zone(bar.adj_close, fast, slow)

        is_first_green = False
        is_first_red = False
        if fast is not None and slow is not None:
            if zone == "green" and last_cycle_signal != "buy":
                is_first_green = last_cycle_signal is not None
                last_cycle_signal = "buy"
            elif zone == "red" and last_cycle_signal != "sell":
                is_first_red = last_cycle_signal is not None
                last_cycle_signal = "sell"

        prev_fast = ema_fast_arr[i - 1] if i > 0 else None
        prev_slow = ema_slow_arr[i - 1] if i > 0 else None
        is_bull_cross = (
            fast is not None
            and slow is not None
            and prev_fast is not None
            and prev_slow is not None
            and fast > slow
            and prev_fast <= prev_slow
        )
        is_bear_cross = (
            fast is not None
            and slow is not None
            and prev_fast is not None
            and prev_slow is not None
            and fast < slow
            and prev_fast >= prev_slow
        )

        adj_atr_stop = (
    max(min_stop_floor, bar.adj_close - atr * atr_multiplier) if atr is not None else None
)

        computed.append(
            ComputedBar(
                index=i,
                time=bar.time,
                open=bar.open,
                high=bar.high,
                low=bar.low,
                close=bar.close,
                adj_open=bar.adj_open,
                adj_high=bar.adj_high,
                adj_low=bar.adj_low,
                adj_close=bar.adj_close,
                volume=bar.volume,
                ema_fast=fast,
                ema_slow=slow,
                rsi=rsi,
                atr=atr,
                zone=zone,
                is_first_green=is_first_green,
                is_first_red=is_first_red,
                is_bull_cross=is_bull_cross,
                is_bear_cross=is_bear_cross,
                adj_atr_stop_loss=adj_atr_stop,
            )
        )

    return computed


# ---------------------------------------------------------------------------
# Pandas / NumPy Vectorized Wrappers (Delegating to Exact SMA-Seeded Core)
# ---------------------------------------------------------------------------


def wilder_rma(series: object, length: int) -> object:
    """Wilder's Smoothing (RMA) alpha = 1/length seeded with SMA(length) to match TradingView `ta.rma()`."""
    import numpy as np  # type: ignore[import-not-found]
    import pandas as pd  # type: ignore[import-not-found]

    s = pd.Series(series, dtype=float)
    n = len(s)
    out = np.full(n, np.nan, dtype=float)
    vals = s.to_numpy(dtype=float)

    valid_idx = np.flatnonzero(~np.isnan(vals))
    if length < 1 or len(valid_idx) < length:
        return pd.Series(out, index=s.index, name=s.name)

    seed_end = int(valid_idx[length - 1])
    seed_vals = vals[valid_idx[:length]]
    rma = float(np.mean(seed_vals))
    out[seed_end] = rma

    alpha = 1.0 / length
    one_minus_alpha = 1.0 - alpha
    for i in range(seed_end + 1, n):
        v = vals[i]
        if np.isnan(v):
            out[i] = rma
        else:
            rma = alpha * v + one_minus_alpha * rma
            out[i] = rma

    return pd.Series(out, index=s.index, name=s.name)


def wilder_rsi(close: object, length: int = 14) -> object:
    """Wilder's RMA RSI(length) on pandas.Series — delegates to `compute_wilder_rsi` (zero drift)."""
    import numpy as np  # type: ignore[import-not-found]
    import pandas as pd  # type: ignore[import-not-found]

    s = pd.Series(close, dtype=float)
    values = [float(x) for x in s.to_numpy(dtype=float)]
    raw = compute_wilder_rsi(values, period=length)
    arr = np.array([np.nan if v is None else v for v in raw], dtype=float)
    return pd.Series(arr, index=s.index, name=f"rsi{length}")


def wilder_atr(high: object, low: object, close: object, length: int = 14) -> object:
    """Wilder's RMA ATR(length) on pandas.Series — delegates to `compute_wilder_atr` (zero drift)."""
    import numpy as np  # type: ignore[import-not-found]
    import pandas as pd  # type: ignore[import-not-found]

    hs = pd.Series(high, dtype=float)
    ls = pd.Series(low, dtype=float)
    cs = pd.Series(close, dtype=float)
    bars = [
        OHLCVBar(
            time=str(i),
            open=float(c),
            high=float(h),
            low=float(lo),
            close=float(c),
            adj_open=float(c),
            adj_high=float(h),
            adj_low=float(lo),
            adj_close=float(c),
            volume=0,
        )
        for i, (h, lo, c) in enumerate(zip(hs.to_numpy(), ls.to_numpy(), cs.to_numpy()))
    ]
    raw = compute_wilder_atr(bars, period=length)
    arr = np.array([np.nan if v is None else v for v in raw], dtype=float)
    return pd.Series(arr, index=cs.index, name=f"atr{length}")


def compute_cdc_actionzone(
    adj_close: object,
    fast_period: int = 12,
    slow_period: int = 26,
) -> object:
    """CDC ActionZone V3 (6 Zones + State Alternation) on pandas.Series (zero drift)."""
    import numpy as np  # type: ignore[import-not-found]
    import pandas as pd  # type: ignore[import-not-found]

    s = pd.Series(adj_close, dtype=float)
    vals = [float(x) for x in s.to_numpy(dtype=float)]
    fast_arr = compute_ema(vals, fast_period)
    slow_arr = compute_ema(vals, slow_period)

    zones: list[str] = []
    first_green: list[bool] = []
    first_red: list[bool] = []
    last_cycle: Optional[Literal["buy", "sell"]] = None

    for i, c in enumerate(vals):
        f = fast_arr[i]
        sl = slow_arr[i]
        z = classify_cdc_zone(c, f, sl)
        fg = False
        fr = False
        if f is not None and sl is not None:
            if z == "green" and last_cycle != "buy":
                fg = last_cycle is not None
                last_cycle = "buy"
            elif z == "red" and last_cycle != "sell":
                fr = last_cycle is not None
                last_cycle = "sell"
        zones.append(z.upper())
        first_green.append(fg)
        first_red.append(fr)

    return pd.DataFrame(
        {
            "ema12": np.array([np.nan if v is None else v for v in fast_arr], dtype=float),
            "ema26": np.array([np.nan if v is None else v for v in slow_arr], dtype=float),
            "cdc_zone": zones,
            "is_first_green": first_green,
            "is_first_red": first_red,
        },
        index=s.index,
    )
