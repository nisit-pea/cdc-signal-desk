"""Read-Only / Info-Only Fundamental Snapshot Fetcher (SET & US Equities).

Design principles:
- Strictly informational (Valuation, Profitability, Growth, Financial Health & Cash Flow).
  NEVER feeds into CDC ActionZone signals, Entry Gates, or Paper Portfolio execution.
- Runs ONLY for `SET` and `US` equities (automatically skips `GOLD`, `CRYPTO`, `INDEX`).
- Smart TTL Refresh (configurable via constants or environment variables):
    * New symbols (no row yet, or `first_synced_at` within `NEW_WINDOW_DAYS` [default 7d],
      or `fetch_status != 'OK'`): fetch immediately and refresh at most once per
      `NEW_TTL_HOURS` (default 24h).
    * Existing healthy symbols: refresh once per `EXISTING_TTL_DAYS` (default 7d).
- Fully fail-soft: catches per-symbol and module-level errors so Yahoo slowness / rate
  limits NEVER fail `engine.run_pipeline` or `engine.paper_trader`.

Verified yfinance 1.8.0 unit normalization:
- `currency` -> `price_currency` (market_cap denomination)
- `financialCurrency` -> `financial_currency` (cash, debt, OCF, FCF denomination; differs on ADRs like TSM=TWD, SKHY=KRW)
- `operatingMargins`, `profitMargins`, `returnOnEquity`, `returnOnAssets`,
  `revenueGrowth`, `earningsGrowth` -> already decimal fractions (stored as-is)
- `debtToEquity` -> percentage points in yfinance (e.g. 49.681 = 49.68% = 0.4968x) -> divided by 100.0
- `dividendYield` -> percentage points in yfinance 1.8.0 (e.g. 5.13 = 5.13%) -> divided by 100.0
  (fallback to `trailingAnnualDividendYield` only if in sane decimal range [0.0, 0.50])
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
import math
import os
import sys
import time
from typing import Any, Callable, Mapping, Optional, Sequence

SUPPORTED_MARKETS: frozenset[str] = frozenset({"SET", "US"})

NEW_TTL_HOURS: int = int(os.environ.get("FUNDAMENTALS_NEW_TTL_HOURS", "24"))
EXISTING_TTL_DAYS: int = int(os.environ.get("FUNDAMENTALS_EXISTING_TTL_DAYS", "7"))
NEW_WINDOW_DAYS: int = int(os.environ.get("FUNDAMENTALS_NEW_WINDOW_DAYS", "7"))
REQUEST_DELAY_SEC: float = float(os.environ.get("FUNDAMENTALS_REQUEST_DELAY_SEC", "0.35"))

_METRIC_FIELDS: tuple[str, ...] = (
    "market_cap",
    "trailing_pe",
    "forward_pe",
    "price_to_book",
    "ev_to_ebitda",
    "ev_to_revenue",
    "operating_margin",
    "profit_margin",
    "roe",
    "roa",
    "revenue_growth_yoy",
    "earnings_growth_yoy",
    "total_cash",
    "total_debt",
    "debt_to_equity",
    "current_ratio",
    "operating_cash_flow",
    "free_cash_flow",
    "dividend_yield",
)


@dataclass(frozen=True, slots=True)
class ExistingFundamentalMeta:
    """Minimal TTL metadata loaded from `symbol_fundamentals`."""

    symbol: str
    first_synced_at: Optional[datetime]
    updated_at: Optional[datetime]
    fetch_status: str


@dataclass(frozen=True, slots=True)
class FundamentalRecord:
    """Normalized 19-metric fundamental snapshot ready for PostgreSQL upsert."""

    symbol: str
    market: str  # "SET" | "US"
    price_currency: Optional[str] = None
    financial_currency: Optional[str] = None
    most_recent_quarter: Optional[str] = None  # YYYY-MM-DD
    fiscal_year_end: Optional[str] = None  # YYYY-MM-DD

    # Valuation (6)
    market_cap: Optional[float] = None
    trailing_pe: Optional[float] = None
    forward_pe: Optional[float] = None
    price_to_book: Optional[float] = None
    ev_to_ebitda: Optional[float] = None
    ev_to_revenue: Optional[float] = None

    # Profitability (4, decimal fraction)
    operating_margin: Optional[float] = None
    profit_margin: Optional[float] = None
    roe: Optional[float] = None
    roa: Optional[float] = None

    # Growth (2, decimal fraction)
    revenue_growth_yoy: Optional[float] = None
    earnings_growth_yoy: Optional[float] = None

    # Financial Health & Cash Flow (7)
    total_cash: Optional[float] = None
    total_debt: Optional[float] = None
    debt_to_equity: Optional[float] = None  # ratio x (Yahoo % / 100)
    current_ratio: Optional[float] = None
    operating_cash_flow: Optional[float] = None
    free_cash_flow: Optional[float] = None
    dividend_yield: Optional[float] = None  # decimal fraction (Yahoo % / 100)

    fetch_status: str = "OK"  # "OK" | "EMPTY" | "ERROR"
    error_message: Optional[str] = None


@dataclass(frozen=True, slots=True)
class FundamentalsSyncSummary:
    """Result counters returned by `sync_fundamentals_postgres`."""

    total: int
    fetched_ok: int
    fetched_empty: int
    fetched_error: int
    skipped: int


def _to_utc_datetime(val: Optional[datetime]) -> Optional[datetime]:
    if val is None:
        return None
    if val.tzinfo is None:
        return val.replace(tzinfo=timezone.utc)
    return val.astimezone(timezone.utc)


def _clean_float(
    val: Any,
    *,
    min_val: Optional[float] = None,
    max_val: Optional[float] = None,
    decimals: Optional[int] = None,
) -> Optional[float]:
    if val is None or isinstance(val, bool):
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num):
        return None
    if min_val is not None and num < min_val:
        return None
    if max_val is not None and num > max_val:
        return None
    return round(num, decimals) if decimals is not None else num


def _clean_currency(val: Any) -> Optional[str]:
    if not isinstance(val, str):
        return None
    cleaned = val.strip().upper()
    if not cleaned or len(cleaned) > 10:
        return None
    return cleaned


def _epoch_to_iso_date(val: Any) -> Optional[str]:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, datetime):
        return val.date().isoformat()
    if isinstance(val, date):
        return val.isoformat()
    if isinstance(val, str):
        s = val.strip()
        return s[:10] if len(s) >= 10 else None
    try:
        ts = float(val)
        if not math.isfinite(ts) or ts <= 0:
            return None
        return datetime.fromtimestamp(ts, tz=timezone.utc).date().isoformat()
    except (TypeError, ValueError, OSError, OverflowError):
        return None


def to_yahoo_equity_ticker(symbol: str, market: str) -> str:
    """Resolve Yahoo Finance ticker for SET/US symbols."""
    clean = symbol.strip().upper()
    mkt = market.strip().upper()
    if mkt == "SET" and not clean.endswith(".BK"):
        return f"{clean}.BK"
    return clean


def should_refresh_fundamental(
    existing: Optional[ExistingFundamentalMeta],
    *,
    now_utc: Optional[datetime] = None,
    new_ttl_hours: int = NEW_TTL_HOURS,
    existing_ttl_days: int = EXISTING_TTL_DAYS,
    new_window_days: int = NEW_WINDOW_DAYS,
    force: bool = False,
) -> tuple[bool, str]:
    """Determine whether a symbol's fundamentals should be refreshed under Smart TTL."""
    if force:
        return True, "force"
    if existing is None:
        return True, "missing"

    now = _to_utc_datetime(now_utc) or datetime.now(timezone.utc)
    first_synced = _to_utc_datetime(existing.first_synced_at)
    updated_at = _to_utc_datetime(existing.updated_at)
    status = (existing.fetch_status or "").strip().upper()

    is_new_or_retry = (
        status != "OK"
        or first_synced is None
        or (now - first_synced) <= timedelta(days=max(0, new_window_days))
    )

    if is_new_or_retry:
        if updated_at is None or (now - updated_at) >= timedelta(hours=max(1, new_ttl_hours)):
            return True, "new_or_retry_due"
        return False, "ttl_active_new"

    if updated_at is None or (now - updated_at) >= timedelta(days=max(1, existing_ttl_days)):
        return True, "existing_weekly_due"
    return False, "ttl_active_weekly"


