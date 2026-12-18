"""Auto Paper-Trading Engine (Phase 2) for CDC Signal Desk.

Executes EOD paper trades automatically for SET (THB), US (USD), and CRYPTO (USD)
based on Phase 1 executable signals (`is_executable = TRUE`), ATR position sizing
scaled by `stage_size_mult_long`, single-sided commission + slippage, and
Corporate Action (XD) guard.

Idempotent: safe to run multiple times on the same trading date.
Forward-only: only processes signals on or after `demo_accounts.started_at`.
"""

from __future__ import annotations

import math
import os
import sys
from dataclasses import dataclass
from datetime import date
from typing import Any, Optional

LONG_ENTRY_SIGNALS = ("BUY_SIGNAL", "FIRST_GREEN_BUY", "RE_ENTRY")
VALID_MARKETS = ("SET", "US", "CRYPTO", "GOLD")


@dataclass(frozen=True)
class PaperSettings:
    risk_per_trade_pct: float = 1.0
    max_position_pct: float = 20.0
    round_set_lot: bool = True
    corp_action_guard_enabled: bool = True
    atr_stop_multiplier: float = 2.0
    atr_caution_multiplier: float = 1.5
    set_commission_pct: float = 0.075
    us_commission_pct: float = 0.15
    crypto_commission_pct: float = 0.25
    gold_commission_pct: float = 0.10
    slippage_bps_set: int = 5
    slippage_bps_us: int = 5
    slippage_bps_crypto: int = 10
    slippage_bps_gold: int = 5
    set_gate_mode: str = "B"
    us_gate_mode: str = "C"
    crypto_gate_mode: str = "A"
    gold_gate_mode: str = "B"

    def commission_pct_for(self, market: str) -> float:
        m = market.upper()
        if m == "SET":
            return self.set_commission_pct
        if m == "CRYPTO":
            return self.crypto_commission_pct
        if m == "GOLD":
            return self.gold_commission_pct
        return self.us_commission_pct

    def slippage_bps_for(self, market: str) -> int:
        m = market.upper()
        if m == "SET":
            return self.slippage_bps_set
        if m == "CRYPTO":
            return self.slippage_bps_crypto
        if m == "GOLD":
            return self.slippage_bps_gold
        return self.slippage_bps_us

    def gate_mode_for(self, market: str) -> str:
        m = market.upper()
        if m == "SET":
            raw = self.set_gate_mode
        elif m == "US":
            raw = self.us_gate_mode
        elif m == "CRYPTO":
            raw = self.crypto_gate_mode
        elif m == "GOLD":
            raw = self.gold_gate_mode
        else:
            raw = "D"
        val = str(raw or "D").strip().upper()
        return val if val in ("A", "B", "C", "D") else "D"

    def uses_stage_sizing(self, market: str) -> bool:
        """Return True when Weekly Stage sizing multiplier applies (Modes B and D)."""
        return self.gate_mode_for(market) in ("B", "D")


def apply_slippage(raw_price: float, side: str, slippage_bps: int) -> float:
    """Apply symmetric slippage in basis points (adverse to execution side)."""
    if raw_price <= 0:
        return 0.0
    bps = max(0, int(slippage_bps))
    factor = bps / 10_000.0
    if side.upper() == "BUY":
        return raw_price * (1.0 + factor)
    return raw_price * (1.0 - factor)


def get_qty_step(
    price: float,
    market: str,
    round_set_lot: bool = True,
    db_qty_step: Optional[float] = None,
) -> float:
    """Resolve minimum quantity increment (board lot for SET, fractional step for US/CRYPTO)."""
    m = market.upper()
    if m == "SET":
        if not round_set_lot:
            return 1.0
        return 50.0 if price >= 500.0 else 100.0
    if db_qty_step is not None and db_qty_step > 0:
        return float(db_qty_step)
    if m == "CRYPTO":
        return 0.000001
    if m == "GOLD":
        return 0.01
    return 0.0001


def floor_to_step(qty: float, step: float) -> float:
    """Floor quantity down to the nearest valid multiple of `step`."""
    if qty <= 0 or step <= 0:
        return 0.0
    units = math.floor((qty / step) + 1e-12)
    if units <= 0:
        return 0.0
    # Round to avoid floating-point artifacts like 0.30000000000000004
    return round(units * step, 8)


