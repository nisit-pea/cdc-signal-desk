"""One-time importer for Investing.com Thai SET Index CSV into `daily_ohlcv`."""

from __future__ import annotations

from pathlib import Path
import re
import sys

import pandas as pd

from .indicators import OHLCVBar
from .run_pipeline import get_postgres_conn, upsert_pg_daily_ohlcv

_VOL_MULT = {"K": 1_000.0, "M": 1_000_000.0, "B": 1_000_000_000.0, "T": 1_000_000_000_000.0}


def _parse_float(val: object) -> float:
    return float(str(val).replace(",", "").strip())


def _parse_volume(val: object) -> float:
    s = str(val).replace(",", "").strip().upper()
    if not s or s == "-":
        return 0.0
    m = re.fullmatch(r"([0-9.]+)\s*([KMBT]?)", s)
    if not m:
        return 0.0
    return float(m.group(1)) * _VOL_MULT.get(m.group(2), 1.0)


def main() -> int:
    if len(sys.argv) < 2:
        print("Usage: python -m engine.import_set_csv <path_to_csv> [symbol]")
        return 1

    csv_path = Path(sys.argv[1])
    symbol = sys.argv[2].strip().upper() if len(sys.argv) >= 3 else "^SET.BK"

    df = pd.read_csv(csv_path, encoding="utf-8-sig")
    df["_date"] = pd.to_datetime(df["วันเดือนปี"], format="%m/%d/%Y")
    df = df.sort_values("_date").drop_duplicates(subset=["_date"], keep="last")

    bars: list[OHLCVBar] = []
    for _, row in df.iterrows():
        c = _parse_float(row["ล่าสุด"])
        o = _parse_float(row["ราคาเปิด"])
        h = _parse_float(row["สูงสุด"])
        lo = _parse_float(row["ต่ำสุด"])
        vol = _parse_volume(row["ปริมาณ"])
        if c <= 0:
            continue
        bars.append(
            OHLCVBar(
                time=row["_date"].date().isoformat(),
                open=o,
                high=h,
                low=lo,
                close=c,
                adj_open=o,
                adj_high=h,
                adj_low=lo,
                adj_close=c,
                volume=vol,
            )
        )

    conn = get_postgres_conn()
    try:
        with conn.cursor() as cur:
            upsert_pg_daily_ohlcv(cur, symbol, bars, max_bars=len(bars))
        conn.commit()
    finally:
        conn.close()

    print(f"[OK] Imported {len(bars)} bars for {symbol} ({bars[0].time} .. {bars[-1].time})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