def normalize_yfinance_info(
    symbol: str,
    market: str,
    info: Optional[Mapping[str, Any]],
    *,
    default_currency: Optional[str] = None,
) -> FundamentalRecord:
    """Normalize raw `yf.Ticker(sym).info` dict into unit-consistent FundamentalRecord."""
    mkt = market.strip().upper()
    fallback_curr = _clean_currency(default_currency) or ("THB" if mkt == "SET" else "USD")

    if not isinstance(info, Mapping) or len(info) == 0:
        return FundamentalRecord(
            symbol=symbol,
            market=mkt,
            price_currency=fallback_curr,
            financial_currency=fallback_curr,
            fetch_status="EMPTY",
        )

    price_currency = _clean_currency(info.get("currency")) or fallback_curr
    financial_currency = _clean_currency(info.get("financialCurrency")) or price_currency

    # Debt-to-Equity: yfinance reports percentage points (e.g., 49.681 = 49.68% -> 0.4968x)
    raw_dte = _clean_float(info.get("debtToEquity"), min_val=0.0, max_val=100_000.0)
    debt_to_equity = round(raw_dte / 100.0, 4) if raw_dte is not None else None

    # Dividend Yield: yfinance 1.8.0 reports `dividendYield` in percentage points (5.13 = 5.13%).
    # Fallback to `trailingAnnualDividendYield` (decimal) only if sane [0, 0.50] to guard ADRs.
    raw_div_pct = _clean_float(info.get("dividendYield"), min_val=0.0, max_val=100.0)
    if raw_div_pct is not None:
        dividend_yield: Optional[float] = round(raw_div_pct / 100.0, 6)
    else:
        raw_trailing = _clean_float(
            info.get("trailingAnnualDividendYield"), min_val=0.0, max_val=0.50
        )
        dividend_yield = round(raw_trailing, 6) if raw_trailing is not None else None

    record = FundamentalRecord(
        symbol=symbol,
        market=mkt,
        price_currency=price_currency,
        financial_currency=financial_currency,
        most_recent_quarter=_epoch_to_iso_date(info.get("mostRecentQuarter")),
        fiscal_year_end=_epoch_to_iso_date(info.get("lastFiscalYearEnd")),
        # Valuation (6)
        market_cap=_clean_float(info.get("marketCap"), min_val=0.0, decimals=2),
        trailing_pe=_clean_float(info.get("trailingPE"), min_val=-100_000.0, max_val=100_000.0, decimals=4),
        forward_pe=_clean_float(info.get("forwardPE"), min_val=-100_000.0, max_val=100_000.0, decimals=4),
        price_to_book=_clean_float(info.get("priceToBook"), min_val=-10_000.0, max_val=100_000.0, decimals=4),
        ev_to_ebitda=_clean_float(info.get("enterpriseToEbitda"), min_val=-100_000.0, max_val=100_000.0, decimals=4),
        ev_to_revenue=_clean_float(info.get("enterpriseToRevenue"), min_val=-100_000.0, max_val=100_000.0, decimals=4),
        # Profitability (4, decimal fraction)
        operating_margin=_clean_float(info.get("operatingMargins"), min_val=-100.0, max_val=100.0, decimals=6),
        profit_margin=_clean_float(info.get("profitMargins"), min_val=-100.0, max_val=100.0, decimals=6),
        roe=_clean_float(info.get("returnOnEquity"), min_val=-100.0, max_val=100.0, decimals=6),
        roa=_clean_float(info.get("returnOnAssets"), min_val=-100.0, max_val=100.0, decimals=6),
        # Growth (2, decimal fraction)
        revenue_growth_yoy=_clean_float(info.get("revenueGrowth"), min_val=-100.0, max_val=1000.0, decimals=6),
        earnings_growth_yoy=_clean_float(info.get("earningsGrowth"), min_val=-100.0, max_val=1000.0, decimals=6),
        # Financial Health & Cash Flow (7)
        total_cash=_clean_float(info.get("totalCash"), decimals=2),
        total_debt=_clean_float(info.get("totalDebt"), min_val=0.0, decimals=2),
        debt_to_equity=debt_to_equity,
        current_ratio=_clean_float(info.get("currentRatio"), min_val=0.0, max_val=10_000.0, decimals=4),
        operating_cash_flow=_clean_float(info.get("operatingCashflow"), decimals=2),
        free_cash_flow=_clean_float(info.get("freeCashflow"), decimals=2),
        dividend_yield=dividend_yield,
        fetch_status="OK",
        error_message=None,
    )

    populated_count = sum(getattr(record, f) is not None for f in _METRIC_FIELDS)
    if populated_count == 0:
        return FundamentalRecord(
            symbol=record.symbol,
            market=record.market,
            price_currency=record.price_currency,
            financial_currency=record.financial_currency,
            most_recent_quarter=record.most_recent_quarter,
            fiscal_year_end=record.fiscal_year_end,
            fetch_status="EMPTY",
            error_message=None,
        )

    return record


