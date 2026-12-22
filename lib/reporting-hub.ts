import { createHash, timingSafeEqual } from 'node:crypto';

export type ClientStatus = 'ok' | 'warning' | 'critical';
export type AlertStatus = 'warning' | 'critical';
export type ItemSeverity = 'info' | 'warning' | 'critical';

export interface ReportMetric {
    key: string; // max 64
    label: string; // max 64
    value: number | string; // string max 64
    unit?: string; // max 32
    delta?: string; // max 32
}

export interface ReportItem {
    id: string; // max 64
    severity: ItemSeverity;
    title: string; // max 200
    detail?: string; // max 500
    action_required: boolean;
    deep_link?: string; // http/https, max 512
    occurred_at?: string; // ISO 8601 with timezone
}

export interface DigestPayload {
    schema_version: '1.0';
    mode: 'digest';
    app_id: string;
    app_name: string;
    generated_at: string;
    window?: string;
    status: ClientStatus;
    summary: string; // max 300
    digest_dedup_key?: string; // max 128
    metrics?: ReportMetric[];
    items?: ReportItem[];
}

export interface AlertInput {
    status: AlertStatus;
    dedup_key: string; // Deterministic ID, max 128
    cooldown_minutes?: number;
    summary: string; // max 300
    metrics?: ReportMetric[];
    items?: ReportItem[];
}

export interface AlertSendResult {
    ok: boolean;
    httpStatus: number;
    body: unknown;
}

const MAX_PUSH_BYTES = 65_536; // 64 KB
const PUSH_TIMEOUT_MS = 35_000; // >= 30s (มากกว่างบเวลา 25s ของ Hub)
const MAX_PUSH_RETRIES = 2;

function sha256Buffer(value: string): Buffer {
    return createHash('sha256').update(value, 'utf8').digest();
}

function safeTokenEquals(actual: string, expected: string): boolean {
    return timingSafeEqual(sha256Buffer(actual), sha256Buffer(expected));
}

/**
 * ตรวจ Authorization: Bearer <PULL_TOKEN> แบบ Constant-time
 * รองรับ HUB_PULL_TOKEN_PREV สำหรับ Zero-downtime Token Rotation
 */
export function verifyPullAuth(request: Request): boolean {
    const authHeader = request.headers.get('authorization') ?? '';
    if (!authHeader.startsWith('Bearer ')) return false;

    const incomingToken = authHeader.slice('Bearer '.length).trim();
    if (!incomingToken) return false;

    const currentToken = process.env.HUB_PULL_TOKEN?.trim();
    const prevToken = process.env.HUB_PULL_TOKEN_PREV?.trim();
    if (!currentToken && !prevToken) return false;

    let matched = false;
    if (currentToken && safeTokenEquals(incomingToken, currentToken)) {
        matched = true;
    }
    if (prevToken && safeTokenEquals(incomingToken, prevToken)) {
        matched = true;
    }
    return matched;
}

/**
 * แปลง ?since (เกณฑ์หลัก) และ ?window (ค่าสำรอง) เป็นช่วงเวลาดึงข้อมูล Digest
 */
export function parseDigestRange(searchParams: URLSearchParams): {
    sinceDate: Date;
    windowLabel: string;
} {
    const windowRaw = (searchParams.get('window') ?? '14h').trim().slice(0, 32) || '14h';
    const sinceRaw = searchParams.get('since')?.trim();

    if (sinceRaw) {
        const parsed = new Date(sinceRaw);
        if (!Number.isNaN(parsed.getTime())) {
            return { sinceDate: parsed, windowLabel: windowRaw };
        }
    }

    const hoursMatch = /^(\d+)h$/i.exec(windowRaw);
    const fallbackHours = hoursMatch ? Math.min(Math.max(Number(hoursMatch[1]), 1), 72) : 14;
    return {
        sinceDate: new Date(Date.now() - fallbackHours * 3_600_000),
        windowLabel: windowRaw,
    };
}

/**
 * ปรับ status ไม่ให้ต่ำกว่า severity สูงสุดใน items[] ตามกฎ Schema 1.0
 */
