import { NextRequest, NextResponse } from 'next/server';
import { getSettings, saveSettings } from '@/lib/data-service';
import type { GateMode, UserSettings } from '@/lib/types';

function parseGateMode(val: unknown): GateMode | undefined {
  if (typeof val !== 'string') return undefined;
  const up = val.trim().toUpperCase();
  if (up === 'A' || up === 'B' || up === 'C' || up === 'D') return up;
  return undefined;
}

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const data = await getSettings();
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load settings' },
      { status: 500 },
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = (await request.json()) as Partial<UserSettings>;
    const sanitized: Partial<UserSettings> = {};

    if (body.buyTriggerMode === 'CONSERVATIVE' || body.buyTriggerMode === 'AGGRESSIVE') {
      sanitized.buyTriggerMode = body.buyTriggerMode;
    }
    if (typeof body.pivotLbL === 'number') {
      sanitized.pivotLbL = Math.max(2, Math.min(12, Math.round(body.pivotLbL)));
    }
    if (typeof body.pivotLbR === 'number') {
      sanitized.pivotLbR = Math.max(2, Math.min(10, Math.round(body.pivotLbR)));
    }
    if (typeof body.bullMemoryBars === 'number') {
      sanitized.bullMemoryBars = Math.max(3, Math.min(60, Math.round(body.bullMemoryBars)));
    }
    if (typeof body.useRsiZoneFilter === 'boolean') {
      sanitized.useRsiZoneFilter = body.useRsiZoneFilter;
    }
    if (typeof body.atrStopMultiplier === 'number') {
      sanitized.atrStopMultiplier = Math.max(0.5, Math.min(5, body.atrStopMultiplier));
    }
    if (typeof body.atrCautionMultiplier === 'number') {
      sanitized.atrCautionMultiplier = Math.max(0.5, Math.min(4, body.atrCautionMultiplier));
    }
    if (typeof body.corpActionGuardEnabled === 'boolean') {
      sanitized.corpActionGuardEnabled = body.corpActionGuardEnabled;
    }
    if (typeof body.setCapitalThb === 'number') {
      sanitized.setCapitalThb = Math.max(0, body.setCapitalThb);
    }
    if (typeof body.usCapitalUsd === 'number') {
      sanitized.usCapitalUsd = Math.max(0, body.usCapitalUsd);
    }
    if (typeof body.usdThbRate === 'number') {
      sanitized.usdThbRate = Math.max(1, body.usdThbRate);
    }
    if (typeof body.riskPerTradePct === 'number') {
      sanitized.riskPerTradePct = Math.max(0.25, Math.min(5, body.riskPerTradePct));
    }
    if (typeof body.maxPositionPct === 'number') {
      sanitized.maxPositionPct = Math.max(5, Math.min(100, body.maxPositionPct));
    }
    if (typeof body.maxPortfolioRiskPct === 'number' && Number.isFinite(body.maxPortfolioRiskPct)) {
      sanitized.maxPortfolioRiskPct = Math.max(1, Math.min(25, Number(body.maxPortfolioRiskPct.toFixed(2))));
    }
    if (typeof body.setRiskPerTradePct === 'number' && Number.isFinite(body.setRiskPerTradePct)) {
      sanitized.setRiskPerTradePct = Math.max(0.1, Math.min(5, Number(body.setRiskPerTradePct.toFixed(2))));
    }
    if (typeof body.usRiskPerTradePct === 'number' && Number.isFinite(body.usRiskPerTradePct)) {
      sanitized.usRiskPerTradePct = Math.max(0.1, Math.min(5, Number(body.usRiskPerTradePct.toFixed(2))));
    }
    if (typeof body.cryptoRiskPerTradePct === 'number' && Number.isFinite(body.cryptoRiskPerTradePct)) {
      sanitized.cryptoRiskPerTradePct = Math.max(0.1, Math.min(5, Number(body.cryptoRiskPerTradePct.toFixed(2))));
    }
    if (typeof body.goldRiskPerTradePct === 'number' && Number.isFinite(body.goldRiskPerTradePct)) {
      sanitized.goldRiskPerTradePct = Math.max(0.1, Math.min(5, Number(body.goldRiskPerTradePct.toFixed(2))));
    }
    if (typeof body.setAtrStopMultiplier === 'number' && Number.isFinite(body.setAtrStopMultiplier)) {
      sanitized.setAtrStopMultiplier = Math.max(0.5, Math.min(5, Number(body.setAtrStopMultiplier.toFixed(2))));
    }
    if (typeof body.usAtrStopMultiplier === 'number' && Number.isFinite(body.usAtrStopMultiplier)) {
      sanitized.usAtrStopMultiplier = Math.max(0.5, Math.min(5, Number(body.usAtrStopMultiplier.toFixed(2))));
    }
    if (typeof body.cryptoAtrStopMultiplier === 'number' && Number.isFinite(body.cryptoAtrStopMultiplier)) {
      sanitized.cryptoAtrStopMultiplier = Math.max(0.5, Math.min(5, Number(body.cryptoAtrStopMultiplier.toFixed(2))));
    }
    if (typeof body.goldAtrStopMultiplier === 'number' && Number.isFinite(body.goldAtrStopMultiplier)) {
      sanitized.goldAtrStopMultiplier = Math.max(0.5, Math.min(5, Number(body.goldAtrStopMultiplier.toFixed(2))));
    }
    if (typeof body.setCommissionPct === 'number') {
      sanitized.setCommissionPct = Math.max(0, Math.min(2, body.setCommissionPct));
    }
    if (typeof body.usCommissionPct === 'number') {
      sanitized.usCommissionPct = Math.max(0, Math.min(2, body.usCommissionPct));
    }
    if (typeof body.roundSetLot === 'boolean') {
      sanitized.roundSetLot = body.roundSetLot;
    }
    if (typeof body.cryptoCapitalUsd === 'number') {
      sanitized.cryptoCapitalUsd = Math.max(0, body.cryptoCapitalUsd);
    }
    if (typeof body.cryptoCommissionPct === 'number') {
      sanitized.cryptoCommissionPct = Math.max(0, Math.min(2, body.cryptoCommissionPct));
    }
    if (typeof body.setDividendWhtPct === 'number') {
      sanitized.setDividendWhtPct = Math.max(0, Math.min(100, body.setDividendWhtPct));
    }
    if (typeof body.usDividendWhtPct === 'number') {
      sanitized.usDividendWhtPct = Math.max(0, Math.min(100, body.usDividendWhtPct));
    }
    if (typeof body.slippageBpsSet === 'number') {
      sanitized.slippageBpsSet = Math.max(0, Math.round(body.slippageBpsSet));
    }
    if (typeof body.slippageBpsUs === 'number') {
      sanitized.slippageBpsUs = Math.max(0, Math.round(body.slippageBpsUs));
    }
    if (typeof body.slippageBpsCrypto === 'number') {
      sanitized.slippageBpsCrypto = Math.max(0, Math.round(body.slippageBpsCrypto));
    }
    if (typeof body.goldCapitalUsd === 'number') {
      sanitized.goldCapitalUsd = Math.max(0, body.goldCapitalUsd);
    }
    if (typeof body.goldCommissionPct === 'number') {
      sanitized.goldCommissionPct = Math.max(0, Math.min(2, body.goldCommissionPct));
    }
    if (typeof body.slippageBpsGold === 'number') {
      sanitized.slippageBpsGold = Math.max(0, Math.round(body.slippageBpsGold));
    }
    const setGateMode = parseGateMode(body.setGateMode);
    if (setGateMode) sanitized.setGateMode = setGateMode;
    const usGateMode = parseGateMode(body.usGateMode);
    if (usGateMode) sanitized.usGateMode = usGateMode;
    const cryptoGateMode = parseGateMode(body.cryptoGateMode);
    if (cryptoGateMode) sanitized.cryptoGateMode = cryptoGateMode;
    const goldGateMode = parseGateMode(body.goldGateMode);
    if (goldGateMode) sanitized.goldGateMode = goldGateMode;

    const result = await saveSettings(sanitized);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to save settings' },
      { status: 400 },
    );
  }
}