def fetch_fundamental_yfinance(
    symbol: str,
    market: str,
    *,
    default_currency: Optional[str] = None,
) -> FundamentalRecord:
    """Fail-soft Yahoo Finance `.info` fetcher for a single SET/US symbol."""
    mkt = market.strip().upper()
    fallback_curr = _clean_currency(default_currency) or ("THB" if mkt == "SET" else "USD")
    try:
        import yfinance as yf  # type: ignore[import-not-found]

        yahoo_sym = to_yahoo_equity_ticker(symbol, mkt)
        ticker = yf.Ticker(yahoo_sym)
        info = ticker.info
        return normalize_yfinance_info(
            symbol,
            mkt,
            info if isinstance(info, Mapping) else None,
            default_currency=fallback_curr,
        )
    except Exception as exc:
        err_msg = f"{type(exc).__name__}: {exc}"[:400]
        return FundamentalRecord(
            symbol=symbol,
            market=mkt,
            price_currency=fallback_curr,
            financial_currency=fallback_curr,
            fetch_status="ERROR",
            error_message=err_msg,
        )


def upsert_pg_fundamental(cur: Any, rec: FundamentalRecord) -> None:
    """Upsert a single fundamental record.

    - Never overwrites `first_synced_at` on conflict.
    - On `fetch_status = 'ERROR'`, preserves previously cached non-null metrics
      while recording `updated_at`, `fetch_status = 'ERROR'`, and `error_message`.
    """
    cur.execute(
        """
        INSERT INTO symbol_fundamentals (
            symbol, market, price_currency, financial_currency,
            most_recent_quarter, fiscal_year_end,
            market_cap, trailing_pe, forward_pe, price_to_book,
            ev_to_ebitda, ev_to_revenue,
            operating_margin, profit_margin, roe, roa,
            revenue_growth_yoy, earnings_growth_yoy,
            total_cash, total_debt, debt_to_equity, current_ratio,
            operating_cash_flow, free_cash_flow, dividend_yield,
            first_synced_at, updated_at, fetch_status, error_message
        ) VALUES (
            %s, %s, %s, %s,
            %s, %s,
            %s, %s, %s, %s,
            %s, %s,
            %s, %s, %s, %s,
            %s, %s,
            %s, %s, %s, %s,
            %s, %s, %s,
            NOW(), NOW(), %s, %s
        )
        ON CONFLICT (symbol) DO UPDATE SET
            market              = EXCLUDED.market,
            price_currency      = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN COALESCE(symbol_fundamentals.price_currency, EXCLUDED.price_currency) ELSE EXCLUDED.price_currency END,
            financial_currency  = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN COALESCE(symbol_fundamentals.financial_currency, EXCLUDED.financial_currency) ELSE EXCLUDED.financial_currency END,
            most_recent_quarter = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.most_recent_quarter ELSE EXCLUDED.most_recent_quarter END,
            fiscal_year_end     = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.fiscal_year_end ELSE EXCLUDED.fiscal_year_end END,
            market_cap          = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.market_cap ELSE EXCLUDED.market_cap END,
            trailing_pe         = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.trailing_pe ELSE EXCLUDED.trailing_pe END,
            forward_pe          = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.forward_pe ELSE EXCLUDED.forward_pe END,
            price_to_book       = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.price_to_book ELSE EXCLUDED.price_to_book END,
            ev_to_ebitda        = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.ev_to_ebitda ELSE EXCLUDED.ev_to_ebitda END,
            ev_to_revenue       = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.ev_to_revenue ELSE EXCLUDED.ev_to_revenue END,
            operating_margin    = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.operating_margin ELSE EXCLUDED.operating_margin END,
            profit_margin       = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.profit_margin ELSE EXCLUDED.profit_margin END,
            roe                 = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.roe ELSE EXCLUDED.roe END,
            roa                 = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.roa ELSE EXCLUDED.roa END,
            revenue_growth_yoy  = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.revenue_growth_yoy ELSE EXCLUDED.revenue_growth_yoy END,
            earnings_growth_yoy = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.earnings_growth_yoy ELSE EXCLUDED.earnings_growth_yoy END,
            total_cash          = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.total_cash ELSE EXCLUDED.total_cash END,
            total_debt          = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.total_debt ELSE EXCLUDED.total_debt END,
            debt_to_equity      = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.debt_to_equity ELSE EXCLUDED.debt_to_equity END,
            current_ratio       = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.current_ratio ELSE EXCLUDED.current_ratio END,
            operating_cash_flow = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.operating_cash_flow ELSE EXCLUDED.operating_cash_flow END,
            free_cash_flow      = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.free_cash_flow ELSE EXCLUDED.free_cash_flow END,
            dividend_yield      = CASE WHEN EXCLUDED.fetch_status = 'ERROR' THEN symbol_fundamentals.dividend_yield ELSE EXCLUDED.dividend_yield END,
            updated_at          = NOW(),
            fetch_status        = EXCLUDED.fetch_status,
            error_message       = EXCLUDED.error_message
        """,
        (
            rec.symbol,
            rec.market,
            rec.price_currency,
            rec.financial_currency,
            rec.most_recent_quarter,
            rec.fiscal_year_end,
            rec.market_cap,
            rec.trailing_pe,
            rec.forward_pe,
            rec.price_to_book,
            rec.ev_to_ebitda,
            rec.ev_to_revenue,
            rec.operating_margin,
            rec.profit_margin,
            rec.roe,
            rec.roa,
            rec.revenue_growth_yoy,
            rec.earnings_growth_yoy,
            rec.total_cash,
            rec.total_debt,
            rec.debt_to_equity,
            rec.current_ratio,
            rec.operating_cash_flow,
            rec.free_cash_flow,
            rec.dividend_yield,
            rec.fetch_status,
            rec.error_message,
        ),
    )


