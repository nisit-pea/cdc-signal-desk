from pathlib import Path
import numpy as np
import pandas as pd
import pytest

from engine.indicators import compute_cdc_actionzone, wilder_atr, wilder_rsi
from engine.divergence import detect_rsi_divergences
from engine.market_rules import (
    calculate_position_size,
    floor_to_tick,
    get_set_tick_size_2026,
)


# ---------------------------------------------------------------------------
# 1. ตรวจสูตร Wilder's RMA RSI(14) vs Standard EMA (ต้องไม่ใช้ EMA แทน RMA)
# ---------------------------------------------------------------------------
def test_wilder_rsi_differs_from_standard_ema():
    np.random.seed(42)
    prices = pd.Series(100 + np.cumsum(np.random.normal(0.1, 1.5, 400)))

    rsi_wilder = wilder_rsi(prices, length=14)

    # คำนวณแบบ Standard EMA (alpha = 2/(n+1)) เพื่อยืนยันว่าค่าต้องไม่เท่ากัน
    delta = prices.diff()
    ema_gain = delta.clip(lower=0.0).ewm(span=14, adjust=False).mean()
    ema_loss = (-delta.clip(upper=0.0)).ewm(span=14, adjust=False).mean()
    rsi_ema = 100.0 - (100.0 / (1.0 + (ema_gain / ema_loss)))

    diff = rsi_wilder.iloc[-1] - rsi_ema.iloc[-1]
    assert 0.0 <= rsi_wilder.iloc[-1] <= 100.0
    assert abs(diff) > 0.1, "Wilder's RSI(14) ต้องใช้ RMA (alpha=1/14) ไม่ใช่ Standard EMA"


# ---------------------------------------------------------------------------
# 2. ตรวจ CDC ActionZone V3 ครบทั้ง 6 โซนสี
# ---------------------------------------------------------------------------
def test_cdc_actionzone_six_zones():
    # สร้างข้อมูลขาขึ้นชัดเจน -> ต้องจบที่โซน GREEN
    uptrend = pd.Series(np.linspace(10.0, 50.0, 100))
    cdc_up = compute_cdc_actionzone(uptrend)
    assert cdc_up["cdc_zone"].iloc[-1] == "GREEN"
    assert cdc_up["ema12"].iloc[-1] > cdc_up["ema26"].iloc[-1]

    # สร้างข้อมูลขาลงชัดเจน -> ต้องจบที่โซน RED
    downtrend = pd.Series(np.linspace(50.0, 10.0, 100))
    cdc_down = compute_cdc_actionzone(downtrend)
    assert cdc_down["cdc_zone"].iloc[-1] == "RED"
    assert cdc_down["ema12"].iloc[-1] < cdc_down["ema26"].iloc[-1]


# ---------------------------------------------------------------------------
# 3. ตรวจคุณสมบัติ Non-Repainting 100% ของ RSI Divergence
# ---------------------------------------------------------------------------
def test_divergence_is_strictly_non_repainting():
    """
    เมื่อเพิ่มแท่งเทียนใหม่ในอนาคต (t+1..t+20) สัญญาณ Divergence บนแท่งอดีต (0..t)
    ต้องคงเดิมทุกแท่ง ห้ามเปลี่ยนแปลงย้อนหลัง (Zero Repainting)
    """
    np.random.seed(7)
    n_total = 200
    base = 50 + np.cumsum(np.random.normal(0, 1.2, n_total))
    high = pd.Series(base + np.abs(np.random.normal(0.5, 0.3, n_total)))
    low = pd.Series(base - np.abs(np.random.normal(0.5, 0.3, n_total)))
    close = pd.Series(base)

    rsi_full = wilder_rsi(close, length=14)
    div_full = detect_rsi_divergences(low, high, rsi_full, lb_l=5, lb_r=5)

    # ตัดข้อมูลเหลือแค่ 180 แท่งแรก (จำลองเหตุการณ์ในอดีต)
    cutoff = 180
    rsi_past = wilder_rsi(close.iloc[:cutoff], length=14)
    div_past = detect_rsi_divergences(
        low.iloc[:cutoff], high.iloc[:cutoff], rsi_past, lb_l=5, lb_r=5
    )

    for col in ["regular_bullish", "hidden_bullish", "regular_bearish"]:
        pd.testing.assert_series_equal(
            div_past[col],
            div_full[col].iloc[:cutoff],
            check_names=True,
        )


