import { NextResponse } from 'next/server';
import { getSettings, getSignalsHistory } from '@/lib/data-service';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [history, settingsRes] = await Promise.all([getSignalsHistory(), getSettings()]);
    return NextResponse.json({
      source: history.source,
      logs: history.logs,
      settings: settingsRes.settings,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load history' },
      { status: 500 },
    );
  }
}