def _load_target_symbols(
    cur: Any,
    market: str,
    symbol_filter: Optional[Sequence[str]] = None,
) -> list[tuple[str, str, str]]:
    """Return active (symbol, market, currency) restricted strictly to SET and US."""
    mkt = market.strip().upper()
    if mkt == "ALL":
        target_markets = ["SET", "US"]
    elif mkt in SUPPORTED_MARKETS:
        target_markets = [mkt]
    else:
        return []

    if symbol_filter:
        clean_syms = [s.strip().upper() for s in symbol_filter if s and s.strip()]
        if not clean_syms:
            return []
        cur.execute(
            """
            SELECT symbol, market, currency
            FROM watchlist_symbols
            WHERE is_active = TRUE
              AND market = ANY(%s)
              AND UPPER(symbol) = ANY(%s)
            ORDER BY market ASC, symbol ASC
            """,
            (target_markets, clean_syms),
        )
    else:
        cur.execute(
            """
            SELECT symbol, market, currency
            FROM watchlist_symbols
            WHERE is_active = TRUE
              AND market = ANY(%s)
            ORDER BY market ASC, symbol ASC
            """,
            (target_markets,),
        )
    return [(str(r[0]), str(r[1]).upper(), str(r[2]).upper()) for r in cur.fetchall()]


