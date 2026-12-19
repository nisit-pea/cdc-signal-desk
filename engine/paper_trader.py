"""Auto Paper-Trading Engine (Phase 5.2 Parity Upgrade) for CDC Signal Desk.

Executes paper trades automatically for SET (THB), US (USD), CRYPTO (USD), and GOLD (USD)
with full Phase 5.2 execution parity to `engine/backtest_phase1.py`:
- T+1 Open fills (`daily_ohlcv.raw_open`) for prior-day executable signals (`signals_log`)
- Intraday ATR Stop Loss checks (`daily_ohlcv.raw_low <= current_stop_loss`) with
  conservative gap-down fill (`min(raw_open, current_stop_loss)`) & Corporate Action (XD) Guard
- Portfolio-level Open Heat cap (`max_portfolio_risk_pct`, default 6.0%):
  scales down new trade size to fit Remaining Heat; trades whose trailing stop
  has ratcheted above entry contribute 0 open heat
- Single-sided commission + slippage, market Board Lot / Qty Step flooring

Idempotent: safe to run multiple times on the same trading date.
Forward-only: only processes signals generated on or after `demo_accounts.started_at`.
"""

from __future__ import annotations

import math
import os
import sys
from dataclasses import dataclass
from datetime import date
from typing import Any, Optional, Sequence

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
    max_portfolio_risk_pct: float = 6.0
    set_risk_per_trade_pct: float = 1.0
    us_risk_per_trade_pct: float = 1.0
    crypto_risk_per_trade_pct: float = 0.5
    gold_risk_per_trade_pct: float = 1.0
    set_atr_stop_multiplier: float = 2.5
    us_atr_stop_multiplier: float = 2.5
    crypto_atr_stop_multiplier: float = 2.0
    gold_atr_stop_multiplier: float = 2.0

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

    def risk_per_trade_pct_for(self, market: str) -> float:
        m = market.upper()
        if m == "SET":
            return self.set_risk_per_trade_pct
        if m == "CRYPTO":
            return self.crypto_risk_per_trade_pct
        if m == "GOLD":
            return self.gold_risk_per_trade_pct
        return self.us_risk_per_trade_pct

    def atr_stop_multiplier_for(self, market: str) -> float:
        m = market.upper()
        if m == "SET":
            return self.set_atr_stop_multiplier
        if m == "CRYPTO":
            return self.crypto_atr_stop_multiplier
        if m == "GOLD":
            return self.gold_atr_stop_multiplier
        return self.us_atr_stop_multiplier

    def atr_caution_multiplier_for(self, market: str) -> float:
        stop_mult = max(0.5, float(self.atr_stop_multiplier_for(market)))
        caution_mult = max(0.5, float(self.atr_caution_multiplier))
        if caution_mult >= stop_mult:
            return max(0.5, round(stop_mult * 0.65, 2))
        return caution_mult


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
    """Resolve minimum quantity increment (board lot for SET, fractional step for US/CRYPTO/GOLD)."""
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


def compute_open_portfolio_heat(
    open_positions: Sequence[tuple[float, float, float]],
) -> float:
    """Compute total open dollar/baht risk across open positions: (entry_price, current_stop, qty).

    Positions whose trailing stop has ratcheted at or above entry_price contribute 0 heat.
    """
    total = 0.0
    for entry_price, current_stop, qty in open_positions:
        if qty <= 0 or not math.isfinite(qty):
            continue
        if not (math.isfinite(entry_price) and math.isfinite(current_stop)):
            continue
        open_risk = max(0.0, (entry_price - current_stop) * qty)
        total += open_risk
    return round(total, 6)


def compute_remaining_portfolio_heat(
    equity: float,
    max_portfolio_risk_pct: float,
    open_heat: float,
) -> float:
    """Return remaining open risk budget in account currency (clamped >= 0)."""
    if equity <= 0 or max_portfolio_risk_pct <= 0:
        return 0.0
    max_heat = equity * (max_portfolio_risk_pct / 100.0)
    return max(0.0, max_heat - max(0.0, open_heat))


