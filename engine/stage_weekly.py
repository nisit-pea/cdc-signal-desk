"""Phase 1 Non-Repainting Weekly Stage Analysis (EMA 30W Only — NO Mansfield RS).

Locked rules (.antigravityrules Section 3):
- Resample `adj_*` OHLCV via `W-FRI` (SET/US/INDEX) and `W-SUN` (CRYPTO).
- Drop empty weeks and unclosed trailing weeks (`weekly_bar_date > max_daily_date`).
- Align weekly state to daily bars strictly via backward `merge_asof` (`d >= W`).
- Require >= 34 closed weekly bars (30 for initial SMA-seeded EMA 30W + 4 for slope).
  Return `None` for stage and multipliers when history is insufficient (never `0.0`).
- Normalize `vol_ratio_w` by `5 / trading_days_in_week` for SET/US only (skip CRYPTO).
- Track `s3_support_floor` (rolling 8-week low of `weekly_adj_low` inside Stage 3);
  evaluate `3B` breakdown against prior week's floor to prevent look-ahead.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Literal, Optional, Sequence

import pandas as pd  # type: ignore[import-not-found]

from .indicators import OHLCVBar, compute_ema
from .market_rules import MarketCode

WeeklySubstage = Literal["1A", "1", "1B", "2A", "2", "2B", "3A", "3", "3B", "4"]

MIN_STAGE_CLOSED_WEEKS: int = 34

STAGE_MULT_LONG: dict[WeeklySubstage, float] = {
    "1A": 0.0,
    "1": 0.0,
    "1B": 0.5,
    "2A": 1.0,
    "2": 1.0,
    "2B": 0.5,
    "3A": 0.25,
    "3": 0.25,
    "3B": 0.0,
    "4": 0.0,
}

STAGE_MULT_SHORT_STUDY: dict[WeeklySubstage, float] = {
    "1A": 0.0,
    "1": 0.0,
    "1B": 0.0,
    "2A": 0.0,
    "2": 0.0,
    "2B": 0.0,
    "3A": 0.0,
    "3": 0.0,
    "3B": 0.5,
    "4": 1.0,
}


@dataclass(frozen=True, slots=True)
class WeeklyStageConfig:
    """Parameters for Weekly Stage classification."""

    ema_period: int = 30
    slope_lookback: int = 4
    flat_band_pct: float = 0.25
    s3_floor_lookback: int = 8
    vol_sma_period: int = 10

    @property
    def min_closed_weeks(self) -> int:
        return self.ema_period + self.slope_lookback


@dataclass(frozen=True, slots=True)
class _ClosedWeekState:
    weekly_bar_date: str
    weekly_stage: Optional[int]
    weekly_substage: Optional[WeeklySubstage]
    ema30_w: Optional[float]
    ema30_slope_pct: Optional[float]
    dist_from_ma30_pct: Optional[float]
    s3_support_floor: Optional[float]
    vol_ratio_w: Optional[float]
    stage_size_mult_long: Optional[float]
    stage_size_mult_short_study: Optional[float]


@dataclass(frozen=True, slots=True)
class WeeklyStagePoint:
    """Daily-aligned Weekly Stage snapshot (field names match `indicator_states`)."""

    time: str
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


def classify_weekly_substage(
    slope_pct: float,
    dist_pct: float,
    last_trend_stage: Optional[Literal[2, 4]],
    weekly_adj_close: float,
    prev_s3_floor: Optional[float],
    flat_band_pct: float = 0.25,
) -> WeeklySubstage:
    """Classify a single closed weekly bar into one of the 10 Weinstein-style substages."""
    if slope_pct > flat_band_pct and dist_pct > 0.0:
        if dist_pct <= 5.0:
            return "2A"
        if dist_pct <= 25.0:
            return "2"
        return "2B"

    if slope_pct < -flat_band_pct and dist_pct < 0.0:
        return "4"

    if last_trend_stage == 2:
        if dist_pct < -1.0 or (prev_s3_floor is not None and weekly_adj_close < prev_s3_floor):
            return "3B"
        if dist_pct > 2.0:
            return "3A"
        return "3"

    if dist_pct > 1.0 and slope_pct >= -flat_band_pct:
        return "1B"
    if dist_pct < -2.0:
        return "1A"
    return "1"


def compute_weekly_stage_series(
    bars: Sequence[OHLCVBar],
    market: MarketCode,
    config: Optional[WeeklyStageConfig] = None,
) -> list[WeeklyStagePoint]:
    """Compute strictly non-repainting Weekly Stage aligned 1-to-1 to daily `bars`."""
    n = len(bars)
    if n == 0:
        return []

    cfg = config or WeeklyStageConfig()
    rule = "W-SUN" if market == "CRYPTO" else "W-FRI"
    normalize_vol = market != "CRYPTO"

    parsed_dates = pd.to_datetime([b.time for b in bars], format="%Y-%m-%d").astype(
        "datetime64[ns]"
    )
    daily_df = (
        pd.DataFrame(
            {
                "trade_date": parsed_dates,
                "adj_open": [float(b.adj_open) for b in bars],
                "adj_high": [float(b.adj_high) for b in bars],
                "adj_low": [float(b.adj_low) for b in bars],
                "adj_close": [float(b.adj_close) for b in bars],
                "volume": [float(b.volume) for b in bars],
            }
        )
        .sort_values("trade_date", kind="stable")
        .drop_duplicates(subset=["trade_date"], keep="last")
    )

    max_date = daily_df["trade_date"].max()
    resampled = (
        daily_df.set_index("trade_date")
        .resample(rule, label="right", closed="right")
        .agg(
            adj_open=("adj_open", "first"),
            adj_high=("adj_high", "max"),
            adj_low=("adj_low", "min"),
            adj_close=("adj_close", "last"),
            volume=("volume", "sum"),
            bar_count=("adj_close", "count"),
        )
        .reset_index()
        .rename(columns={"trade_date": "weekly_bar_date"})
    )

    closed = resampled[
        (resampled["bar_count"] > 0) & (resampled["weekly_bar_date"] <= max_date)
    ].reset_index(drop=True)

    if closed.empty:
        return [WeeklyStagePoint(time=b.time) for b in bars]

    w_dates = [pd.Timestamp(d).date().isoformat() for d in closed["weekly_bar_date"]]
    w_lows = [float(x) for x in closed["adj_low"].to_numpy()]
    w_closes = [float(x) for x in closed["adj_close"].to_numpy()]
    w_vols = [max(0.0, float(x)) for x in closed["volume"].to_numpy()]
    w_counts = [int(x) for x in closed["bar_count"].to_numpy()]

    norm_vols = [
        (v * (5.0 / c) if normalize_vol else v) for v, c in zip(w_vols, w_counts)
    ]
    ema_arr = compute_ema(w_closes, cfg.ema_period)

    weekly_states: list[_ClosedWeekState] = []
    last_trend_stage: Optional[Literal[2, 4]] = None
    prev_s3_floor: Optional[float] = None
    ready_idx = cfg.min_closed_weeks - 1

    for w in range(len(closed)):
        ema_w = ema_arr[w]
        ema_rounded = round(ema_w, 8) if (ema_w is not None and math.isfinite(ema_w)) else None

        dist_val: Optional[float] = None
        if ema_w is not None and ema_w > 0.0:
            raw_dist = (w_closes[w] / ema_w - 1.0) * 100.0
            if math.isfinite(raw_dist):
                dist_val = round(raw_dist, 4)

        slope_val: Optional[float] = None
        if w >= ready_idx and ema_w is not None:
            ema_prev = ema_arr[w - cfg.slope_lookback]
            if ema_prev is not None and ema_prev > 0.0:
                raw_slope = (ema_w / ema_prev - 1.0) * 100.0
                if math.isfinite(raw_slope):
                    slope_val = round(raw_slope, 4)

        vol_ratio: Optional[float] = None
        if w >= cfg.vol_sma_period - 1:
            avg_vol = (
                sum(norm_vols[w - cfg.vol_sma_period + 1 : w + 1]) / cfg.vol_sma_period
            )
            if avg_vol > 0.0:
                raw_vr = norm_vols[w] / avg_vol
                if math.isfinite(raw_vr):
                    vol_ratio = max(0.0, round(raw_vr, 4))

        major_stage: Optional[int] = None
        substage: Optional[WeeklySubstage] = None
        s3_floor_w: Optional[float] = None
        mult_long: Optional[float] = None
        mult_short: Optional[float] = None

        if w >= ready_idx and slope_val is not None and dist_val is not None:
            substage = classify_weekly_substage(
                slope_pct=slope_val,
                dist_pct=dist_val,
                last_trend_stage=last_trend_stage,
                weekly_adj_close=w_closes[w],
                prev_s3_floor=prev_s3_floor,
                flat_band_pct=cfg.flat_band_pct,
            )
            major_stage = int(substage[0])
            mult_long = STAGE_MULT_LONG[substage]
            mult_short = STAGE_MULT_SHORT_STUDY[substage]

            if major_stage == 3:
                lo_start = max(0, w - cfg.s3_floor_lookback + 1)
                s3_floor_w = round(min(w_lows[lo_start : w + 1]), 8)
            elif major_stage == 2:
                last_trend_stage = 2
            elif major_stage == 4:
                last_trend_stage = 4

        prev_s3_floor = s3_floor_w

        weekly_states.append(
            _ClosedWeekState(
                weekly_bar_date=w_dates[w],
                weekly_stage=major_stage,
                weekly_substage=substage,
                ema30_w=ema_rounded,
                ema30_slope_pct=slope_val,
                dist_from_ma30_pct=dist_val,
                s3_support_floor=s3_floor_w,
                vol_ratio_w=vol_ratio,
                stage_size_mult_long=mult_long,
                stage_size_mult_short_study=mult_short,
            )
        )

    query_df = pd.DataFrame(
        {
            "orig_idx": range(n),
            "trade_date": parsed_dates,
        }
    ).sort_values("trade_date", kind="stable")

    weekly_keys = pd.DataFrame(
        {
            "weekly_bar_date": closed["weekly_bar_date"].astype("datetime64[ns]"),
            "weekly_idx": range(len(closed)),
        }
    )

    aligned = pd.merge_asof(
        query_df,
        weekly_keys,
        left_on="trade_date",
        right_on="weekly_bar_date",
        direction="backward",
        allow_exact_matches=True,
    )

    results: list[Optional[WeeklyStagePoint]] = [None] * n
    for row in aligned.itertuples(index=False):
        orig_i = int(row.orig_idx)
        bar = bars[orig_i]
        w_idx_val = row.weekly_idx
        if pd.isna(w_idx_val):
            results[orig_i] = WeeklyStagePoint(time=bar.time)
        else:
            ws = weekly_states[int(w_idx_val)]
            breach = bool(
                ws.s3_support_floor is not None
                and bar.time > ws.weekly_bar_date
                and bar.adj_close < ws.s3_support_floor
            )
            results[orig_i] = WeeklyStagePoint(
                time=bar.time,
                weekly_bar_date=ws.weekly_bar_date,
                weekly_stage=ws.weekly_stage,
                weekly_substage=ws.weekly_substage,
                ema30_w=ws.ema30_w,
                ema30_slope_pct=ws.ema30_slope_pct,
                dist_from_ma30_pct=ws.dist_from_ma30_pct,
                s3_support_floor=ws.s3_support_floor,
                intraweek_floor_breach=breach,
                vol_ratio_w=ws.vol_ratio_w,
                stage_size_mult_long=ws.stage_size_mult_long,
                stage_size_mult_short_study=ws.stage_size_mult_short_study,
            )

    return [
        r if r is not None else WeeklyStagePoint(time=bars[i].time)
        for i, r in enumerate(results)
    ]
