"""CDC Signal Desk — Quantitative Engine (Zero-Drift Python Parity).

Web-only decision support engine implementing:
- CDC ActionZone V3 (Long-Only, 6 Zones + State Alternation on adj_close)
- Wilder's RMA RSI(14) & ATR(14) (alpha = 1/n, preheated 250-400 daily bars)
- Non-Repainting 4-Tier Confirmed Pivot RSI Divergence (lbL=5, lbR=5)
- Role-Based State Machine (bull_div_memory, RE_ENTRY, BEAR_CAUTION, FIRST_RED_EXIT)
- SET Tick Size (16 Nov 2026 / 16 พ.ย. 2569), Board Lot (100/50/1), Corporate Action Guard
"""

from .indicators import (
    CDCZone,
    ComputedBar,
    OHLCVBar,
    classify_cdc_zone,
    compute_cdc_actionzone,
    compute_ema,
    compute_indicators,
    compute_wilder_atr,
    compute_wilder_rsi,
    wilder_atr,
    wilder_rma,
    wilder_rsi,
)
from .market_rules import (
    CorporateActionEvent,
    CorporateActionGuardStatus,
    MarketCode,
    PositionSizingResult,
    calculate_position_size,
    compute_raw_atr_stop,
    evaluate_corporate_action_guard,
    floor_to_board_lot,
    floor_to_tick,
    floor_to_valid_tick,
    get_board_lot_size,
    get_set_tick_size_2026,
    get_tick_size,
)
from .divergence import (
    DivergenceConfig,
    DivergenceEvent,
    DivergenceType,
    PivotPoint,
    detect_non_repainting_divergences,
    detect_rsi_divergences,
)
from .state_machine import (
    BullDivMemoryState,
    BuyTriggerMode,
    RegimeState,
    RoleMachineConfig,
    RoleMachineSnapshot,
    SignalLogRecord,
    StrategyStateRole,
    run_role_based_state_machine,
)

__all__ = [
    "CDCZone",
    "OHLCVBar",
    "ComputedBar",
    "compute_ema",
    "compute_wilder_rsi",
    "compute_wilder_atr",
    "classify_cdc_zone",
    "compute_cdc_actionzone",
    "compute_indicators",
    "wilder_rma",
    "wilder_rsi",
    "wilder_atr",
    "MarketCode",
    "CorporateActionEvent",
    "CorporateActionGuardStatus",
    "PositionSizingResult",
    "get_set_tick_size_2026",
    "get_tick_size",
    "floor_to_tick",
    "floor_to_valid_tick",
    "get_board_lot_size",
    "floor_to_board_lot",
    "compute_raw_atr_stop",
    "calculate_position_size",
    "evaluate_corporate_action_guard",
    "DivergenceType",
    "DivergenceConfig",
    "DivergenceEvent",
    "PivotPoint",
    "detect_non_repainting_divergences",
    "detect_rsi_divergences",
    "StrategyStateRole",
    "RegimeState",
    "BuyTriggerMode",
    "BullDivMemoryState",
    "SignalLogRecord",
    "RoleMachineConfig",
    "RoleMachineSnapshot",
    "run_role_based_state_machine",
]