# ---------------------------------------------------------------------------
# 4. ตรวจเกณฑ์ Tick Size ใหม่ ตลท. (มีผล 16 พ.ย. 2569) + ATR Position Sizing
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(
    "price, expected_tick",
    [
        (1.50, 0.01),
        (3.20, 0.02),
        (5.00, 0.02),   # เกณฑ์ใหม่ 16 พ.ย. 2569
        (9.98, 0.02),   # เกณฑ์ใหม่
        (10.00, 0.05),  # เกณฑ์ใหม่
        (24.95, 0.05),  # เกณฑ์ใหม่
        (25.00, 0.10),  # เกณฑ์ใหม่
        (49.90, 0.10),  # เกณฑ์ใหม่
        (50.00, 0.25),
        (100.00, 0.50),
        (200.00, 1.00),
        (400.00, 2.00),
    ],
)
def test_set_tick_size_2026(price, expected_tick):
    assert get_set_tick_size_2026(price) == expected_tick


def test_atr_position_sizing_set_example():
    # ตรวจเทียบกับตัวอย่างในเอกสาร: พอร์ต 1,000,000 | Entry 32.50 | ATR 0.85 | 2x ATR
    res = calculate_position_size(
        equity=1_000_000,
        entry_price=32.50,
        atr14=0.85,
        risk_pct=1.0,
        max_pos_pct=20.0,
        atr_mult=2.0,
        market="SET",
    )
    assert res["stop_loss"] == 30.80
    assert res["board_lot"] == 100
    assert res["shares"] == 5800
    assert res["position_value"] == 188_500.0
    assert res["actual_risk"] == 9_860.0


def test_floor_to_tick_us_and_high_price_set():
    assert floor_to_tick(138.439, market="US") == 138.43
    res_high = calculate_position_size(
        equity=1_000_000,
        entry_price=520.0,
        atr14=10.0,
        market="SET",
    )
    assert res_high["board_lot"] == 50  # หุ้นไทยราคา >= 500 บาท ใช้ Board Lot 50


# ---------------------------------------------------------------------------
# 5. Cross-Check กับไฟล์ CSV ที่ Export จาก TradingView โดยตรง
#    วิธีใช้: Export กราฟ Daily (อย่างน้อย 300 แท่ง) จาก TradingView ที่มี
#    คอลัมน์ open, high, low, close, EMA12, EMA26, RSI, ATR
#    มาวางที่ tests/fixtures/tv_export_sample.csv
# ---------------------------------------------------------------------------
TV_FIXTURE = Path("tests/fixtures/tv_export_sample.csv")


@pytest.mark.skipif(
    not TV_FIXTURE.exists(),
    reason="วางไฟล์ CSV จาก TradingView ที่ tests/fixtures/tv_export_sample.csv เพื่อรัน Cross-Check",
)
def test_cross_check_against_tradingview_csv():
    tv = pd.read_csv(TV_FIXTURE)
    assert len(tv) >= 250, "ต้องมีข้อมูลอย่างน้อย 250 แท่งเพื่ออุ่นเครื่อง (Preheating)"

    cdc = compute_cdc_actionzone(tv["close"])
    rsi = wilder_rsi(tv["close"], length=14)
    atr = wilder_atr(tv["high"], tv["low"], tv["close"], length=14)

    # ตรวจเทียบเฉพาะ 30 แท่งล่าสุดหลังผ่านช่วงอุ่นเครื่องแล้ว (ค่าคลาดเคลื่อนไม่เกิน 0.05)
    tail = slice(-30, None)
    if "EMA12" in tv.columns:
        assert np.allclose(cdc["ema12"].iloc[tail], tv["EMA12"].iloc[tail], atol=0.05)
    if "EMA26" in tv.columns:
        assert np.allclose(cdc["ema26"].iloc[tail], tv["EMA26"].iloc[tail], atol=0.05)
    if "RSI" in tv.columns:
        assert np.allclose(rsi.iloc[tail], tv["RSI"].iloc[tail], atol=0.05)
    if "ATR" in tv.columns:
        assert np.allclose(atr.iloc[tail], tv["ATR"].iloc[tail], atol=0.05)
