import { NextResponse } from 'next/server';
import { dbQueryStrict } from '@/lib/db';
import {
    type ClientStatus,
    type DigestPayload,
    type ReportItem,
    type ReportMetric,
    parseDigestRange,
    resolveStatus,
    truncateText,
    verifyPullAuth,
} from '@/lib/reporting-hub';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface BuySignalRow {
    id: string | number;
    symbol: string;
    market: string;
    currency: string;
    thai_name: string;
    trade_date: string;
    signal_type: string;
    cdc_zone: string;
    trigger_price: string | number;
    suggested_stop_loss: string | number | null;
    rsi14: string | number;
    weekly_substage: string | null;
    regime_label: string | null;
    created_at: Date | string;
    total_count: number;
}

interface DemoTxRow {
    id: string | number;
    account_id: string;
    symbol: string;
    tx_date: string;
    side: string;
    qty: string | number;
    exec_price: string | number;
    fee: string | number;
    net_amount: string | number;
    signal_type: string;
    currency: string;
    created_at: Date | string;
    total_count: number;
}

function toIso(value: Date | string): string {
    if (value instanceof Date) return value.toISOString();
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function fmtPrice(value: string | number, currency: string): string {
    const num = Number(value);
    if (!Number.isFinite(num)) return '-';
    if (currency === 'THB') {
        return `฿${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    if (Math.abs(num) > 0 && Math.abs(num) < 1) {
        return `$${num.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
    }
    return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtAmount(value: string | number, currency: string): string {
    const num = Number(value);
    if (!Number.isFinite(num)) return '-';
    const prefix = currency === 'THB' ? '฿' : '$';
    return `${prefix}${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtQty(value: string | number): string {
    const num = Number(value);
    if (!Number.isFinite(num)) return '-';
    if (Math.abs(num - Math.round(num)) < 1e-8) {
        return Math.round(num).toLocaleString('en-US');
    }
    return num.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
}

export async function GET(request: Request) {
    if (!verifyPullAuth(request)) {
        return NextResponse.json(
            { ok: false, error: 'Unauthorized' },
            { status: 401, headers: { 'Cache-Control': 'no-store' } }
        );
    }

    const appId = process.env.HUB_APP_ID?.trim() || 'cdc-signal-desk';
    const appName = process.env.HUB_APP_NAME?.trim() || 'CDC Signal Desk';
    const appPublicUrl = (
        process.env.APP_PUBLIC_URL?.trim() || 'https://cdc-signal-desk.vercel.app'
    ).replace(/\/+$/, '');
    const { sinceDate, windowLabel } = parseDigestRange(new URL(request.url).searchParams);
    const sinceIso = sinceDate.toISOString();

    try {
        // 1) หุ้นที่มีสัญญาณเข้าซื้อใหม่ (Executable BUY) ตั้งแต่ sinceDate
        const buyResult = await dbQueryStrict<BuySignalRow>(
            `
      SELECT
        s.id,
        s.symbol,
        w.market,
        w.currency,
        w.thai_name,
        to_char(s.trade_date, 'YYYY-MM-DD') AS trade_date,
        s.signal_type,
        s.cdc_zone,
        s.trigger_price,
        s.suggested_stop_loss,
        s.rsi14,
        s.weekly_substage,
        s.regime_label,
        s.created_at,
        COUNT(*) OVER()::int AS total_count
      FROM signals_log s
      JOIN watchlist_symbols w ON w.symbol = s.symbol
      JOIN indicator_states i ON i.symbol = s.symbol
      WHERE w.is_active = TRUE
        AND w.is_tradable = TRUE
        AND w.market <> 'INDEX'
        AND s.direction = 'LONG'
        AND s.is_executable = TRUE
        AND s.signal_type IN ('BUY_SIGNAL', 'FIRST_GREEN_BUY', 'RE_ENTRY')
        AND s.created_at >= $1
        AND s.trade_date >= (i.last_trade_date - 3)
        AND s.trade_date >= (CURRENT_DATE - 7)
      ORDER BY s.trade_date DESC, s.id DESC
      LIMIT 10
      `,
            [sinceIso]
        );

        // 2) รายการ Transaction ในพอร์ตจำลองตั้งแต่ sinceDate (ไม่มีจะข้าม)
        const txResult = await dbQueryStrict<DemoTxRow>(
            `
      SELECT
        t.id,
        t.account_id,
        t.symbol,
        to_char(t.tx_date, 'YYYY-MM-DD') AS tx_date,
        t.side,
        t.qty,
        t.exec_price,
        t.fee,
        t.net_amount,
        t.signal_type,
        a.currency,
        t.created_at,
        COUNT(*) OVER()::int AS total_count
      FROM demo_transactions t
      JOIN demo_accounts a ON a.account_id = t.account_id
      WHERE t.created_at >= $1
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT 10
      `,
            [sinceIso]
        );

        const buyRows = buyResult.rows;
        const txRows = txResult.rows;
        const buyTotal = buyRows.length > 0 ? Number(buyRows[0].total_count) : 0;
        const txTotal = txRows.length > 0 ? Number(txRows[0].total_count) : 0;

        // จัดสรรสล็อตรวม <= 10 รายการตามเพดาน Formatter ของ Hub
        const maxTotalItems = 10;
        const buyKeep = Math.min(
            buyRows.length,
            buyRows.length + txRows.length <= maxTotalItems
                ? buyRows.length
                : Math.max(5, maxTotalItems - txRows.length)
        );
        const txKeep = Math.min(txRows.length, maxTotalItems - buyKeep);

        const metrics: ReportMetric[] = [];
        if (buyTotal > 0) {
            metrics.push({
                key: 'new_buy_signals',
                label: 'สัญญาณเข้าซื้อใหม่',
                value: buyTotal,
                unit: 'รายการ',
            });
        }
        if (txTotal > 0) {
            metrics.push({
                key: 'demo_transactions',
                label: 'Transaction พอร์ตจำลอง',
                value: txTotal,
                unit: 'รายการ',
            });
        }

        const items: ReportItem[] = [];

        for (const row of buyRows.slice(0, buyKeep)) {
            const detailParts = [`ตลาด ${row.market}`, `Zone ${row.cdc_zone}`];
            if (row.suggested_stop_loss !== null) {
                detailParts.push(`Stop ${fmtPrice(row.suggested_stop_loss, row.currency)}`);
            }
            const rsiNum = Number(row.rsi14);
            if (Number.isFinite(rsiNum)) {
                detailParts.push(`RSI ${rsiNum.toFixed(1)}`);
            }
            if (row.weekly_substage) {
                detailParts.push(`S${row.weekly_substage}`);
            }
            if (row.regime_label) {
                detailParts.push(row.regime_label);
            }
            detailParts.push(`แท่ง ${row.trade_date}`);

            const deepLink = `${appPublicUrl}/stock/${encodeURIComponent(row.symbol)}`;
            items.push({
                id: truncateText(`buy-${row.id}`, 64),
                severity: 'warning',
                title: truncateText(
                    `[BUY] ${row.symbol} (${row.signal_type}) @ ${fmtPrice(row.trigger_price, row.currency)}`,
                    200
                ),
                detail: truncateText(detailParts.join(' | '), 500),
                action_required: true,
                ...(deepLink.length <= 512 ? { deep_link: deepLink } : {}),
                occurred_at: toIso(row.created_at),
            });
        }

        for (const row of txRows.slice(0, txKeep)) {
            const txDetail = [
                `จำนวน ${fmtQty(row.qty)}`,
                `สุทธิ ${fmtAmount(row.net_amount, row.currency)}`,
                `ค่าธรรมเนียม ${fmtAmount(row.fee, row.currency)}`,
                row.signal_type,
                `วันที่ ${row.tx_date}`,
            ].join(' | ');

            const deepLink = `${appPublicUrl}/demo-portfolio`;
            items.push({
                id: truncateText(`tx-${row.id}`, 64),
                severity: 'info',
                title: truncateText(
                    `[พอร์ตจำลอง ${row.account_id}] ${row.side} ${row.symbol} @ ${fmtPrice(row.exec_price, row.currency)}`,
                    200
                ),
                detail: truncateText(txDetail, 500),
                action_required: false,
                ...(deepLink.length <= 512 ? { deep_link: deepLink } : {}),
                occurred_at: toIso(row.created_at),
            });
        }

        const summaryParts: string[] = [];
        if (buyTotal > 0) {
            const buySymbols = buyRows
                .slice(0, 5)
                .map((r) => r.symbol)
                .join(', ');
            const moreSuffix = buyTotal > 5 ? ` +${buyTotal - 5}` : '';
            summaryParts.push(`สัญญาณเข้าซื้อใหม่ ${buyTotal} รายการ (${buySymbols}${moreSuffix})`);
        }
        if (txTotal > 0) {
            summaryParts.push(`Transaction พอร์ตจำลอง ${txTotal} รายการ`);
        }

        const summary =
            summaryParts.length > 0
                ? truncateText(`พบ${summaryParts.join(' และ ')}`, 300)
                : 'ไม่มีหุ้นสัญญาณเข้าซื้อใหม่ในรอบนี้';

        // ตั้งเป็น warning เมื่อมีสัญญาณซื้อหรือ Transaction เพื่อให้ Hub แสดงรายละเอียดเต็มในห้อง Digest รวม (ไม่ยุบไว้บรรทัดล่าง)
        const baseStatus: ClientStatus = buyTotal > 0 || txTotal > 0 ? 'warning' : 'ok';
        const status = resolveStatus(baseStatus, items);

        const payload: DigestPayload = {
            schema_version: '1.0',
            mode: 'digest',
            app_id: appId,
            app_name: appName,
            generated_at: new Date().toISOString(),
            window: windowLabel,
            status,
            summary,
            ...(metrics.length > 0 ? { metrics } : {}),
            ...(items.length > 0 ? { items } : {}),
        };

        return NextResponse.json(payload, {
            status: 200,
            headers: { 'Cache-Control': 'no-store' },
        });
    } catch (err) {
        console.error('[digest] Query failed:', err instanceof Error ? err.message : err);
        return NextResponse.json(
            { ok: false, error: 'Database query failed' },
            { status: 500, headers: { 'Cache-Control': 'no-store' } }
        );
    }
}
