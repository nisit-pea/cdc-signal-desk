import { NextRequest, NextResponse } from 'next/server';
import { getSettings, saveSettings } from '@/lib/data-service';
import type { UserSettings } from '@/lib/types';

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
    if (typeof body.setCommissionPct === 'number') {
      sanitized.setCommissionPct = Math.max(0, Math.min(2, body.setCommissionPct));
    }
    if (typeof body.usCommissionPct === 'number') {
      sanitized.usCommissionPct = Math.max(0, Math.min(2, body.usCommissionPct));
    }
    if (typeof body.roundSetLot === 'boolean') {
      sanitized.roundSetLot = body.roundSetLot;
    }

    const result = await saveSettings(sanitized);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to save settings' },
      { status: 400 },
    );
  }
}