def _load_existing_meta(
    cur: Any, symbols: Sequence[str]
) -> dict[str, ExistingFundamentalMeta]:
    if not symbols:
        return {}
    cur.execute(
        """
        SELECT symbol, first_synced_at, updated_at, fetch_status
        FROM symbol_fundamentals
        WHERE symbol = ANY(%s)
        """,
        (list(symbols),),
    )
    return {
        str(r[0]): ExistingFundamentalMeta(
            symbol=str(r[0]),
            first_synced_at=r[1],
            updated_at=r[2],
            fetch_status=str(r[3] or "OK"),
        )
        for r in cur.fetchall()
    }


def sync_fundamentals_postgres(
    *,
    market: str = "ALL",
    force: bool = False,
    symbols: Optional[Sequence[str]] = None,
    delay_sec: Optional[float] = None,
    new_ttl_hours: Optional[int] = None,
    existing_ttl_days: Optional[int] = None,
    new_window_days: Optional[int] = None,
    conn: Any = None,
    fetcher: Optional[Callable[..., FundamentalRecord]] = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> FundamentalsSyncSummary:
    """Fail-soft Smart TTL sync of `symbol_fundamentals` for SET and US equities."""
    mkt = market.strip().upper()
    if mkt != "ALL" and mkt not in SUPPORTED_MARKETS:
        print(f"[Fundamentals] Market={mkt} skipped (only SET and US supported)")
        return FundamentalsSyncSummary(0, 0, 0, 0, 0)

    eff_delay = REQUEST_DELAY_SEC if delay_sec is None else max(0.0, delay_sec)
    eff_new_ttl = NEW_TTL_HOURS if new_ttl_hours is None else new_ttl_hours
    eff_existing_ttl = EXISTING_TTL_DAYS if existing_ttl_days is None else existing_ttl_days
    eff_new_window = NEW_WINDOW_DAYS if new_window_days is None else new_window_days
    fetch_fn = fetcher or fetch_fundamental_yfinance

    owns_conn = conn is None
    if owns_conn:
        from .run_pipeline import get_postgres_conn

        conn = get_postgres_conn()

    fetched_ok = 0
    fetched_empty = 0
    fetched_error = 0
    skipped = 0
    total = 0

    try:
        with conn.cursor() as cur:
            targets = _load_target_symbols(cur, mkt, symbol_filter=symbols)
            total = len(targets)
            if total == 0:
                print(f"[Fundamentals] No active SET/US symbols found (market={mkt})")
                return FundamentalsSyncSummary(0, 0, 0, 0, 0)

            existing_map = _load_existing_meta(cur, [t[0] for t in targets])
            now_utc = datetime.now(timezone.utc)
            calls_made = 0

            for sym, sym_mkt, sym_curr in targets:
                due, reason = should_refresh_fundamental(
                    existing_map.get(sym),
                    now_utc=now_utc,
                    new_ttl_hours=eff_new_ttl,
                    existing_ttl_days=eff_existing_ttl,
                    new_window_days=eff_new_window,
                    force=force,
                )
                if not due:
                    skipped += 1
                    continue

                if calls_made > 0 and eff_delay > 0:
                    sleep_fn(eff_delay)
                calls_made += 1

                try:
                    rec = fetch_fn(sym, sym_mkt, default_currency=sym_curr)
                    upsert_pg_fundamental(cur, rec)
                    conn.commit()
                    if rec.fetch_status == "OK":
                        fetched_ok += 1
                    elif rec.fetch_status == "EMPTY":
                        fetched_empty += 1
                    else:
                        fetched_error += 1
                    print(
                        f"  [Fundamentals][{rec.fetch_status}] {sym} ({sym_mkt}, {reason}): "
                        f"price={rec.price_currency}, fin={rec.financial_currency}"
                        + (f" — {rec.error_message}" if rec.error_message else "")
                    )
                except Exception as exc:
                    conn.rollback()
                    fetched_error += 1
                    print(
                        f"  [Fundamentals][WARN] {sym}: upsert/fetch failed ({exc})",
                        file=sys.stderr,
                    )
    finally:
        if owns_conn:
            conn.close()

    print(
        f"[Fundamentals] Completed market={mkt}: total={total}, "
        f"ok={fetched_ok}, empty={fetched_empty}, error={fetched_error}, skipped_ttl={skipped}"
    )
    return FundamentalsSyncSummary(
        total=total,
        fetched_ok=fetched_ok,
        fetched_empty=fetched_empty,
        fetched_error=fetched_error,
        skipped=skipped,
    )


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Sync Read-Only Fundamental Highlights (SET & US) with Smart TTL"
    )
    parser.add_argument(
        "--market",
        choices=("ALL", "SET", "US"),
        default="ALL",
        help="Market filter (SET, US, or ALL for both SET and US)",
    )
    parser.add_argument(
        "--symbol",
        action="append",
        default=None,
        help="Optional specific symbol(s) to sync (can be repeated)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Ignore Smart TTL and refresh selected symbols immediately",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=REQUEST_DELAY_SEC,
        help=f"Seconds between Yahoo Finance requests (default {REQUEST_DELAY_SEC})",
    )
    args = parser.parse_args(argv)

    try:
        sync_fundamentals_postgres(
            market=args.market,
            force=args.force,
            symbols=args.symbol,
            delay_sec=args.delay,
        )
    except Exception as exc:
        print(f"[Fundamentals][FATAL] {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