def compute_position_qty_with_heat(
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
    remaining_heat: Optional[float] = None,
) -> tuple[float, bool]:
    """Compute ATR position size capped by Remaining Portfolio Heat, max_position_pct, and cash.

    Returns `(qty, scaled_by_heat)` where `scaled_by_heat` is True when the position was
    trimmed to fit inside `remaining_heat`.
    """
    if equity <= 0 or cash_balance <= 0 or exec_price <= 0 or qty_step <= 0:
        return 0.0, False

    risk_per_unit = exec_price - stop_loss
    if risk_per_unit <= 0:
        return 0.0, False

    mult = 1.0 if stage_size_mult is None else float(stage_size_mult)
    if mult <= 0:
        return 0.0, False

    base_risk_budget = equity * (max(0.0, risk_per_trade_pct) / 100.0) * mult
    eff_risk_budget = base_risk_budget
    scaled_by_heat = False

    if remaining_heat is not None:
        if remaining_heat <= 0.0:
            return 0.0, True
        if remaining_heat < base_risk_budget - 1e-9:
            eff_risk_budget = remaining_heat
            scaled_by_heat = True

    qty_by_risk = eff_risk_budget / risk_per_unit
    max_pos_value = equity * (max(0.0, max_position_pct) / 100.0) * mult
    qty_by_cap = max_pos_value / exec_price

    fee_rate = max(0.0, commission_pct) / 100.0
    max_affordable_gross = cash_balance / (1.0 + fee_rate)
    qty_by_cash = max_affordable_gross / exec_price

    raw_qty = min(qty_by_risk, qty_by_cap, qty_by_cash)
    final_qty = floor_to_step(raw_qty, qty_step)
    if final_qty < qty_step:
        return 0.0, scaled_by_heat

    # Only flag scaled_by_heat if heat actually reduced final_qty relative to un-heated sizing
    if scaled_by_heat:
        unheated_raw = min(base_risk_budget / risk_per_unit, qty_by_cap, qty_by_cash)
        unheated_qty = floor_to_step(unheated_raw, qty_step)
        scaled_by_heat = final_qty < unheated_qty - 1e-12

    return final_qty, scaled_by_heat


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
    remaining_heat: Optional[float] = None,
) -> float:
    """Compute ATR-based position size capped by Remaining Heat, max_position_pct, and cash."""
    qty, _ = compute_position_qty_with_heat(
        equity=equity,
        cash_balance=cash_balance,
        exec_price=exec_price,
        stop_loss=stop_loss,
        risk_per_trade_pct=risk_per_trade_pct,
        max_position_pct=max_position_pct,
        stage_size_mult=stage_size_mult,
        commission_pct=commission_pct,
        qty_step=qty_step,
        remaining_heat=remaining_heat,
    )
    return qty


def evaluate_exit_condition(
    *,
    raw_close: float,
    current_stop_loss: float,
    active_signal: Optional[str],
    has_exit_signal_today: bool,
    is_ex_date_today: bool,
    corp_action_guard_enabled: bool,
    raw_low: Optional[float] = None,
) -> Optional[str]:
    """Return exit reason ('EXIT_SIGNAL' or 'ATR_TRAILING_STOP') or None to hold.

    When `raw_low` is provided (Phase 5.2 intraday stop parity), stop breaches are checked
    against `raw_low <= current_stop_loss`; otherwise falls back to `raw_close`.
    """
    if has_exit_signal_today or (active_signal or "").upper() == "EXIT_SIGNAL":
        return "EXIT_SIGNAL"
    stop_probe = raw_low if (raw_low is not None and raw_low > 0) else raw_close
    if stop_probe > 0 and current_stop_loss > 0 and stop_probe <= current_stop_loss:
        if is_ex_date_today and corp_action_guard_enabled:
            return None
        return "ATR_TRAILING_STOP"
    return None


