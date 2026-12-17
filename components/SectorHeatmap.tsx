'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, LayoutGrid } from 'lucide-react';
import { formatSignedPct } from '@/lib/format';
import type { CDCZone, MarketCode, WatchlistItemState } from '@/lib/types';
import { CDC_ZONE_ORDER, CDC_ZONES } from '@/lib/zones';

type HeatmapMetric = 'cdc' | 'rs' | 'change';

interface SectorBucket {
    sector: string;
    items: WatchlistItemState[];
    count: number;
    zoneCounts: Record<CDCZone, number>;
    bullishCount: number;
    bearishCount: number;
    bullishPct: number;
    avgRs: number | null;
    rsCount: number;
    avgChange: number;
    buySignalCount: number;
}

function getTileTone(bucket: SectorBucket, metric: HeatmapMetric): {
    bg: string;
    border: string;
    accent: string;
} {
    if (metric === 'cdc') {
        if (bucket.bullishPct >= 60) {
            return {
                bg: 'var(--zone-green-tint)',
                border: 'var(--zone-green-solid)',
                accent: 'var(--zone-green-on-tint)',
            };
        }
        if (bucket.bullishPct >= 35) {
            return {
                bg: 'var(--zone-blue-tint)',
                border: 'var(--zone-blue-solid)',
                accent: 'var(--zone-blue-on-tint)',
            };
        }
        if (bucket.bearishCount / Math.max(1, bucket.count) >= 0.6) {
            return {
                bg: 'var(--zone-red-tint)',
                border: 'var(--zone-red-solid)',
                accent: 'var(--zone-red-on-tint)',
            };
        }
        return {
            bg: 'var(--color-surface-subtle)',
            border: 'var(--color-hairline)',
            accent: 'var(--color-ink)',
        };
    }

    if (metric === 'rs') {
        if (bucket.avgRs === null) {
            return {
                bg: 'var(--color-surface-subtle)',
                border: 'var(--color-hairline)',
                accent: 'var(--color-muted)',
            };
        }
        if (bucket.avgRs >= 3) {
            return {
                bg: 'var(--zone-green-tint)',
                border: 'var(--zone-green-solid)',
                accent: 'var(--zone-green-on-tint)',
            };
        }
        if (bucket.avgRs >= 0) {
            return {
                bg: 'var(--zone-blue-tint)',
                border: 'var(--zone-blue-solid)',
                accent: 'var(--zone-blue-on-tint)',
            };
        }
        if (bucket.avgRs <= -5) {
            return {
                bg: 'var(--zone-red-tint)',
                border: 'var(--zone-red-solid)',
                accent: 'var(--zone-red-on-tint)',
            };
        }
        return {
            bg: 'var(--zone-orange-tint)',
            border: 'var(--zone-orange-solid)',
            accent: 'var(--zone-orange-on-tint)',
        };
    }

    // metric === 'change'
    if (bucket.avgChange >= 1.0) {
        return {
            bg: 'var(--zone-green-tint)',
            border: 'var(--zone-green-solid)',
            accent: 'var(--zone-green-on-tint)',
        };
    }
    if (bucket.avgChange > 0) {
        return {
            bg: 'var(--zone-blue-tint)',
            border: 'var(--zone-blue-solid)',
            accent: 'var(--zone-blue-on-tint)',
        };
    }
    if (bucket.avgChange <= -1.0) {
        return {
            bg: 'var(--zone-red-tint)',
            border: 'var(--zone-red-solid)',
            accent: 'var(--zone-red-on-tint)',
        };
    }
    if (bucket.avgChange < 0) {
        return {
            bg: 'var(--zone-orange-tint)',
            border: 'var(--zone-orange-solid)',
            accent: 'var(--zone-orange-on-tint)',
        };
    }
    return {
        bg: 'var(--color-surface-subtle)',
        border: 'var(--color-hairline)',
        accent: 'var(--color-ink)',
    };
}

