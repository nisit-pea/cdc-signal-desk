from datetime import date, datetime, timezone
import pandas as pd

from engine.run_pipeline import (
    WatchlistSymbol,
    _chunk_sequence,
    _extract_actions_from_frame,
    _extract_ticker_frame,
    _parse_yfinance_ohlcv_frame,
    load_pg_corporate_actions_bulk,
    sort_symbols_benchmarks_first,
)


def test_chunk_sequence_splits_evenly_and_handles_remainder():
    assert _chunk_sequence([1, 2, 3, 4, 5], 2) == [[1, 2], [3, 4], [5]]
    assert _chunk_sequence([1, 2], 10) == [[1, 2]]
    assert _chunk_sequence([], 5) == []


def test_sort_symbols_benchmarks_first():
    items = [
        WatchlistSymbol("NVDA", "US", "USD", "NVDA"),
        WatchlistSymbol("ETH-USD", "CRYPTO", "USD", "ETH-USD"),
        WatchlistSymbol("ADVANC.BK", "SET", "THB", "ADVANC.BK"),
        WatchlistSymbol("TDEX.BK", "SET", "THB", "TDEX.BK", is_tradable=False, is_index=True),
        WatchlistSymbol("^GSPC", "US", "USD", "^GSPC", is_tradable=False, is_index=True),
        WatchlistSymbol("BTC-USD", "CRYPTO", "USD", "BTC-USD"),
        WatchlistSymbol("^SET.BK", "SET", "THB", "^SET.BK", is_tradable=False, is_index=True),
    ]
    ordered = [x.symbol for x in sort_symbols_benchmarks_first(items)]
    # All benchmarks/indices come before non-benchmark assets
    assert ordered[:4] == ["BTC-USD", "^SET.BK", "^GSPC", "TDEX.BK"]
    assert set(ordered[4:]) == {"ADVANC.BK", "ETH-USD", "NVDA"}


def test_parse_yfinance_frame_and_inline_actions():
    idx = pd.to_datetime(["2026-12-15", "2026-12-16", "2026-12-17"])
    df = pd.DataFrame(
        {
            "Open": [100.0, 102.0, 104.0],
            "High": [103.0, 105.0, 106.0],
            "Low": [99.0, 101.0, 103.0],
            "Close": [102.0, 104.0, 105.0],
            "Adj Close": [101.0, 104.0, 105.0],
            "Volume": [1000.0, 1500.0, 1200.0],
            "Dividends": [0.0, 2.5, 0.0],
            "Stock Splits": [0.0, 0.0, 0.0],
        },
        index=idx,
    )
    # Simulate US market still open on 2026-12-17 18:00 UTC -> drops 2026-12-17
    now_utc = datetime(2026, 12, 17, 18, 0, tzinfo=timezone.utc)
    bars = _parse_yfinance_ohlcv_frame(
        df, "US", yahoo_sym="TEST", preheat_bars=250, drop_unclosed_today=True, now_utc=now_utc
    )
    assert [b.time for b in bars] == ["2026-12-15", "2026-12-16"]

    actions = _extract_actions_from_frame(df, "US", min_bar_date="2026-12-15")
    assert actions is not None
    assert len(actions) == 1
    assert actions[0].type == "XD"
    assert actions[0].ex_date == "2026-12-16"
    assert actions[0].raw_drop_amount == 2.5


def test_extract_ticker_frame_handles_multiindex_both_orientations():
    idx = pd.to_datetime(["2026-12-15", "2026-12-16"])
    cols = pd.MultiIndex.from_tuples(
        [("NVDA", "Close"), ("NVDA", "Open"), ("MSFT", "Close"), ("MSFT", "Open")]
    )
    df = pd.DataFrame([[120.0, 118.0, 450.0, 445.0], [122.0, 121.0, 455.0, 450.0]], index=idx, columns=cols)
    nvda_df = _extract_ticker_frame(df, "NVDA", single_ticker=False, pd=pd)
    assert nvda_df is not None
    assert list(nvda_df.columns) == ["Close", "Open"]
    assert _extract_ticker_frame(df, "MISSING", single_ticker=False, pd=pd) is None


def test_load_pg_corporate_actions_bulk_single_query():
    class FakeCursor:
        def __init__(self):
            self.queries = []

        def execute(self, sql, params=None):
            self.queries.append((sql, params))

        def fetchall(self):
            return [
                ("ADVANC.BK", date(2026, 8, 15), "XD", "฿4.80/sh", 4.8, None, "YFINANCE"),
                ("CPALL.BK", date(2026, 5, 1), "XD", "฿1.25/sh", 1.25, None, "MANUAL"),
            ]

    cur = FakeCursor()
    grouped = load_pg_corporate_actions_bulk(cur, ["ADVANC.BK", "CPALL.BK", "PTT.BK"])
    assert len(cur.queries) == 1
    assert len(grouped["ADVANC.BK"]) == 1
    assert grouped["ADVANC.BK"][0].source == "YFINANCE"
    assert len(grouped["CPALL.BK"]) == 1
    assert grouped["CPALL.BK"][0].source == "MANUAL"
    assert grouped["PTT.BK"] == []
