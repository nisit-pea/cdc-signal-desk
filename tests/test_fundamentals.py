"""Unit tests for Read-Only / Info-Only Fundamental Snapshot Engine (`engine/fundamentals.py`)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import math
from typing import Any

from engine.fundamentals import (
    ExistingFundamentalMeta,
    FundamentalRecord,
    normalize_yfinance_info,
    should_refresh_fundamental,
    sync_fundamentals_postgres,
    to_yahoo_equity_ticker,
)


def test_normalize_standard_set_equity_units() -> None:
    """Verify yfinance 1.8.0 unit normalization on ADVANC.BK-like payload."""
    info = {
        "currency": "THB",
        "financialCurrency": "THB",
        "marketCap": 1017179734016,
        "trailingPE": 18.496485,
        "forwardPE": 17.843521,
        "priceToBook": 26.057142,
        "enterpriseToEbitda": 11.591,
        "enterpriseToRevenue": 5.492,
        "operatingMargins": 0.31264,
        "profitMargins": 0.23675,
        "returnOnEquity": 0.83048,
        "returnOnAssets": 0.10768,
        "revenueGrowth": 0.068,
        "earningsGrowth": 0.121,
        "totalCash": 11367683072,
        "totalDebt": 269915684864,
        "debtToEquity": 689.648,  # percentage points -> 6.8965x
        "currentRatio": 0.319,
        "operatingCashflow": 118418825216,
        "freeCashflow": 75571953664,
        "dividendYield": 5.13,  # percentage points -> 0.0513
        "trailingAnnualDividendYield": 0.05044,
        "mostRecentQuarter": 1790726400,  # 2026-09-30 UTC
        "lastFiscalYearEnd": 1767139200,  # 2025-12-31 UTC
    }
    rec = normalize_yfinance_info("ADVANC.BK", "SET", info)

    assert rec.fetch_status == "OK"
    assert rec.price_currency == "THB"
    assert rec.financial_currency == "THB"
    assert rec.most_recent_quarter == "2026-09-30"
    assert rec.fiscal_year_end == "2025-12-31"
    assert rec.debt_to_equity == 6.8965
    assert rec.dividend_yield == 0.0513
    assert rec.operating_margin == 0.31264
    assert rec.roe == 0.83048
    assert rec.free_cash_flow == 75571953664.0


def test_normalize_bank_handles_nullable_fields_gracefully() -> None:
    """Banks like SCB.BK have null EV/EBITDA, D/E, Current Ratio, and FCF."""
    info = {
        "currency": "THB",
        "financialCurrency": "THB",
        "marketCap": 525268746240,
        "trailingPE": 12.2738,
        "forwardPE": 11.6117,
        "priceToBook": 1.0845,
        "enterpriseToEbitda": None,
        "enterpriseToRevenue": 0.5,
        "operatingMargins": 0.44815,
        "profitMargins": 0.34339,
        "returnOnEquity": 0.08728,
        "returnOnAssets": 0.01185,
        "revenueGrowth": -0.075,
        "earningsGrowth": -0.115,
        "totalCash": 645585174528,
        "totalDebt": 174233468928,
        "debtToEquity": None,
        "currentRatio": None,
        "operatingCashflow": 54654443520,
        "freeCashflow": None,
        "dividendYield": 7.35,
    }
    rec = normalize_yfinance_info("SCB.BK", "SET", info)

    assert rec.fetch_status == "OK"
    assert rec.ev_to_ebitda is None
    assert rec.debt_to_equity is None
    assert rec.current_ratio is None
    assert rec.free_cash_flow is None
    assert rec.dividend_yield == 0.0735
    assert rec.roe == 0.08728


def test_normalize_adr_preserves_separate_price_and_financial_currency() -> None:
    """ADRs like TSM (USD/TWD) and SKHY (USD/KRW) keep distinct currencies & guard broken trailing yields."""
    tsm_info = {
        "currency": "USD",
        "financialCurrency": "TWD",
        "marketCap": 1805463060480,
        "trailingPE": 22.56,
        "debtToEquity": 15.188,
        "dividendYield": 1.13,
        "totalCash": 4016968302592,
        "totalDebt": 1069741834240,
    }
    tsm = normalize_yfinance_info("TSM", "US", tsm_info)
    assert tsm.fetch_status == "OK"
    assert tsm.price_currency == "USD"
    assert tsm.financial_currency == "TWD"
    assert tsm.debt_to_equity == 0.1519
    assert tsm.dividend_yield == 0.0113

    # SKHY-like ADR where `dividendYield` is missing and `trailingAnnualDividendYield` is broken (107.85)
    skhy_info = {
        "currency": "USD",
        "financialCurrency": "KRW",
        "marketCap": 877447151616,
        "trailingPE": 6.886,
        "debtToEquity": 5.865,
        "dividendYield": None,
        "trailingAnnualDividendYield": 107.8516,  # broken KRW/USD mismatch -> must reject
        "freeCashflow": None,
    }
    skhy = normalize_yfinance_info("SKHY", "US", skhy_info)
    assert skhy.fetch_status == "OK"
    assert skhy.price_currency == "USD"
    assert skhy.financial_currency == "KRW"
    assert skhy.debt_to_equity == 0.0587
    assert skhy.dividend_yield is None


def test_normalize_ipo_or_empty_payload_marks_empty_and_guards_non_finite() -> None:
    empty = normalize_yfinance_info("NEWIPO", "US", {})
    assert empty.fetch_status == "EMPTY"
    assert empty.price_currency == "USD"
    assert empty.financial_currency == "USD"

    nan_only = normalize_yfinance_info(
        "BADVAL",
        "SET",
        {"trailingPE": math.nan, "marketCap": math.inf, "dividendYield": -5.0},
    )
    assert nan_only.fetch_status == "EMPTY"
    assert nan_only.trailing_pe is None
    assert nan_only.market_cap is None
    assert nan_only.dividend_yield is None


def test_smart_ttl_24h_new_vs_7d_existing_and_error_retry() -> None:
    now = datetime(2026, 12, 25, 12, 0, tzinfo=timezone.utc)

    # 1. Missing row -> fetch immediately
    due, reason = should_refresh_fundamental(None, now_utc=now)
    assert due is True and reason == "missing"

    # 2. Brand new symbol (first_synced 1h ago, updated 1h ago) -> skip (< 24h)
    new_fresh = ExistingFundamentalMeta(
        symbol="SKHY",
        first_synced_at=now - timedelta(hours=1),
        updated_at=now - timedelta(hours=1),
        fetch_status="OK",
    )
    due, reason = should_refresh_fundamental(new_fresh, now_utc=now)
    assert due is False and reason == "ttl_active_new"

    # 3. New symbol within 7d window (first_synced 3d ago, updated 25h ago) -> due (>= 24h)
    new_stale = ExistingFundamentalMeta(
        symbol="SKHY",
        first_synced_at=now - timedelta(days=3),
        updated_at=now - timedelta(hours=25),
        fetch_status="OK",
    )
    due, reason = should_refresh_fundamental(new_stale, now_utc=now)
    assert due is True and reason == "new_or_retry_due"

    # 4. Existing healthy symbol (first_synced 30d ago, updated 3d ago) -> skip (< 7d)
    existing_fresh = ExistingFundamentalMeta(
        symbol="AMZN",
        first_synced_at=now - timedelta(days=30),
        updated_at=now - timedelta(days=3),
        fetch_status="OK",
    )
    due, reason = should_refresh_fundamental(existing_fresh, now_utc=now)
    assert due is False and reason == "ttl_active_weekly"

    # 5. Existing healthy symbol (first_synced 30d ago, updated 8d ago) -> due (>= 7d)
    existing_stale = ExistingFundamentalMeta(
        symbol="AMZN",
        first_synced_at=now - timedelta(days=30),
        updated_at=now - timedelta(days=8),
        fetch_status="OK",
    )
    due, reason = should_refresh_fundamental(existing_stale, now_utc=now)
    assert due is True and reason == "existing_weekly_due"

    # 6. Existing symbol whose last fetch failed -> 24h retry policy
    err_recent = ExistingFundamentalMeta(
        symbol="ERR1",
        first_synced_at=now - timedelta(days=30),
        updated_at=now - timedelta(hours=4),
        fetch_status="ERROR",
    )
    assert should_refresh_fundamental(err_recent, now_utc=now) == (False, "ttl_active_new")

    err_due = ExistingFundamentalMeta(
        symbol="ERR1",
        first_synced_at=now - timedelta(days=30),
        updated_at=now - timedelta(hours=24),
        fetch_status="ERROR",
    )
    assert should_refresh_fundamental(err_due, now_utc=now) == (True, "new_or_retry_due")

    # 7. Force overrides TTL
    assert should_refresh_fundamental(existing_fresh, now_utc=now, force=True) == (True, "force")


def test_sync_fundamentals_fail_soft_and_skips_non_equity_markets() -> None:
    """Non-equity markets return 0 immediately; per-symbol exception never aborts batch."""
    summary_crypto = sync_fundamentals_postgres(market="CRYPTO")
    assert summary_crypto.total == 0
    summary_gold = sync_fundamentals_postgres(market="GOLD")
    assert summary_gold.total == 0

    class _FakeCursor:
        def __init__(self) -> None:
            self.upserted: list[str] = []
            self._rows: list[Any] = []

        def __enter__(self) -> "_FakeCursor":
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def execute(self, sql: str, params: Any = None) -> None:
            if "FROM watchlist_symbols" in sql:
                self._rows = [
                    ("ADVANC.BK", "SET", "THB"),
                    ("BROKEN", "US", "USD"),
                    ("AMZN", "US", "USD"),
                ]
            elif "FROM symbol_fundamentals" in sql:
                now = datetime.now(timezone.utc)
                # AMZN already fresh -> must be skipped without calling fetcher
                self._rows = [("AMZN", now - timedelta(days=10), now - timedelta(days=1), "OK")]
            elif "INSERT INTO symbol_fundamentals" in sql:
                self.upserted.append(params[0])
                self._rows = []

        def fetchall(self) -> list[Any]:
            return self._rows

    class _FakeConn:
        def __init__(self) -> None:
            self.cur = _FakeCursor()
            self.commits = 0
            self.rollbacks = 0

        def cursor(self) -> _FakeCursor:
            return self.cur

        def commit(self) -> None:
            self.commits += 1

        def rollback(self) -> None:
            self.rollbacks += 1

        def close(self) -> None:
            return None

    fake_conn = _FakeConn()
    fetched_calls: list[str] = []
    sleeps: list[float] = []

    def _fake_fetcher(sym: str, mkt: str, *, default_currency: str = "USD") -> FundamentalRecord:
        fetched_calls.append(sym)
        if sym == "BROKEN":
            raise RuntimeError("Simulated Yahoo 429 rate limit")
        return FundamentalRecord(
            symbol=sym,
            market=mkt,
            price_currency=default_currency,
            financial_currency=default_currency,
            market_cap=1_000_000.0,
            fetch_status="OK",
        )

    summary = sync_fundamentals_postgres(
        market="ALL",
        conn=fake_conn,
        fetcher=_fake_fetcher,
        delay_sec=0.25,
        sleep_fn=sleeps.append,
    )

    assert summary.total == 3
    assert summary.fetched_ok == 1
    assert summary.fetched_error == 1
    assert summary.skipped == 1
    assert fetched_calls == ["ADVANC.BK", "BROKEN"]  # AMZN skipped by TTL!
    assert fake_conn.cur.upserted == ["ADVANC.BK"]
    assert fake_conn.commits == 1
    assert fake_conn.rollbacks == 1
    assert sleeps == [0.25]  # Slept only between the 2 real fetches (not before 1st, not for skipped)


def test_to_yahoo_equity_ticker() -> None:
    assert to_yahoo_equity_ticker("ADVANC", "SET") == "ADVANC.BK"
    assert to_yahoo_equity_ticker("ADVANC.BK", "SET") == "ADVANC.BK"
    assert to_yahoo_equity_ticker("AMZN", "US") == "AMZN"
