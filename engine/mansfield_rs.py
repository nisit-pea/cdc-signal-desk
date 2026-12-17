"""Phase 3 Non-Repainting Weekly Mansfield Relative Strength (RS).

Formula:
    RS Line(w)      = Asset Weekly Adj Close(w) / Benchmark Weekly Adj Close(w)
    Mansfield RS(w) = ((RS Line(w) / SMA_52(RS Line)(w)) - 1) * 100

Rules:
- Resamples both asset and benchmark `adj_close` using `W-FRI` (SET/US) or `W-SUN` (CRYPTO).
- Drops unclosed trailing weeks (`weekly_bar_date > max_daily_date`) to prevent look-ahead.
- Requires at least `sma_weeks` (default 52) overlapping closed weekly bars; otherwise returns `None`.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Optional, Sequence

import pandas as pd  # type: ignore[import-not-found]

from .indicators import OHLCVBar
from .market_rules import MarketCode

DEFAULT_MANSFIELD_WEEKS: int = 52


@dataclass(frozen=True, slots=True)
class MansfieldRSPoint:
    weekly_bar_date: str
    rs_line: float
    mansfield_rs: Optional[float]


def _resample_closed_weekly_close(
    bars: Sequence[OHLCVBar],
    rule: str,
) -> pd.Series:
    if not bars:
        return pd.Series(dtype="float64")
    dates = pd.to_datetime([b.time for b in bars], format="%Y-%m-%d").astype("datetime64[ns]")
    df = (
        pd.DataFrame(
            {
                "trade_date": dates,
                "adj_close": [float(b.adj_close) for b in bars],
            }
        )
        .sort_values("trade_date", kind="stable")
        .drop_duplicates(subset=["trade_date"], keep="last")
    )
    df = df[df["adj_close"] > 0.0]
    if df.empty:
        return pd.Series(dtype="float64")

    max_date = df["trade_date"].max()
    weekly = (
        df.set_index("trade_date")["adj_close"]
        .resample(rule, label="right", closed="right")
        .last()
        .dropna()
    )
    return weekly[weekly.index <= max_date]


def compute_mansfield_rs_series(
    asset_bars: Sequence[OHLCVBar],
    benchmark_bars: Sequence[OHLCVBar],
    market: MarketCode,
    *,
    sma_weeks: int = DEFAULT_MANSFIELD_WEEKS,
) -> list[MansfieldRSPoint]:
    """Compute non-repainting Weekly Mansfield RS series for an asset vs its benchmark."""
    if not asset_bars or not benchmark_bars or sma_weeks < 2:
        return []

    rule = "W-SUN" if market == "CRYPTO" else "W-FRI"
    asset_w = _resample_closed_weekly_close(asset_bars, rule)
    bench_w = _resample_closed_weekly_close(benchmark_bars, rule)
    if asset_w.empty or bench_w.empty:
        return []

    joined = pd.concat(
        [asset_w.rename("asset"), bench_w.rename("bench")],
        axis=1,
        join="inner",
    ).dropna()
    joined = joined[(joined["asset"] > 0.0) & (joined["bench"] > 0.0)]
    if joined.empty:
        return []

    rs_line = joined["asset"] / joined["bench"]
    rs_sma = rs_line.rolling(window=sma_weeks, min_periods=sma_weeks).mean()
    mrs = ((rs_line / rs_sma) - 1.0) * 100.0

    out: list[MansfieldRSPoint] = []
    for idx, rs_val, mrs_val in zip(joined.index, rs_line.to_numpy(), mrs.to_numpy()):
        w_date = pd.Timestamp(idx).date().isoformat()
        rs_f = float(rs_val)
        mrs_f: Optional[float] = (
            round(float(mrs_val), 4)
            if (pd.notna(mrs_val) and math.isfinite(float(mrs_val)))
            else None
        )
        out.append(
            MansfieldRSPoint(
                weekly_bar_date=w_date,
                rs_line=round(rs_f, 8),
                mansfield_rs=mrs_f,
            )
        )
    return out


def compute_latest_mansfield_rs(
    asset_bars: Sequence[OHLCVBar],
    benchmark_bars: Sequence[OHLCVBar],
    market: MarketCode,
    *,
    sma_weeks: int = DEFAULT_MANSFIELD_WEEKS,
) -> Optional[float]:
    """Return the latest closed-week Mansfield RS value (or None if history < sma_weeks)."""
    series = compute_mansfield_rs_series(
        asset_bars,
        benchmark_bars,
        market,
        sma_weeks=sma_weeks,
    )
    if not series:
        return None
    return series[-1].mansfield_rs