def compute_position_qty(
    *,
    equity: float,
    cash_balance: float,
    exec_price: float,
    stop_loss: float,
    risk_per_trade_pct: float,
    max_position_pct: float,
    stage_size_mult: Optional[float],
    commission_pct: float,
    qty_step: float,
) -> float:
    """Compute ATR-based position size capped by max_position_pct and available cash."""
    if equity <= 0 or cash_balance <= 0 or exec_price <= 0 or qty_step <= 0:
        return 0.0

    risk_per_unit = exec_price - stop_loss
    if risk_per_unit <= 0:
        return 0.0

    mult = 1.0 if stage_size_mult is None else float(stage_size_mult)
    if mult <= 0:
        return 0.0

    risk_budget = equity * (max(0.0, risk_per_trade_pct) / 100.0) * mult
    qty_by_risk = risk_budget / risk_per_unit

    max_pos_value = equity * (max(0.0, max_position_pct) / 100.0) * mult
    qty_by_cap = max_pos_value / exec_price

    fee_rate = max(0.0, commission_pct) / 100.0
    max_affordable_gross = cash_balance / (1.0 + fee_rate)
    qty_by_cash = max_affordable_gross / exec_price

    raw_qty = min(qty_by_risk, qty_by_cap, qty_by_cash)
    final_qty = floor_to_step(raw_qty, qty_step)
    return final_qty if final_qty >= qty_step else 0.0


def evaluate_exit_condition(
    *,
    raw_close: float,
    current_stop_loss: float,
    active_signal: Optional[str],
    has_exit_signal_today: bool,
    is_ex_date_today: bool,
    corp_action_guard_enabled: bool,
) -> Optional[str]:
    """Return exit reason ('EXIT_SIGNAL' or 'ATR_TRAILING_STOP') or None to hold."""
    if has_exit_signal_today or (active_signal or "").upper() == "EXIT_SIGNAL":
        return "EXIT_SIGNAL"
    if raw_close > 0 and current_stop_loss > 0 and raw_close <= current_stop_loss:
        if is_ex_date_today and corp_action_guard_enabled:
            return None
        return "ATR_TRAILING_STOP"
    return None


def ratchet_stop_loss(current_stop: float, candidate_stop: float) -> float:
    """Trailing stop can only move upward, never downward."""
    if candidate_stop <= 0:
        return current_stop
    return max(current_stop, candidate_stop)


def compute_closed_trade_metrics(
    *,
    entry_price: float,
    exit_price: float,
    qty: float,
    entry_fee: float,
    exit_fee: float,
    initial_risk_amount: float,
) -> tuple[float, float]:
    """Return (realized_pnl, r_multiple)."""
    gross_pnl = (exit_price - entry_price) * qty
    realized_pnl = round(gross_pnl - entry_fee - exit_fee, 4)
    r_multiple = (
        round(realized_pnl / initial_risk_amount, 4)
        if initial_risk_amount > 0
        else 0.0
    )
    return realized_pnl, r_multiple


def _load_settings(cur: Any) -> PaperSettings:
    cur.execute(
        """
        SELECT risk_per_trade_pct, max_position_pct, round_set_lot,
               corp_action_guard_enabled, atr_stop_multiplier, atr_caution_multiplier,
               set_commission_pct, us_commission_pct, crypto_commission_pct,
               slippage_bps_set, slippage_bps_us, slippage_bps_crypto,
               gold_commission_pct, slippage_bps_gold,
               set_gate_mode, us_gate_mode, crypto_gate_mode, gold_gate_mode
        FROM user_settings
        WHERE id = 1
        LIMIT 1
        """
    )
    row = cur.fetchone()
    if not row:
        return PaperSettings()
    return PaperSettings(
        risk_per_trade_pct=float(row[0] if row[0] is not None else 1.0),
        max_position_pct=float(row[1] if row[1] is not None else 20.0),
        round_set_lot=bool(row[2] if row[2] is not None else True),
        corp_action_guard_enabled=bool(row[3] if row[3] is not None else True),
        atr_stop_multiplier=float(row[4] if row[4] is not None else 2.0),
        atr_caution_multiplier=float(row[5] if row[5] is not None else 1.5),
        set_commission_pct=float(row[6] if row[6] is not None else 0.075),
        us_commission_pct=float(row[7] if row[7] is not None else 0.15),
        crypto_commission_pct=float(row[8] if row[8] is not None else 0.25),
        slippage_bps_set=int(row[9] if row[9] is not None else 5),
        slippage_bps_us=int(row[10] if row[10] is not None else 5),
        slippage_bps_crypto=int(row[11] if row[11] is not None else 10),
        gold_commission_pct=float(row[12] if row[12] is not None else 0.10),
        slippage_bps_gold=int(row[13] if row[13] is not None else 5),
        set_gate_mode=str(row[14] or "B").strip().upper(),
        us_gate_mode=str(row[15] or "C").strip().upper(),
        crypto_gate_mode=str(row[16] or "A").strip().upper(),
        gold_gate_mode=str(row[17] or "B").strip().upper(),
    )


