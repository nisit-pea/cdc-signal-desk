import { NextRequest, NextResponse } from 'next/server';
import { getStockDeepDive } from '@/lib/data-service';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ symbol: string }> },
) {
  try {
    const { symbol } = await context.params;
    const data = await getStockDeepDive(symbol);
    if (!data) {
      return NextResponse.json({ error: 'Symbol not found' }, { status: 404 });
    }
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load stock deep-dive' },
      { status: 500 },
    );
  }
}