export function resolveStatus(base: ClientStatus, items?: ReportItem[]): ClientStatus {
    const rank: Record<ClientStatus, number> = { ok: 0, warning: 1, critical: 2 };
    let current = base;
    for (const item of items ?? []) {
        const mapped: ClientStatus = item.severity === 'info' ? 'ok' : item.severity;
        if (rank[mapped] > rank[current]) current = mapped;
    }
    return current;
}

export function truncateText(value: string, maxLen: number): string {
    if (value.length <= maxLen) return value;
    return `${value.slice(0, Math.max(0, maxLen - 1))}…`;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue: string | null, fallbackSec: number): number {
    const parsed = headerValue ? Number.parseInt(headerValue, 10) : Number.NaN;
    const sec = Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackSec;
    return Math.min(Math.max(sec, 1), 15) * 1000;
}

/**
 * ส่ง Real-time Push Alert ไปยัง Hub ด้วยโหมด Bearer Token (เผื่อเรียกใช้จาก Next.js)
 */
export async function sendHubAlert(input: AlertInput): Promise<AlertSendResult> {
    const baseUrl = process.env.HUB_BASE_URL?.trim().replace(/\/+$/, '');
    const appId = process.env.HUB_APP_ID?.trim() || 'cdc-signal-desk';
    const appName = process.env.HUB_APP_NAME?.trim() || 'CDC Signal Desk';
    const pushToken = process.env.HUB_PUSH_TOKEN?.trim();

    if (!baseUrl || !pushToken) {
        throw new Error('Missing HUB_BASE_URL or HUB_PUSH_TOKEN');
    }
    if (input.status !== 'warning' && input.status !== 'critical') {
        throw new Error("Alert status must be 'warning' or 'critical'");
    }
    if (!input.dedup_key.trim() || input.dedup_key.length > 128) {
        throw new Error('dedup_key is required and must be <= 128 chars');
    }
    if (!input.summary.trim() || input.summary.length > 300) {
        throw new Error('summary is required and must be <= 300 chars');
    }

    let lastResult: AlertSendResult = { ok: false, httpStatus: 0, body: null };

    for (let attempt = 0; attempt <= MAX_PUSH_RETRIES; attempt++) {
        const payload = {
            schema_version: '1.0' as const,
            mode: 'alert' as const,
            app_id: appId,
            app_name: appName,
            generated_at: new Date().toISOString(),
            status: input.status,
            dedup_key: input.dedup_key,
            ...(input.cooldown_minutes !== undefined ? { cooldown_minutes: input.cooldown_minutes } : {}),
            notify_channels: ['telegram'],
            summary: input.summary,
            ...(input.metrics?.length ? { metrics: input.metrics } : {}),
            ...(input.items?.length ? { items: input.items } : {}),
        };

        const rawBody = JSON.stringify(payload);
        if (Buffer.byteLength(rawBody, 'utf8') > MAX_PUSH_BYTES) {
            throw new Error(`Push alert payload exceeds ${MAX_PUSH_BYTES} bytes`);
        }

        try {
            const res = await fetch(`${baseUrl}/ingest/alert`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    'X-App-Id': appId,
                    Authorization: `Bearer ${pushToken}`,
                },
                body: rawBody,
                redirect: 'manual',
                signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
            });

            const text = await res.text();
            let parsed: unknown = text;
            try {
                parsed = JSON.parse(text);
            } catch {
                // คงข้อความดิบไว้หากไม่ใช่ JSON
            }

            lastResult = { ok: res.ok, httpStatus: res.status, body: parsed };
            if (res.ok) return lastResult;

            if ((res.status === 502 || res.status === 503) && attempt < MAX_PUSH_RETRIES) {
                const waitMs = parseRetryAfterMs(res.headers.get('retry-after'), 5);
                await sleep(waitMs);
                continue;
            }

            return lastResult;
        } catch (err) {
            lastResult = {
                ok: false,
                httpStatus: 0,
                body: { error: err instanceof Error ? err.message : String(err) },
            };
            if (attempt < MAX_PUSH_RETRIES) {
                await sleep(2_000 * (attempt + 1));
                continue;
            }
            return lastResult;
        }
    }

    return lastResult;
}
