from datetime import date, timedelta
import pytest

from engine.indicators import OHLCVBar
from engine.mansfield_rs import (
    compute_latest_mansfield_rs,
    compute_mansfield_rs_series,
)


def _make_daily_bars(start: date, num_days: int, start_price: float, daily_growth: float) -> list[OHLCVBar]:
    bars: list[OHLCVBar] = []
    px = start_price
    cur = start
    while len(bars) < num_days:
        if cur.weekday() < 5:
            bars.append(
                OHLCVBar(
                    time=cur.isoformat(),
                    open=px,
                    high=px * 1.01,
                    low=px * 0.99,
                    close=px,
                    adj_open=px,
                    adj_high=px * 1.01,
                    adj_low=px * 0.99,
                    adj_close=px,
                    volume=1000.0,
                )
            )
            px *= 1.0 + daily_growth
        cur += timedelta(days=1)
    return bars


def test_mansfield_rs_insufficient_history_returns_none():
    asset = _make_daily_bars(date(2025, 1, 6), 100, 100.0, 0.001)
    bench = _make_daily_bars(date(2025, 1, 6), 100, 1000.0, 0.0005)
    assert compute_latest_mansfield_rs(asset, bench, "US", sma_weeks=52) is None


def test_mansfield_rs_outperforming_asset_is_positive():
    # ~300 trading days = ~60 weeks (> 52 weeks)
    asset = _make_daily_bars(date(2024, 1, 1), 320, 100.0, 0.002)
    bench = _make_daily_bars(date(2024, 1, 1), 320, 1000.0, 0.0005)
    val = compute_latest_mansfield_rs(asset, bench, "US", sma_weeks=52)
    assert val is not None
    assert val > 0.0


def test_mansfield_rs_underperforming_asset_is_negative():
    asset = _make_daily_bars(date(2024, 1, 1), 320, 100.0, 0.0002)
    bench = _make_daily_bars(date(2024, 1, 1), 320, 1000.0, 0.002)
    val = compute_latest_mansfield_rs(asset, bench, "SET", sma_weeks=52)
    assert val is not None
    assert val < 0.0


def test_mansfield_rs_identical_series_is_zero():
    asset = _make_daily_bars(date(2024, 1, 1), 320, 100.0, 0.001)
    bench = _make_daily_bars(date(2024, 1, 1), 320, 200.0, 0.001)
    series = compute_mansfield_rs_series(asset, bench, "US", sma_weeks=52)
    assert len(series) >= 52
    assert series[-1].mansfield_rs == pytest.approx(0.0, abs=1e-4)