def run_paper_trading_for_market(conn: Any, market: str) -> dict[str, Any]:
    """Run EOD Auto Paper-Trading cycle for a single market ('SET', 'US', or 'CRYPTO')."""
    mkt = market.strip().upper()
    if mkt not in VALID_MARKETS:
        raise ValueError(f"Unsupported paper-trading market: {market}")

    summary: dict[str, Any] = {
        "market": mkt,
        "entries": 0,
        "exits": 0,
        "stops_updated": 0,
        "snapshot_date": None,
        "skipped": False,
    }

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT account_id, currency, initial_capital, cash_balance, started_at
            FROM demo_accounts
            WHERE account_id = %s
            FOR UPDATE
            """,
            (mkt,),
        )
        acc = cur.fetchone()
        if not acc:
            summary["skipped"] = True
            return summary

        account_id: str = acc[0]
        currency: str = acc[1]
        cash_balance = float(acc[3])
        started_at: date = acc[4]

        settings = _load_settings(cur)
        comm_pct = settings.commission_pct_for(mkt)
        slip_bps = settings.slippage_bps_for(mkt)

        # Load latest indicator states for active tradable symbols in this market
        cur.execute(
            """
            SELECT w.symbol, w.qty_step,
                   s.last_trade_date, s.last_raw_close, s.atr14,
                   s.active_signal, s.bear_div_caution,
                   s.weekly_substage, s.regime_label, s.stage_size_mult_long
            FROM watchlist_symbols w
            INNER JOIN indicator_states s ON s.symbol = w.symbol
            WHERE w.market = %s
              AND w.is_active = TRUE
              AND COALESCE(w.is_tradable, TRUE) = TRUE
              AND s.last_trade_date IS NOT NULL
              AND s.last_raw_close IS NOT NULL
              AND s.last_raw_close > 0
            ORDER BY w.symbol ASC
            """,
            (mkt,),
        )
        states: dict[str, dict[str, Any]] = {}
        latest_market_date: Optional[date] = None
        for r in cur.fetchall():
            t_date: date = r[2]
            if latest_market_date is None or t_date > latest_market_date:
                latest_market_date = t_date
            states[r[0]] = {
                "symbol": r[0],
                "qty_step": float(r[1]) if r[1] is not None else None,
                "last_trade_date": t_date,
                "last_raw_close": float(r[3]),
                "atr14": float(r[4] or 0.0),
                "active_signal": r[5] or "NEUTRAL",
                "bear_div_caution": bool(r[6] or False),
                "weekly_substage": r[7],
                "regime_label": r[8],
                "stage_size_mult_long": float(r[9]) if r[9] is not None else 1.0,
            }

        if not states or latest_market_date is None:
            summary["skipped"] = True
            return summary

        # ------------------------------------------------------------------
        # STEP A: Evaluate OPEN positions for EXIT_SIGNAL or ATR Stop Loss
        # ------------------------------------------------------------------
        cur.execute(
            """
            SELECT id, symbol, entry_date, entry_price, current_stop_loss,
                   qty, initial_risk_amount, entry_fee
            FROM demo_trades
            WHERE account_id = %s AND status = 'OPEN'
            ORDER BY id ASC
            """,
            (account_id,),
        )
        open_trades = cur.fetchall()
        open_symbols: set[str] = set()

        for tr in open_trades:
            (
                trade_id,
                sym,
                entry_date,
                entry_price,
                curr_stop,
                qty,
                init_risk,
                entry_fee,
            ) = (
                int(tr[0]),
                str(tr[1]),
                tr[2],
                float(tr[3]),
                float(tr[4]),
                float(tr[5]),
                float(tr[6]),
                float(tr[7]),
            )
            open_symbols.add(sym)
            st = states.get(sym)
            if not st:
                continue

            t_date: date = st["last_trade_date"]
            if t_date < started_at or t_date <= entry_date:
                continue

            raw_close = st["last_raw_close"]
            atr14 = st["atr14"]

            # Check if EXIT_SIGNAL logged on t_date
            cur.execute(
                """
                SELECT 1 FROM signals_log
                WHERE symbol = %s AND trade_date = %s AND signal_type = 'EXIT_SIGNAL'
                LIMIT 1
                """,
                (sym, t_date),
            )
            has_exit_sig = cur.fetchone() is not None

            # Check XD corporate action on t_date (SET / US only; skip CRYPTO & GOLD)
            is_ex_today = False
            if mkt not in ("CRYPTO", "GOLD"):
                cur.execute(
                    """
                    SELECT 1 FROM corporate_actions
                    WHERE symbol = %s AND ex_date = %s
                    LIMIT 1
                    """,
                    (sym, t_date),
                )
                is_ex_today = cur.fetchone() is not None

            exit_reason = evaluate_exit_condition(
                raw_close=raw_close,
                current_stop_loss=curr_stop,
                active_signal=st["active_signal"],
                has_exit_signal_today=has_exit_sig,
                is_ex_date_today=is_ex_today,
                corp_action_guard_enabled=settings.corp_action_guard_enabled and mkt not in ("CRYPTO", "GOLD"),
            )

            if exit_reason:
                exec_price = apply_slippage(raw_close, "SELL", slip_bps)
                gross_amt = round(exec_price * qty, 4)
                exit_fee = round(gross_amt * (comm_pct / 100.0), 4)
                net_proceeds = round(gross_amt - exit_fee, 4)
                realized_pnl, r_mult = compute_closed_trade_metrics(
                    entry_price=entry_price,
                    exit_price=exec_price,
                    qty=qty,
                    entry_fee=entry_fee,
                    exit_fee=exit_fee,
                    initial_risk_amount=init_risk,
                )

                cash_balance = round(cash_balance + net_proceeds, 4)
                cur.execute(
                    """
                    UPDATE demo_trades
                    SET status = 'CLOSED',
                        exit_date = %s,
                        exit_price = %s,
                        exit_reason = %s,
                        exit_fee = %s,
                        realized_pnl = %s,
                        r_multiple = %s,
                        updated_at = NOW()
                    WHERE id = %s
                    """,
                    (t_date, exec_price, exit_reason, exit_fee, realized_pnl, r_mult, trade_id),
                )
                cur.execute(
                    """
                    INSERT INTO demo_transactions (
                      account_id, trade_id, symbol, tx_date, side, qty,
                      raw_price, exec_price, slippage_bps, fee,
                      gross_amount, net_amount, signal_type, notes
                    ) VALUES (%s, %s, %s, %s, 'SELL', %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        account_id,
                        trade_id,
                        sym,
                        t_date,
                        qty,
                        raw_close,
                        exec_price,
                        slip_bps,
                        exit_fee,
                        gross_amt,
                        net_proceeds,
                        exit_reason,
                        f"Auto exit ({exit_reason}) PnL={realized_pnl:.2f} R={r_mult:.2f}",
                    ),
                )
                open_symbols.discard(sym)
                summary["exits"] += 1
            else:
                # Ratchet ATR trailing stop upward
                mult = (
                    settings.atr_caution_multiplier
                    if st["bear_div_caution"]
                    else settings.atr_stop_multiplier
                )
                candidate_stop = max(0.0, raw_close - atr14 * mult)
                new_stop = ratchet_stop_loss(curr_stop, candidate_stop)
                if new_stop > curr_stop + 1e-8:
                    cur.execute(
                        """
                        UPDATE demo_trades
                        SET current_stop_loss = %s, updated_at = NOW()
                        WHERE id = %s
                        """,
                        (new_stop, trade_id),
                    )
                    summary["stops_updated"] += 1

        # ------------------------------------------------------------------
        # STEP B: Evaluate NEW ENTRIES from executable LONG signals
        # ------------------------------------------------------------------
        # Compute current equity for sizing
        cur.execute(
            """
            SELECT symbol, qty FROM demo_trades
            WHERE account_id = %s AND status = 'OPEN'
            """,
            (account_id,),
        )
        open_mv = sum(
            float(r[1]) * states[r[0]]["last_raw_close"]
            for r in cur.fetchall()
            if r[0] in states
        )
        current_equity = cash_balance + open_mv

        for sym, st in states.items():
            if sym in open_symbols:
                continue

            t_date = st["last_trade_date"]
            if t_date < started_at:
                continue

            # Idempotency: skip if any transaction already occurred for this symbol on t_date
            cur.execute(
                """
                SELECT 1 FROM demo_transactions
                WHERE account_id = %s AND symbol = %s AND tx_date = %s
                LIMIT 1
                """,
                (account_id, sym, t_date),
            )
            if cur.fetchone() is not None:
                continue

            # Check executable LONG signal on t_date
            cur.execute(
                """
                SELECT signal_type, suggested_stop_loss, stage_size_mult,
                       weekly_substage, regime_label
                FROM signals_log
                WHERE symbol = %s
                  AND trade_date = %s
                  AND is_executable = TRUE
                  AND signal_type = ANY(%s)
                ORDER BY id DESC
                LIMIT 1
                """,
                (sym, t_date, list(LONG_ENTRY_SIGNALS)),
            )
            sig = cur.fetchone()
            if not sig:
                continue

            signal_tag = str(sig[0])
            raw_close = st["last_raw_close"]
            exec_price = apply_slippage(raw_close, "BUY", slip_bps)

            if sig[1] is not None and float(sig[1]) > 0:
                stop_loss = float(sig[1])
            else:
                stop_loss = max(0.0, raw_close - st["atr14"] * settings.atr_stop_multiplier)

            if settings.uses_stage_sizing(mkt):
                stage_mult = (
                    float(sig[2])
                    if sig[2] is not None
                    else st["stage_size_mult_long"]
                )
            else:
                # Modes A and C disable Weekly Stage veto/sizing -> fixed 1.0x sizing
                stage_mult = 1.0
            weekly_substage = sig[3] or st["weekly_substage"]
            regime_label = sig[4] or st["regime_label"]

            qty_step = get_qty_step(
                exec_price,
                mkt,
                round_set_lot=settings.round_set_lot,
                db_qty_step=st["qty_step"],
            )
            qty = compute_position_qty(
                equity=current_equity,
                cash_balance=cash_balance,
                exec_price=exec_price,
                stop_loss=stop_loss,
                risk_per_trade_pct=settings.risk_per_trade_pct,
                max_position_pct=settings.max_position_pct,
                stage_size_mult=stage_mult,
                commission_pct=comm_pct,
                qty_step=qty_step,
            )
            if qty <= 0:
                continue

            gross_amt = round(exec_price * qty, 4)
            entry_fee = round(gross_amt * (comm_pct / 100.0), 4)
            net_cost = round(gross_amt + entry_fee, 4)
            if net_cost > cash_balance + 1e-6:
                continue

            initial_risk = round(max(0.0, (exec_price - stop_loss) * qty), 4)
            cash_balance = round(cash_balance - net_cost, 4)

            cur.execute(
                """
                INSERT INTO demo_trades (
                  account_id, symbol, market, currency, status, signal_tag,
                  entry_date, entry_price, initial_stop_loss, current_stop_loss,
                  qty, initial_risk_amount, entry_fee,
                  stage_size_mult, weekly_substage, regime_label
                ) VALUES (
                  %s, %s, %s, %s, 'OPEN', %s,
                  %s, %s, %s, %s,
                  %s, %s, %s,
                  %s, %s, %s
                )
                RETURNING id
                """,
                (
                    account_id,
                    sym,
                    mkt,
                    currency,
                    signal_tag,
                    t_date,
                    exec_price,
                    stop_loss,
                    stop_loss,
                    qty,
                    initial_risk,
                    entry_fee,
                    stage_mult,
                    weekly_substage,
                    regime_label,
                ),
            )
            new_trade_id = int(cur.fetchone()[0])

            cur.execute(
                """
                INSERT INTO demo_transactions (
                  account_id, trade_id, symbol, tx_date, side, qty,
                  raw_price, exec_price, slippage_bps, fee,
                  gross_amount, net_amount, signal_type, notes
                ) VALUES (%s, %s, %s, %s, 'BUY', %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    account_id,
                    new_trade_id,
                    sym,
                    t_date,
                    qty,
                    raw_close,
                    exec_price,
                    slip_bps,
                    entry_fee,
                    gross_amt,
                    net_cost,
                    signal_tag,
                    f"Auto entry ({signal_tag}) mult={stage_mult:.2f} stop={stop_loss:.4f}",
                ),
            )
            open_symbols.add(sym)
            summary["entries"] += 1

        # ------------------------------------------------------------------
        # STEP C: Update account cash & upsert daily equity snapshot
        # ------------------------------------------------------------------
        cur.execute(
            """
            UPDATE demo_accounts
            SET cash_balance = %s, updated_at = NOW()
            WHERE account_id = %s
            """,
            (cash_balance, account_id),
        )

        cur.execute(
            """
            SELECT symbol, qty, entry_price, entry_fee
            FROM demo_trades
            WHERE account_id = %s AND status = 'OPEN'
            """,
            (account_id,),
        )
        open_rows = cur.fetchall()
        market_value = 0.0
        unrealized_pnl = 0.0
        for r in open_rows:
            sym, q, ep, ef = str(r[0]), float(r[1]), float(r[2]), float(r[3])
            px = states[sym]["last_raw_close"] if sym in states else ep
            market_value += px * q
            unrealized_pnl += (px - ep) * q - ef

        cur.execute(
            """
            SELECT COALESCE(SUM(realized_pnl), 0)
            FROM demo_trades
            WHERE account_id = %s AND status = 'CLOSED'
            """,
            (account_id,),
        )
        realized_pnl_cum = float(cur.fetchone()[0] or 0.0)
        total_equity = round(cash_balance + market_value, 4)

        snapshot_date = max(latest_market_date, started_at)
        cur.execute(
            """
            INSERT INTO demo_equity_snapshots (
              account_id, snapshot_date, cash_balance, market_value,
              total_equity, realized_pnl_cum, unrealized_pnl, open_positions, updated_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW())
            ON CONFLICT (account_id, snapshot_date) DO UPDATE SET
              cash_balance = EXCLUDED.cash_balance,
              market_value = EXCLUDED.market_value,
              total_equity = EXCLUDED.total_equity,
              realized_pnl_cum = EXCLUDED.realized_pnl_cum,
              unrealized_pnl = EXCLUDED.unrealized_pnl,
              open_positions = EXCLUDED.open_positions,
              updated_at = NOW()
            """,
            (
                account_id,
                snapshot_date,
                round(cash_balance, 4),
                round(market_value, 4),
                total_equity,
                round(realized_pnl_cum, 4),
                round(unrealized_pnl, 4),
                len(open_rows),
            ),
        )
        summary["snapshot_date"] = snapshot_date.isoformat()

    conn.commit()
    return summary


def _open_conn() -> Any:
    try:
        import psycopg2 as pg_driver  # type: ignore
    except ImportError:
        import psycopg as pg_driver  # type: ignore

    url = os.environ.get("DATABASE_URL")
    if not url:
        # Try loading .env.local or .env if present
        for env_file in (".env.local", ".env"):
            if os.path.exists(env_file):
                with open(env_file, encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if line.startswith("DATABASE_URL="):
                            url = line.split("=", 1)[1].strip().strip('"').strip("'")
                            break
            if url:
                break
    if not url:
        raise RuntimeError("DATABASE_URL environment variable is not set")
    return pg_driver.connect(url)


def main(argv: list[str]) -> int:
    arg = (argv[1] if len(argv) > 1 else "ALL").strip().upper()
    markets = list(VALID_MARKETS) if arg == "ALL" else [arg]
    with _open_conn() as conn:
        for m in markets:
            res = run_paper_trading_for_market(conn, m)
            print(
                f"  [PAPER] {res['market']}: entries={res['entries']}, "
                f"exits={res['exits']}, stops_updated={res['stops_updated']}, "
                f"snapshot={res['snapshot_date']}"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))