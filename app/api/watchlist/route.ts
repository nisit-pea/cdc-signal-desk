import { revalidatePath } from 'next/cache';
import { NextRequest, NextResponse } from 'next/server';
import {
  addWatchlistSymbol,
  getWatchlistStates,
  removeWatchlistSymbol,
  updateWatchlistSymbol,
} from '@/lib/data-service';
import type { MarketCode } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const data = await getWatchlistStates();
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load watchlist' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      symbol?: string;
      market?: string;
      name?: string;
      thaiName?: string;
      sector?: string;
    };

    const symbol = (body.symbol ?? '').trim().toUpperCase();
    if (!symbol) {
      return NextResponse.json({ error: 'กรุณาระบุชื่อย่อหุ้น (Symbol)' }, { status: 400 });
    }

    const rawMarket = (body.market ?? 'SET').trim().toUpperCase();
    if (
      rawMarket !== 'SET' &&
      rawMarket !== 'US' &&
      rawMarket !== 'CRYPTO' &&
      rawMarket !== 'GOLD'
    ) {
      return NextResponse.json(
        { error: 'ตลาดที่รองรับคือ SET, US, CRYPTO หรือ GOLD เท่านั้น' },
        { status: 400 },
      );
    }
    const market: MarketCode = rawMarket;

    const result = await addWatchlistSymbol({
      symbol,
      market,
      name: body.name,
      thaiName: body.thaiName,
      sector: body.sector,
    });
    const updated = await getWatchlistStates();

    revalidatePath('/watchlist');
    revalidatePath('/');
    return NextResponse.json({ ...result, items: updated.items }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to add symbol' },
      { status: 400 },
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      symbol?: string;
      name?: string;
      thaiName?: string;
      sector?: string;
    };

    const symbol = (body.symbol ?? '').trim().toUpperCase();
    if (!symbol) {
      return NextResponse.json({ error: 'กรุณาระบุชื่อย่อสินทรัพย์ (Symbol)' }, { status: 400 });
    }

    const result = await updateWatchlistSymbol({
      symbol,
      name: body.name ?? '',
      thaiName: body.thaiName ?? '',
      sector: body.sector ?? '',
    });

    if (!result.updated) {
      return NextResponse.json(
        { error: `ไม่พบสินทรัพย์ ${symbol} ใน Watchlist` },
        { status: 404 },
      );
    }

    const updated = await getWatchlistStates();
    revalidatePath('/watchlist');
    revalidatePath('/');
    revalidatePath(`/stock/${encodeURIComponent(result.symbol)}`);
    revalidatePath('/briefing');
    return NextResponse.json({ ...result, items: updated.items });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to update symbol' },
      { status: 400 },
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const symbol = request.nextUrl.searchParams.get('symbol') ?? '';
    if (!symbol.trim()) {
      return NextResponse.json({ error: 'Missing symbol parameter' }, { status: 400 });
    }
    const result = await removeWatchlistSymbol(symbol);
    const updated = await getWatchlistStates();
    revalidatePath('/watchlist');
    revalidatePath('/');
    return NextResponse.json({ ...result, items: updated.items });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to remove symbol' },
      { status: 500 },
    );
  }
}