def compute_stop_exit_raw_price(
    *,
    raw_open: float,
    raw_close: float,
    current_stop_loss: float,
    intraday: bool = True,
) -> float:
    """Compute conservative stop exit price (handles gap-down via `min(raw_open, stop)`)."""
    if intraday and raw_open > 0 and current_stop_loss > 0:
        return min(raw_open, current_stop_loss)
    return raw_close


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
               set_gate_mode, us_gate_mode, crypto_gate_mode, gold_gate_mode,
               max_portfolio_risk_pct,
               set_risk_per_trade_pct, us_risk_per_trade_pct,
               crypto_risk_per_trade_pct, gold_risk_per_trade_pct,
               set_atr_stop_multiplier, us_atr_stop_multiplier,
               crypto_atr_stop_multiplier, gold_atr_stop_multiplier
        FROM user_settings
        WHERE id = 1
        LIMIT 1
        """
    )
    row = cur.fetchone()
    if not row:
        return PaperSettings()
    base_risk = float(row[0] if row[0] is not None else 1.0)
    base_atr = float(row[4] if row[4] is not None else 2.0)
    return PaperSettings(
        risk_per_trade_pct=base_risk,
        max_position_pct=float(row[1] if row[1] is not None else 20.0),
        round_set_lot=bool(row[2] if row[2] is not None else True),
        corp_action_guard_enabled=bool(row[3] if row[3] is not None else True),
        atr_stop_multiplier=base_atr,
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
        max_portfolio_risk_pct=float(row[18] if len(row) > 18 and row[18] is not None else 6.0),
        set_risk_per_trade_pct=float(row[19] if len(row) > 19 and row[19] is not None else base_risk),
        us_risk_per_trade_pct=float(row[20] if len(row) > 20 and row[20] is not None else base_risk),
        crypto_risk_per_trade_pct=float(row[21] if len(row) > 21 and row[21] is not None else base_risk),
        gold_risk_per_trade_pct=float(row[22] if len(row) > 22 and row[22] is not None else base_risk),
        set_atr_stop_multiplier=float(row[23] if len(row) > 23 and row[23] is not None else base_atr),
        us_atr_stop_multiplier=float(row[24] if len(row) > 24 and row[24] is not None else base_atr),
        crypto_atr_stop_multiplier=float(row[25] if len(row) > 25 and row[25] is not None else base_atr),
        gold_atr_stop_multiplier=float(row[26] if len(row) > 26 and row[26] is not None else base_atr),
    )


def run_paper_trading_for_market(conn: Any, market: str) -> dict[str, Any]:
    """Run T+1 Open + Intraday Stop + Portfolio Heat paper-trading cycle for one market."""
    mkt = market.strip().upper()
    if mkt not in VALID_MARKETS:
        raise ValueError(f"Unsupported paper-trading market: {market}")

    min_floor = 1e-8 if mkt == "CRYPTO" else 0.01
    summary: dict[str, Any] = {
        "market": mkt,
        "entries": 0,
        "exits": 0,
        "stops_updated": 0,
        "blocked_heat": 0,
        "scaled_by_heat": 0,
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
        mkt_risk_pct = settings.risk_per_trade_pct_for(mkt)
        mkt_atr_stop = settings.atr_stop_multiplier_for(mkt)
        mkt_atr_caution = settings.atr_caution_multiplier_for(mkt)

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
            last_close = float(r[3])
            states[r[0]] = {
                "symbol": r[0],
                "qty_step": float(r[1]) if r[1] is not None else None,
                "last_trade_date": t_date,
                "last_raw_close": last_close,
                "raw_open": last_close,
                "raw_low": last_close,
                "prev_trade_date": None,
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

        # Enrich each symbol with today's (raw_open, raw_low) and previous trading date (T)
        # from finalized `daily_ohlcv` rows for T+1 Open & intraday stop parity
        for sym, st in states.items():
            cur.execute(
                """
                SELECT trade_date, raw_open, raw_low, raw_close
                FROM daily_ohlcv
                WHERE symbol = %s
                  AND is_finalized = TRUE
                  AND trade_date <= %s
                ORDER BY trade_date DESC
                LIMIT 2
                """,
                (sym, st["last_trade_date"]),
            )
            ohlcv_rows = cur.fetchall()
            if ohlcv_rows:
                bar_today = ohlcv_rows[0]
                if bar_today[0] == st["last_trade_date"]:
                    if bar_today[1] is not None and float(bar_today[1]) > 0:
                        st["raw_open"] = float(bar_today[1])
                    if bar_today[2] is not None and float(bar_today[2]) > 0:
                        st["raw_low"] = float(bar_today[2])
                    if len(ohlcv_rows) >= 2:
                        st["prev_trade_date"] = ohlcv_rows[1][0]
                else:
                    # Latest bar in daily_ohlcv predates indicator_states
                    st["prev_trade_date"] = bar_today[0]

        def _execute_exit(
            *,
            trade_id: int,
            sym: str,
            t_date: date,
            entry_price: float,
            qty: float,
            init_risk: float,
            entry_fee: float,
            raw_exit_price: float,
            exit_reason: str,
            note_prefix: str,
        ) -> None:
            nonlocal cash_balance
            exec_price = max(min_floor, apply_slippage(raw_exit_price, "SELL", slip_bps))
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
                    raw_exit_price,
                    exec_price,
                    slip_bps,
                    exit_fee,
                    gross_amt,
                    net_proceeds,
                    exit_reason,
                    f"{note_prefix} ({exit_reason}) PnL={realized_pnl:.2f} R={r_mult:.2f}",
                ),
            )

        # ------------------------------------------------------------------
        # STEP 1 (Parity Step 1): Execute queued EXIT_SIGNAL from prev_date at T+1 Open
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
        initial_open_trades = cur.fetchall()
        open_symbols: set[str] = set()
        exited_today: set[str] = set()

        for tr in initial_open_trades:
            trade_id = int(tr[0])
            sym = str(tr[1])
            entry_date: date = tr[2]
            entry_price = float(tr[3])
            qty = float(tr[5])
            init_risk = float(tr[6])
            entry_fee = float(tr[7])
            open_symbols.add(sym)

            st = states.get(sym)
            if not st:
                continue
            t_date: date = st["last_trade_date"]
            prev_date: Optional[date] = st["prev_trade_date"]
            if t_date < started_at or t_date <= entry_date or prev_date is None:
                continue

            cur.execute(
                """
                SELECT 1 FROM signals_log
                WHERE symbol = %s AND trade_date = %s AND signal_type = 'EXIT_SIGNAL'
                LIMIT 1
                """,
                (sym, prev_date),
            )
            if cur.fetchone() is not None:
                _execute_exit(
                    trade_id=trade_id,
                    sym=sym,
                    t_date=t_date,
                    entry_price=entry_price,
                    qty=qty,
                    init_risk=init_risk,
                    entry_fee=entry_fee,
                    raw_exit_price=st["raw_open"],
                    exit_reason="EXIT_SIGNAL",
                    note_prefix="Auto exit T+1 Open",
                )
                open_symbols.discard(sym)
                exited_today.add(sym)
                summary["exits"] += 1

        # ------------------------------------------------------------------
        # STEP 2 (Parity Step 2): Execute queued LONG entries from prev_date at T+1 Open
        # with Portfolio Heat Cap (max_portfolio_risk_pct, scale down to Remaining Heat)
        # ------------------------------------------------------------------
        cur.execute(
            """
            SELECT symbol, entry_price, current_stop_loss, qty
            FROM demo_trades
            WHERE account_id = %s AND status = 'OPEN'
            """,
            (account_id,),
        )
        live_open_rows = cur.fetchall()
        open_mv = sum(
            float(r[3]) * states[r[0]]["last_raw_close"]
            for r in live_open_rows
            if r[0] in states
        )
        current_equity = cash_balance + open_mv
        open_heat = compute_open_portfolio_heat(
            [(float(r[1]), float(r[2]), float(r[3])) for r in live_open_rows]
        )
        entered_today_ids: set[int] = set()

        for sym, st in states.items():
            if sym in open_symbols or sym in exited_today:
                continue

            t_date = st["last_trade_date"]
            prev_date = st["prev_trade_date"]
            if prev_date is None or t_date < started_at or prev_date < started_at:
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

            # Check executable LONG signal logged on prior trading day (prev_date) -> T+1 Open fill
            cur.execute(
                """
                SELECT signal_type, trigger_price, suggested_stop_loss, atr14,
                       stage_size_mult, weekly_substage, regime_label
                FROM signals_log
                WHERE symbol = %s
                  AND trade_date = %s
                  AND is_executable = TRUE
                  AND signal_type = ANY(%s)
                ORDER BY id DESC
                LIMIT 1
                """,
                (sym, prev_date, list(LONG_ENTRY_SIGNALS)),
            )
            sig = cur.fetchone()
            if not sig:
                continue

            signal_tag = str(sig[0])
            sig_trigger_px = float(sig[1]) if sig[1] is not None else 0.0
            sig_stop_px = float(sig[2]) if sig[2] is not None else 0.0
            sig_atr = float(sig[3]) if sig[3] is not None else st["atr14"]

            raw_open = st["raw_open"]
            exec_price = max(min_floor, apply_slippage(raw_open, "BUY", slip_bps))

            if sig_trigger_px > 0 and sig_stop_px > 0 and sig_trigger_px > sig_stop_px:
                r_dist = sig_trigger_px - sig_stop_px
            else:
                r_dist = max(0.0, sig_atr * mkt_atr_stop)
            stop_loss = max(min_floor, round(exec_price - r_dist, 8))
            if exec_price <= stop_loss:
                continue

            if settings.uses_stage_sizing(mkt):
                stage_mult = (
                    float(sig[4])
                    if sig[4] is not None
                    else st["stage_size_mult_long"]
                )
            else:
                # Modes A and C disable Weekly Stage veto/sizing -> fixed 1.0x sizing
                stage_mult = 1.0
            weekly_substage = sig[5] or st["weekly_substage"]
            regime_label = sig[6] or st["regime_label"]

            remaining_heat = compute_remaining_portfolio_heat(
                current_equity, settings.max_portfolio_risk_pct, open_heat
            )
            if remaining_heat <= 0.0:
                summary["blocked_heat"] += 1
                continue

            qty_step = get_qty_step(
                raw_open,
                mkt,
                round_set_lot=settings.round_set_lot,
                db_qty_step=st["qty_step"],
            )
            qty, scaled_by_heat = compute_position_qty_with_heat(
                equity=current_equity,
                cash_balance=cash_balance,
                exec_price=exec_price,
                stop_loss=stop_loss,
                risk_per_trade_pct=mkt_risk_pct,
                max_position_pct=settings.max_position_pct,
                stage_size_mult=stage_mult,
                commission_pct=comm_pct,
                qty_step=qty_step,
                remaining_heat=remaining_heat,
            )
            if qty <= 0:
                if scaled_by_heat:
                    summary["blocked_heat"] += 1
                continue

            gross_amt = round(exec_price * qty, 4)
            entry_fee = round(gross_amt * (comm_pct / 100.0), 4)
            net_cost = round(gross_amt + entry_fee, 4)
            if net_cost > cash_balance + 1e-6:
                continue

            initial_risk = round(max(0.0, (exec_price - stop_loss) * qty), 4)
            cash_balance = round(cash_balance - net_cost, 4)
            open_heat = round(open_heat + initial_risk, 6)
            if scaled_by_heat:
                summary["scaled_by_heat"] += 1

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
            entered_today_ids.add(new_trade_id)

            heat_tag = " [heat-scaled]" if scaled_by_heat else ""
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
                    raw_open,
                    exec_price,
                    slip_bps,
                    entry_fee,
                    gross_amt,
                    net_cost,
                    signal_tag,
                    f"Auto entry T+1 Open ({signal_tag}) mult={stage_mult:.2f} stop={stop_loss:.4f}{heat_tag}",
                ),
            )
            open_symbols.add(sym)
            summary["entries"] += 1

        # ------------------------------------------------------------------
        # STEP 3 (Parity Step 3 & 4): Intraday Stop-Loss check (`raw_low <= stop`)
        # with XD Guard & gap-down fill (`min(raw_open, stop)`), then EOD ratchet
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
        for tr in cur.fetchall():
            trade_id = int(tr[0])
            sym = str(tr[1])
            entry_date = tr[2]
            entry_price = float(tr[3])
            curr_stop = float(tr[4])
            qty = float(tr[5])
            init_risk = float(tr[6])
            entry_fee = float(tr[7])

            st = states.get(sym)
            if not st:
                continue
            t_date = st["last_trade_date"]
            if t_date < started_at:
                continue
            # Protect pre-existing same-day EOD trades from being re-evaluated before next bar
            if t_date <= entry_date and trade_id not in entered_today_ids:
                continue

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

            stop_exit = evaluate_exit_condition(
                raw_close=st["last_raw_close"],
                raw_low=st["raw_low"],
                current_stop_loss=curr_stop,
                active_signal=None,
                has_exit_signal_today=False,
                is_ex_date_today=is_ex_today,
                corp_action_guard_enabled=settings.corp_action_guard_enabled and mkt not in ("CRYPTO", "GOLD"),
            )

            if stop_exit == "ATR_TRAILING_STOP":
                raw_exit = compute_stop_exit_raw_price(
                    raw_open=st["raw_open"],
                    raw_close=st["last_raw_close"],
                    current_stop_loss=curr_stop,
                    intraday=True,
                )
                _execute_exit(
                    trade_id=trade_id,
                    sym=sym,
                    t_date=t_date,
                    entry_price=entry_price,
                    qty=qty,
                    init_risk=init_risk,
                    entry_fee=entry_fee,
                    raw_exit_price=raw_exit,
                    exit_reason="ATR_TRAILING_STOP",
                    note_prefix="Auto intraday stop",
                )
                open_symbols.discard(sym)
                summary["exits"] += 1
            else:
                # EOD trailing stop ratchet upward (matches backtest_phase1 Step 4)
                mult = mkt_atr_caution if st["bear_div_caution"] else mkt_atr_stop
                candidate_stop = max(0.0, st["last_raw_close"] - st["atr14"] * mult)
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
        # STEP 4: Update account cash & upsert daily equity snapshot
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
                f"heat_scaled={res['scaled_by_heat']}, heat_blocked={res['blocked_heat']}, "
                f"snapshot={res['snapshot_date']}"
            )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))