export function SectorHeatmap({
    items,
    marketFilter,
    onMarketChange,
}: {
    items: WatchlistItemState[];
    marketFilter: 'ALL' | MarketCode;
    onMarketChange: (mkt: 'ALL' | MarketCode) => void;
}) {
    const [metric, setMetric] = useState<HeatmapMetric>('cdc');

    const buckets = useMemo(() => {
        const scoped =
            marketFilter === 'ALL'
                ? items
                : items.filter((s) => s.market === marketFilter);

        const bySector = new Map<string, WatchlistItemState[]>();
        for (const s of scoped) {
            const sec = (s.sector || 'General').trim() || 'General';
            const arr = bySector.get(sec);
            if (arr) arr.push(s);
            else bySector.set(sec, [s]);
        }

        const out: SectorBucket[] = [];
        for (const [sector, list] of bySector.entries()) {
            const zoneCounts: Record<CDCZone, number> = {
                GREEN: 0,
                BLUE: 0,
                LIGHT_BLUE: 0,
                YELLOW: 0,
                ORANGE: 0,
                RED: 0,
            };
            let rsSum = 0;
            let rsCount = 0;
            let chgSum = 0;
            let buySignalCount = 0;

            for (const item of list) {
                zoneCounts[item.cdcZone] = (zoneCounts[item.cdcZone] ?? 0) + 1;
                if (item.mansfieldRs != null && Number.isFinite(item.mansfieldRs)) {
                    rsSum += item.mansfieldRs;
                    rsCount += 1;
                }
                chgSum += Number.isFinite(item.pctChange) ? item.pctChange : 0;
                if (
                    item.activeSignal === 'BUY_SIGNAL' ||
                    item.activeSignal === 'FIRST_GREEN_BUY' ||
                    item.activeSignal === 'RE_ENTRY'
                ) {
                    buySignalCount += 1;
                }
            }

            const count = list.length;
            const bullishCount = zoneCounts.GREEN + zoneCounts.BLUE;
            const bearishCount = zoneCounts.RED + zoneCounts.ORANGE;
            const sortedItems = [...list].sort((a, b) => {
                if (metric === 'rs') {
                    return (b.mansfieldRs ?? -999999) - (a.mansfieldRs ?? -999999);
                }
                if (metric === 'change') {
                    return b.pctChange - a.pctChange;
                }
                return CDC_ZONES[a.cdcZone].order - CDC_ZONES[b.cdcZone].order;
            });

            out.push({
                sector,
                items: sortedItems,
                count,
                zoneCounts,
                bullishCount,
                bearishCount,
                bullishPct: count > 0 ? (bullishCount / count) * 100 : 0,
                avgRs: rsCount > 0 ? rsSum / rsCount : null,
                rsCount,
                avgChange: count > 0 ? chgSum / count : 0,
                buySignalCount,
            });
        }

        return out.sort((a, b) => {
            if (metric === 'rs') {
                return (b.avgRs ?? -999999) - (a.avgRs ?? -999999) || b.count - a.count;
            }
            if (metric === 'change') {
                return b.avgChange - a.avgChange || b.count - a.count;
            }
            return (
                b.bullishPct - a.bullishPct ||
                (b.avgRs ?? -999999) - (a.avgRs ?? -999999) ||
                b.count - a.count
            );
        });
    }, [items, marketFilter, metric]);

    return (
        <section className="card-primary space-y-5">
            {/* Header & Controls */}
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between pb-4 border-b border-[var(--color-hairline)]">
                <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                        <LayoutGrid className="h-4.5 w-4.5 text-[var(--color-primary)]" strokeWidth={1.75} />
                        <h2 className="type-headline-md text-[var(--color-ink)]">
                            Sector Heatmap ({buckets.length} กลุ่ม)
                        </h2>
                    </div>
                    <p className="type-body-sm text-[var(--color-muted)]">
                        ภาพรวมความแข็งแกร่งรายกลุ่มอุตสาหกรรม — กดที่ชื่อกลุ่มเพื่อกรองดูในหน้าสแกน หรือกดชื่อสินทรัพย์เพื่อเจาะลึก
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    {/* Metric Mode Toggle */}
                    <div className="inline-flex flex-wrap items-center rounded-full bg-[var(--color-surface-subtle)] p-1">
                        {(
                            [
                                { key: 'cdc', label: 'โซน CDC' },
                                { key: 'rs', label: 'Mansfield RS' },
                                { key: 'change', label: '% วันนี้' },
                            ] as const
                        ).map((m) => (
                            <button
                                key={m.key}
                                type="button"
                                onClick={() => setMetric(m.key)}
                                className={`rounded-full px-3.5 py-1 type-label-md cursor-pointer ui-transition ${metric === m.key
                                    ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                                    : 'text-[var(--color-ink)] hover:text-[var(--color-primary)]'
                                    }`}
                            >
                                {m.label}
                            </button>
                        ))}
                    </div>

                    {/* Market Sync Filter */}
                    <div className="inline-flex flex-wrap items-center rounded-full bg-[var(--color-surface-subtle)] p-1">
                        {(['ALL', 'SET', 'US', 'CRYPTO', 'GOLD'] as const).map((mkt) => (
                            <button
                                key={mkt}
                                type="button"
                                onClick={() => onMarketChange(mkt)}
                                className={`rounded-full px-3 py-1 type-label-md cursor-pointer ui-transition ${marketFilter === mkt
                                    ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                                    : 'text-[var(--color-ink)] hover:text-[var(--color-primary)]'
                                    }`}
                            >
                                {mkt === 'ALL' ? 'ทั้งหมด' : mkt}
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            {/* Heatmap Grid */}
            {buckets.length === 0 ? (
                <div className="rounded-[20px] bg-[var(--color-surface-subtle)] py-10 text-center type-body-sm text-[var(--color-muted)]">
                    ไม่พบข้อมูลกลุ่มอุตสาหกรรมในตลาดที่เลือก
                </div>
            ) : (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {buckets.map((b) => {
                        const tone = getTileTone(b, metric);
                        const watchlistHref =
                            marketFilter === 'ALL'
                                ? `/watchlist?sector=${encodeURIComponent(b.sector)}`
                                : `/watchlist?sector=${encodeURIComponent(b.sector)}&market=${encodeURIComponent(marketFilter)}`;

                        const primaryMetric =
                            metric === 'cdc'
                                ? `${b.bullishPct.toFixed(0)}% Bull`
                                : metric === 'rs'
                                    ? b.avgRs !== null
                                        ? `RS ${b.avgRs >= 0 ? '+' : ''}${b.avgRs.toFixed(1)}`
                                        : 'RS —'
                                    : formatSignedPct(b.avgChange);

                        return (
                            <div
                                key={b.sector}
                                className="rounded-[22px] border p-4 flex flex-col justify-between gap-3 ui-transition"
                                style={{
                                    backgroundColor: tone.bg,
                                    borderColor: tone.border,
                                }}
                            >
                                {/* Top: Sector name + Link to Watchlist */}
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        <Link
                                            href={watchlistHref}
                                            className="inline-flex items-center gap-1 type-title-md text-[var(--color-ink)] hover:text-[var(--color-primary)] truncate max-w-full ui-transition"
                                            title={`ดูรายการทั้งหมดในกลุ่ม ${b.sector}`}
                                        >
                                            <span className="truncate">{b.sector}</span>
                                            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-75" strokeWidth={1.75} />
                                        </Link>
                                        <p className="type-mono-sm text-[var(--color-muted)] mt-0.5">
                                            {b.count} รายการ
                                            {b.buySignalCount > 0 ? ` · ${b.buySignalCount} Buy` : ''}
                                        </p>
                                    </div>

                                    <span
                                        className="rounded-full bg-[var(--color-surface)]/85 px-2.5 py-1 type-mono-sm whitespace-nowrap shrink-0"
                                        style={{ color: tone.accent }}
                                    >
                                        {primaryMetric}
                                    </span>
                                </div>

                                {/* Middle: 6-Zone Proportional Bar + Secondary Stats */}
                                <div className="space-y-1.5">
                                    <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--color-surface)]/70">
                                        {CDC_ZONE_ORDER.map((z) => {
                                            const cnt = b.zoneCounts[z];
                                            if (cnt <= 0) return null;
                                            const widthPct = (cnt / b.count) * 100;
                                            return (
                                                <div
                                                    key={z}
                                                    style={{
                                                        width: `${widthPct}%`,
                                                        backgroundColor: CDC_ZONES[z].cssSolid,
                                                    }}
                                                    title={`${CDC_ZONES[z].nameEn}: ${cnt} รายการ`}
                                                />
                                            );
                                        })}
                                    </div>
                                    <div className="flex items-center justify-between type-mono-sm text-[var(--color-muted)]">
                                        <span>
                                            RS {b.avgRs !== null ? `${b.avgRs >= 0 ? '+' : ''}${b.avgRs.toFixed(1)}` : '—'}
                                        </span>
                                        <span>เฉลี่ย {formatSignedPct(b.avgChange)}</span>
                                    </div>
                                </div>

                                {/* Bottom: Symbol Chips */}
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                    {b.items.slice(0, 5).map((s) => (
                                        <Link
                                            key={s.symbol}
                                            href={`/stock/${encodeURIComponent(s.symbol)}`}
                                            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-surface)] px-2.5 py-0.5 type-mono-sm text-[var(--color-ink)] hover:text-[var(--color-primary)] border border-[var(--color-hairline)] ui-transition"
                                            title={`${s.symbol} · ${CDC_ZONES[s.cdcZone].nameEn} · ${formatSignedPct(s.pctChange)}`}
                                        >
                                            <span
                                                className="h-2 w-2 rounded-full shrink-0"
                                                style={{ backgroundColor: CDC_ZONES[s.cdcZone].cssSolid }}
                                            />
                                            <span>{s.symbol}</span>
                                        </Link>
                                    ))}
                                    {b.items.length > 5 && (
                                        <Link
                                            href={watchlistHref}
                                            className="inline-flex items-center rounded-full bg-[var(--color-surface)]/80 px-2.5 py-0.5 type-mono-sm text-[var(--color-muted)] hover:text-[var(--color-ink)] ui-transition"
                                        >
                                            +{b.items.length - 5}
                                        </Link>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </section>
    );
}