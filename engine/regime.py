"""Phase 1 Non-Repainting Regime Gate: CHOP(14), Kaufman ER(20), and BB-KC Squeeze.

All calculations run strictly on corporate-action adjusted OHLC (`adj_*`) so XD and
split gaps do not distort volatility or trend-efficiency readings.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Literal, Optional, Sequence

from .indicators import OHLCVBar, compute_ema, compute_wilder_atr

RegimeLabel = Literal["TREND", "CHOP", "NEUTRAL"]


@dataclass(frozen=True, slots=True)
class RegimeConfig:
    """Parameters and thresholds for the Phase 1 Regime Gate."""

    chop_period: int = 14
    er_period: int = 20
    bb_period: int = 20
    bb_std: float = 2.0
    kc_period: int = 20
    kc_mult: float = 1.5
    chop_high: float = 61.8
    chop_low: float = 38.2
    er_low: float = 0.20
    er_high: float = 0.30


@dataclass(frozen=True, slots=True)
class RegimePoint:
    """Single-bar regime snapshot aligned 1-to-1 with input `OHLCVBar` sequence."""

    time: str
    chop14: Optional[float] = None
    er20: Optional[float] = None
    is_squeeze: Optional[bool] = None
    regime_label: Optional[RegimeLabel] = None


def compute_regime_series(
    bars: Sequence[OHLCVBar],
    config: Optional[RegimeConfig] = None,
) -> list[RegimePoint]:
    """Compute strictly causal CHOP(14), ER(20), BB-KC Squeeze, and regime_label.

    Edge cases:
    - Flat range (`max(H) - min(L) == 0`): `chop14` is `None`; `er20` is `0.0` when all
      diffs are zero (which classifies as `CHOP` once warmed up).
    - `is_squeeze` starts at `i >= max(bb_period - 1, kc_period)` to stay invariant
      under truncation at `n == kc_period` (since `compute_wilder_atr` returns all
      `None` when `len(bars) <= period`).
    - Output values are clamped to DB CHECK bounds: `chop14` in `[0, 100]` and `er20`
      in `[0, 1]`.
    """
    n = len(bars)
    if n == 0:
        return []

    cfg = config or RegimeConfig()
    adj_highs = [float(b.adj_high) for b in bars]
    adj_lows = [float(b.adj_low) for b in bars]
    adj_closes = [float(b.adj_close) for b in bars]

    true_ranges = [0.0] * n
    true_ranges[0] = max(0.0, adj_highs[0] - adj_lows[0])
    for i in range(1, n):
        hl = adj_highs[i] - adj_lows[i]
        hp = abs(adj_highs[i] - adj_closes[i - 1])
        lp = abs(adj_lows[i] - adj_closes[i - 1])
        true_ranges[i] = max(hl, hp, lp)

    kc_mid_arr = compute_ema(adj_closes, cfg.kc_period)
    kc_atr_arr = compute_wilder_atr(bars, cfg.kc_period)

    log_chop_period = math.log10(cfg.chop_period) if cfg.chop_period > 1 else 0.0
    sqz_warmup = max(cfg.bb_period - 1, cfg.kc_period)
    label_warmup = max(cfg.chop_period - 1, cfg.er_period)

    results: list[RegimePoint] = []
    for i, bar in enumerate(bars):
        chop_val: Optional[float] = None
        if cfg.chop_period > 1 and i >= cfg.chop_period - 1:
            start = i - cfg.chop_period + 1
            tr_sum = sum(true_ranges[start : i + 1])
            hl_range = max(adj_highs[start : i + 1]) - min(adj_lows[start : i + 1])
            if hl_range > 0.0 and tr_sum > 0.0:
                raw_chop = 100.0 * math.log10(tr_sum / hl_range) / log_chop_period
                if math.isfinite(raw_chop):
                    chop_val = round(min(100.0, max(0.0, raw_chop)), 4)

        er_val: Optional[float] = None
        if cfg.er_period >= 1 and i >= cfg.er_period:
            direction = abs(adj_closes[i] - adj_closes[i - cfg.er_period])
            volatility = sum(
                abs(adj_closes[j] - adj_closes[j - 1])
                for j in range(i - cfg.er_period + 1, i + 1)
            )
            if volatility <= 0.0:
                er_val = 0.0
            else:
                raw_er = direction / volatility
                if math.isfinite(raw_er):
                    er_val = round(min(1.0, max(0.0, raw_er)), 6)

        is_sqz: Optional[bool] = None
        if i >= sqz_warmup and cfg.bb_period >= 1:
            kc_mid = kc_mid_arr[i]
            kc_atr = kc_atr_arr[i]
            if kc_mid is not None and kc_atr is not None:
                bb_win = adj_closes[i - cfg.bb_period + 1 : i + 1]
                bb_mean = sum(bb_win) / cfg.bb_period
                bb_var = sum((x - bb_mean) ** 2 for x in bb_win) / cfg.bb_period  # ddof=0
                bb_sd = math.sqrt(bb_var)
                bb_up = bb_mean + cfg.bb_std * bb_sd
                bb_lo = bb_mean - cfg.bb_std * bb_sd
                kc_up = kc_mid + cfg.kc_mult * kc_atr
                kc_lo = kc_mid - cfg.kc_mult * kc_atr
                is_sqz = bool((bb_up < kc_up) and (bb_lo > kc_lo))

        label: Optional[RegimeLabel] = None
        if i >= label_warmup and er_val is not None:
            if (chop_val is not None and chop_val > cfg.chop_high) or er_val < cfg.er_low:
                label = "CHOP"
            elif chop_val is not None and chop_val < cfg.chop_low and er_val > cfg.er_high:
                label = "TREND"
            else:
                label = "NEUTRAL"

        results.append(
            RegimePoint(
                time=bar.time,
                chop14=chop_val,
                er20=er_val,
                is_squeeze=is_sqz,
                regime_label=label,
            )
        )

    return results
