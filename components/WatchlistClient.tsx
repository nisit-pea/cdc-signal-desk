'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowDownUp, Plus, Search, X } from 'lucide-react';
import {
  CorporateActionBadge,
  MarketTag,
  StateSignalPill,
  ZoneBadge,
} from '@/components/Badges';
import { formatNumber, formatPrice, formatSignedPct } from '@/lib/format';
import type { CDCZone, MarketCode, WatchlistItemState } from '@/lib/types';
import { CDC_ZONE_ORDER, CDC_ZONES } from '@/lib/zones';

const STATE_CHIPS = [
  { value: 'ALL', label: 'ทุกสถานะ' },
  { value: 'BUY_SIGNAL', label: 'Buy Signal' },
  { value: 'FIRST_GREEN_BUY', label: 'First Green' },
  { value: 'WATCHING_BULL_DIV', label: 'Watching Bull Div' },
  { value: 'RE_ENTRY', label: 'Re-Entry' },
  { value: 'BEAR_CAUTION', label: 'Bear Caution' },
  { value: 'EXIT_SIGNAL', label: 'Exit Signal' },
];

type SortKey = 'symbol' | 'lastRawClose' | 'pctChange' | 'cdcZone' | 'rsi14' | 'atr14';

export function WatchlistClient({
  initialItems,
  dataSource,
  initialZone,
  initialSignal,
}: {
  initialItems: WatchlistItemState[];
  dataSource: 'postgres' | 'fallback';
  initialZone: string;
  initialSignal: string;
}) {
  const [items, setItems] = useState<WatchlistItemState[]>(initialItems);
  const [marketFilter, setMarketFilter] = useState<'ALL' | MarketCode>('ALL');
  const [zoneFilter, setZoneFilter] = useState<string>(initialZone.toUpperCase());
  const [signalFilter, setSignalFilter] = useState<string>(initialSignal.toUpperCase());
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('cdcZone');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  // Add Stock Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [newSymbol, setNewSymbol] = useState('');
  const [newMarket, setNewMarket] = useState<MarketCode>('SET');
  const [newName, setNewName] = useState('');
  const [newSector, setNewSector] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items
      .filter((s) => {
        if (marketFilter !== 'ALL' && s.market !== marketFilter) return false;
        if (zoneFilter !== 'ALL' && s.cdcZone !== zoneFilter) return false;
        if (signalFilter !== 'ALL') {
          if (signalFilter === 'BUY_SIGNAL') {
            if (
              s.activeSignal !== 'BUY_SIGNAL' &&
              s.activeSignal !== 'FIRST_GREEN_BUY' &&
              s.activeSignal !== 'RE_ENTRY'
            ) {
              return false;
            }
          } else if (signalFilter === 'WATCHING_BULL_DIV') {
            if (s.activeSignal !== 'WATCHING_BULL_DIV' && !s.bullDivMemory) return false;
          } else if (signalFilter === 'BEAR_CAUTION') {
            if (s.activeSignal !== 'BEAR_CAUTION' && !s.bearDivCaution) return false;
          } else if (signalFilter === 'EXIT_SIGNAL') {
            if (s.activeSignal !== 'EXIT_SIGNAL' && s.cdcZone !== 'RED') return false;
          } else if (s.activeSignal !== signalFilter) {
            return false;
          }
        }
        if (q) {
          const hit =
            s.symbol.toLowerCase().includes(q) ||
            s.name.toLowerCase().includes(q) ||
            s.thaiName.toLowerCase().includes(q) ||
            s.sector.toLowerCase().includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .sort((a, b) => {
        let diff = 0;
        switch (sortKey) {
          case 'symbol':
            diff = a.symbol.localeCompare(b.symbol);
            break;
          case 'lastRawClose':
            diff = a.lastRawClose - b.lastRawClose;
            break;
          case 'pctChange':
            diff = a.pctChange - b.pctChange;
            break;
          case 'cdcZone':
            diff = CDC_ZONES[a.cdcZone].order - CDC_ZONES[b.cdcZone].order;
            break;
          case 'rsi14':
            diff = a.rsi14 - b.rsi14;
            break;
          case 'atr14':
            diff = a.atr14 - b.atr14;
            break;
        }
        return sortDir === 'asc' ? diff : -diff;
      });
  }, [items, marketFilter, zoneFilter, signalFilter, search, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(key === 'symbol' || key === 'cdcZone' ? 'asc' : 'desc');
    }
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newSymbol.trim().toUpperCase();
    if (!clean) {
      setFormError('กรุณากรอกชื่อย่อหุ้น (Symbol)');
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const res = await fetch('/api/watchlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: clean,
          market: newMarket,
          name: newName.trim() || undefined,
          thaiName: newName.trim() || undefined,
          sector: newSector.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFormError(json.error || 'ไม่สามารถเพิ่มหุ้นได้');
      } else {
        if (Array.isArray(json.items)) setItems(json.items);
        setNewSymbol('');
        setNewName('');
        setNewSector('');
        setModalOpen(false);
      }
    } catch {
      setFormError('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="type-headline-lg text-[#0A1317]">
              Watchlist &amp; Multi-Stock Scanner
            </h1>
            <span className="rounded-full bg-[#F1F4F7] px-3 py-0.5 type-label-md text-[#566065]">
              {dataSource === 'postgres' ? 'PostgreSQL' : 'Fallback Preview'}
            </span>
          </div>
          <p className="type-body-sm text-[#566065] mt-1">
            สแกนหุ้น SET &amp; US ด้วย 6 โซน CDC ActionZone V3, State Machine, Wilder&apos;s RSI/ATR และ Corporate Action Guard
          </p>
        </div>

        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex h-10 items-center gap-2 rounded-full bg-[#0064E0] px-5 type-label-lg text-[#FFFFFF] hover:bg-[#0052B8] cursor-pointer ui-transition self-start md:self-auto"
        >
          <Plus className="h-4 w-4" strokeWidth={1.5} />
          <span>เพิ่มหุ้นใน Watchlist</span>
        </button>
      </div>

      {/* Main Scanner Card */}
      <div className="card-primary space-y-5">
        {/* Search & Market Segmented Control */}
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="relative w-full md:w-80">
            <Search
              className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[#566065]"
              strokeWidth={1.5}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหาชื่อหุ้น, ชื่อไทย หรือกลุ่มอุตสาหกรรม..."
              className="cobalt-search h-10 w-full pl-10 pr-4 type-body-md"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center rounded-full bg-[#F1F4F7] p-1">
              {(['ALL', 'SET', 'US'] as const).map((mkt) => (
                <button
                  key={mkt}
                  type="button"
                  onClick={() => setMarketFilter(mkt)}
                  className={`rounded-full px-4 py-1.5 type-label-md cursor-pointer ui-transition ${
                    marketFilter === mkt
                      ? 'bg-[#0064E0] text-[#FFFFFF]'
                      : 'text-[#0A1317] hover:text-[#0064E0]'
                  }`}
                >
                  {mkt === 'ALL' ? 'ทั้งหมด' : mkt}
                </button>
              ))}
            </div>

            <span className="rounded-full bg-[#EBF3FE] px-3 py-1 type-mono-sm text-[#004299]">
              {filtered.length} / {items.length} หุ้น
            </span>
          </div>
        </div>

        {/* State Machine Filter Chips */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="type-label-md text-[#566065] mr-1">State Machine:</span>
          {STATE_CHIPS.map((chip) => {
            const active = signalFilter === chip.value;
            return (
              <button
                key={chip.value}
                type="button"
                onClick={() => setSignalFilter(active ? 'ALL' : chip.value)}
                className={`rounded-full px-3.5 py-1.5 type-label-md cursor-pointer ui-transition ${
                  active
                    ? 'bg-[#0064E0] text-[#FFFFFF]'
                    : 'bg-[#F1F4F7] text-[#0A1317] hover:bg-[#E2E8F0]'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>

        {/* CDC 6-Zone Filter Chips */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="type-label-md text-[#566065] mr-1">โซน CDC:</span>
          <button
            type="button"
            onClick={() => setZoneFilter('ALL')}
            className={`rounded-full px-3.5 py-1.5 type-label-md cursor-pointer ui-transition ${
              zoneFilter === 'ALL'
                ? 'bg-[#0064E0] text-[#FFFFFF]'
                : 'bg-[#F1F4F7] text-[#0A1317] hover:bg-[#E2E8F0]'
            }`}
          >
            ทั้งหมด
          </button>
          {CDC_ZONE_ORDER.map((z: CDCZone) => {
            const meta = CDC_ZONES[z];
            const active = zoneFilter === z;
            return (
              <button
                key={z}
                type="button"
                onClick={() => setZoneFilter(active ? 'ALL' : z)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 type-label-md cursor-pointer ui-transition ${
                  active
                    ? 'bg-[#0064E0] text-[#FFFFFF]'
                    : 'bg-[#F1F4F7] text-[#0A1317] hover:bg-[#E2E8F0]'
                }`}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: active ? '#FFFFFF' : meta.solid }}
                />
                <span>{meta.nameEn}</span>
              </button>
            );
          })}
        </div>

        {/* Financial Table */}
        <div className="overflow-x-auto -mx-6 px-6">
          <table className="w-full min-w-[980px] border-collapse">
            <thead>
              <tr className="bg-[#F1F4F7] text-[#566065] type-label-md">
                <th className="rounded-l-2xl py-3 px-4 text-left font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('symbol')}
                    className="inline-flex items-center gap-1 hover:text-[#0A1317] cursor-pointer"
                  >
                    <span>หุ้น / Corporate Actions</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="py-3 px-4 text-right font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('lastRawClose')}
                    className="inline-flex items-center gap-1 hover:text-[#0A1317] cursor-pointer"
                  >
                    <span>ราคาปิด (Raw)</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="py-3 px-4 text-right font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('pctChange')}
                    className="inline-flex items-center gap-1 hover:text-[#0A1317] cursor-pointer"
                  >
                    <span>เปลี่ยนแปลง</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="py-3 px-4 text-left font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('cdcZone')}
                    className="inline-flex items-center gap-1 hover:text-[#0A1317] cursor-pointer"
                  >
                    <span>โซน CDC</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="py-3 px-4 text-left font-medium">State Machine</th>
                <th className="py-3 px-4 text-right font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('rsi14')}
                    className="inline-flex items-center gap-1 hover:text-[#0A1317] cursor-pointer"
                  >
                    <span>RSI(14)</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="py-3 px-4 text-right font-medium">
                  <button
                    type="button"
                    onClick={() => toggleSort('atr14')}
                    className="inline-flex items-center gap-1 hover:text-[#0A1317] cursor-pointer"
                  >
                    <span>ATR(14) / Stop</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="rounded-r-2xl py-3 px-4 text-right font-medium">แอ็กชัน</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center type-body-md text-[#566065]">
                    ไม่พบหุ้นที่ตรงกับเงื่อนไขการกรอง
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const isPos = s.pctChange >= 0;
                  const canPlanBuy =
                    !s.bearDivCaution &&
                    (s.activeSignal === 'BUY_SIGNAL' ||
                      s.activeSignal === 'FIRST_GREEN_BUY' ||
                      s.activeSignal === 'RE_ENTRY' ||
                      s.activeSignal === 'WATCHING_BULL_DIV' ||
                      s.cdcZone === 'BLUE');

                  return (
                    <tr
                      key={s.symbol}
                      className="border-b border-[#E2E8F0] bg-[#FFFFFF] hover:bg-[#F8FAFC] ui-transition"
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={`/stock/${encodeURIComponent(s.symbol)}`}
                            className="type-title-md text-[#0A1317] hover:text-[#0064E0] ui-transition"
                          >
                            {s.symbol}
                          </Link>
                          <MarketTag market={s.market} />
                          {s.corporateActionGuard.flaggedWithin14Days &&
                            s.corporateActionGuard.badgeText && (
                              <CorporateActionBadge
                                text={s.corporateActionGuard.badgeText}
                                isExDateToday={s.corporateActionGuard.isExDateToday}
                              />
                            )}
                        </div>
                        <p className="type-body-sm text-[#566065] truncate max-w-[240px]">
                          {s.thaiName}
                        </p>
                      </td>

                      <td className="py-3.5 px-4 text-right type-mono-md text-[#0A1317]">
                        {formatPrice(s.lastRawClose, s.currency)}
                      </td>

                      <td
                        className="py-3.5 px-4 text-right type-mono-md"
                        style={{ color: isPos ? '#166534' : '#991B1B' }}
                      >
                        {formatSignedPct(s.pctChange)}
                      </td>

                      <td className="py-3.5 px-4">
                        <ZoneBadge zone={s.cdcZone} />
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StateSignalPill signal={s.activeSignal} />
                          {s.bullDivMemory && s.memoryBarsRemaining > 0 && (
                            <span className="rounded-full bg-[#F1F4F7] px-2.5 py-0.5 type-mono-sm text-[#566065]">
                              TTL {s.memoryBarsRemaining}d
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-right type-mono-md text-[#0A1317]">
                        {formatNumber(s.rsi14, 1)}
                      </td>

                      <td className="py-3.5 px-4 text-right">
                        <div className="type-mono-md text-[#0A1317]">
                          {formatNumber(s.atr14, 2)}
                        </div>
                        <div className="type-mono-sm text-[#DC2626]">
                          {s.corporateActionGuard.suppressStopAlert ? (
                            <span className="text-[#004299]">Ex-Date Guard</span>
                          ) : (
                            <>
                              Stop {formatPrice(s.suggestedStopLoss, s.currency)} (T{' '}
                              {s.effectiveTickSize})
                            </>
                          )}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-2">
                          <Link
                            href={`/stock/${encodeURIComponent(s.symbol)}`}
                            className={`inline-flex h-9 items-center rounded-full px-4 type-label-md ui-transition ${
                              canPlanBuy
                                ? 'bg-[#0064E0] text-[#FFFFFF] hover:bg-[#0052B8]'
                                : 'border border-[#CBD5E1] bg-[#FFFFFF] text-[#0A1317] hover:bg-[#F1F4F7]'
                            }`}
                          >
                            {canPlanBuy ? 'วางแผนเข้าซื้อ' : 'ดูรายละเอียด'}
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Stock Flat Modal (28px radius, 1px hairline, NO heavy shadow or glassmorphism) */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0A1317]/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-watchlist-title"
        >
          <div className="w-full max-w-md rounded-[28px] border border-[#E2E8F0] bg-[#FFFFFF] p-6 space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-[#E2E8F0]">
              <div>
                <h2 id="add-watchlist-title" className="type-headline-md text-[#0A1317]">
                  เพิ่มหุ้นใน Watchlist
                </h2>
                <p className="type-body-sm text-[#566065]">
                  บันทึกลงตาราง <code className="type-mono-sm">watchlist_symbols</code>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[#F1F4F7] text-[#566065] hover:text-[#0A1317] cursor-pointer ui-transition"
                aria-label="ปิดหน้าต่าง"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <form onSubmit={handleAddSubmit} className="space-y-4">
              <div>
                <label className="block type-label-md text-[#566065] mb-1.5">ตลาด (Market)</label>
                <div className="inline-flex rounded-full bg-[#F1F4F7] p-1">
                  {(['SET', 'US'] as const).map((mkt) => (
                    <button
                      key={mkt}
                      type="button"
                      onClick={() => setNewMarket(mkt)}
                      className={`rounded-full px-5 py-1.5 type-label-lg cursor-pointer ui-transition ${
                        newMarket === mkt
                          ? 'bg-[#0064E0] text-[#FFFFFF]'
                          : 'text-[#0A1317]'
                      }`}
                    >
                      {mkt === 'SET' ? 'SET (หุ้นไทย)' : 'US (หุ้นสหรัฐฯ)'}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block type-label-md text-[#566065] mb-1.5">
                  ชื่อย่อหุ้น (Symbol) *
                </label>
                <input
                  type="text"
                  value={newSymbol}
                  onChange={(e) => setNewSymbol(e.target.value)}
                  placeholder={newMarket === 'SET' ? 'เช่น SCB, MINT, GULF' : 'เช่น GOOGL, PLTR, NFLX'}
                  className="cobalt-input h-11 w-full px-4 type-mono-md uppercase"
                  maxLength={12}
                  required
                  autoFocus
                />
              </div>

              <div>
                <label className="block type-label-md text-[#566065] mb-1.5">
                  ชื่อบริษัท (ไม่บังคับ)
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="ชื่อบริษัทภาษาไทยหรืออังกฤษ"
                  className="cobalt-input h-11 w-full px-4 type-body-md"
                />
              </div>

              <div>
                <label className="block type-label-md text-[#566065] mb-1.5">
                  กลุ่มอุตสาหกรรม (ไม่บังคับ)
                </label>
                <input
                  type="text"
                  value={newSector}
                  onChange={(e) => setNewSector(e.target.value)}
                  placeholder="เช่น Banking, Semiconductors"
                  className="cobalt-input h-11 w-full px-4 type-body-md"
                />
              </div>

              {formError && (
                <div className="rounded-[16px] bg-[#FEF2F2] px-4 py-2.5 type-body-sm text-[#991B1B]">
                  {formError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="inline-flex h-10 items-center rounded-full border border-[#CBD5E1] bg-[#FFFFFF] px-5 type-label-lg text-[#0A1317] hover:bg-[#F1F4F7] cursor-pointer ui-transition"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex h-10 items-center rounded-full bg-[#0064E0] px-5 type-label-lg text-[#FFFFFF] hover:bg-[#0052B8] disabled:opacity-50 cursor-pointer ui-transition"
                >
                  {submitting ? 'กำลังบันทึก...' : 'บันทึกเข้า Watchlist'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
