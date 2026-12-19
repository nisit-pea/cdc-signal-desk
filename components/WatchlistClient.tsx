'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowDownUp, Download, FileSpreadsheet, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { downloadCsv, downloadXlsx, todayStamp, type ExportCell } from '@/lib/export-utils';
import {
  CorporateActionBadge,
  MarketTag,
  StateSignalPill,
  ZoneBadge,
} from '@/components/Badges';
import { formatNumber, formatPrice, formatSignedPct } from '@/lib/format';
import type { CDCZone, MarketCode, WatchlistItemState, WatchlistMarket } from '@/lib/types';
import {
  CDC_ZONE_ORDER,
  CDC_ZONES,
  GATE_STATUS_META,
  REGIME_LABELS,
  getStageBadgeMeta,
} from '@/lib/zones';

const STATE_CHIPS = [
  { value: 'ALL', label: 'ทุกสถานะ' },
  { value: 'BUY_SIGNAL', label: 'Buy Signal' },
  { value: 'FIRST_GREEN_BUY', label: 'First Green' },
  { value: 'WATCHING_BULL_DIV', label: 'Watching Bull Div' },
  { value: 'RE_ENTRY', label: 'Re-Entry' },
  { value: 'BEAR_CAUTION', label: 'Bear Caution' },
  { value: 'EXIT_SIGNAL', label: 'Exit Signal' },
];

type SortKey = 'symbol' | 'lastRawClose' | 'pctChange' | 'cdcZone' | 'mansfieldRs' | 'rsi14' | 'atr14';

function formatAssetPrice(value: number, currency: 'THB' | 'USD', market: WatchlistMarket): string {
  if (market !== 'CRYPTO') return formatPrice(value, currency);
  if (!Number.isFinite(value) || value === 0) return '$0.00';
  const maxDigits = value >= 100 ? 2 : value >= 1 ? 4 : 8;
  return `$${value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDigits,
  })}`;
}

function formatAssetNumber(value: number, market: WatchlistMarket): string {
  if (market !== 'CRYPTO') return formatNumber(value, 2);
  if (!Number.isFinite(value) || value === 0) return '0.00';
  const maxDigits = value >= 100 ? 2 : value >= 1 ? 4 : 8;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDigits,
  });
}

function TonePill({
  label,
  title,
  cssTint,
  cssOnTint,
}: {
  label: string;
  title?: string;
  cssTint: string;
  cssOnTint: string;
}) {
  return (
    <span
      title={title}
      className="inline-flex items-center rounded-full px-2 py-0.5 type-mono-sm text-[11px] leading-tight whitespace-nowrap"
      style={{ backgroundColor: cssTint, color: cssOnTint }}
    >
      {label}
    </span>
  );
}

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
  const [sectorFilter, setSectorFilter] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sec = params.get('sector');
    const mkt = params.get('market')?.toUpperCase();
    if (sec && sec.trim()) {
      setSectorFilter(sec.trim());
    }
    if (mkt === 'SET' || mkt === 'US' || mkt === 'CRYPTO' || mkt === 'GOLD') {
      setMarketFilter(mkt);
    }
  }, []);
  const [sortKey, setSortKey] = useState<SortKey>('cdcZone');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  // Add Symbol Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [newSymbol, setNewSymbol] = useState('');
  const [newMarket, setNewMarket] = useState<MarketCode>('SET');
  const [newName, setNewName] = useState('');
  const [newSector, setNewSector] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const router = useRouter();
  const [deletingSymbol, setDeletingSymbol] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Edit Symbol Modal state
  const [editingItem, setEditingItem] = useState<WatchlistItemState | null>(null);
  const [editName, setEditName] = useState('');
  const [editThaiName, setEditThaiName] = useState('');
  const [editSector, setEditSector] = useState('');
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const existingSectors = useMemo(() => {
    return Array.from(
      new Set(
        items
          .map((s) => (s.sector || '').trim())
          .filter((sec) => sec.length > 0),
      ),
    ).sort((a, b) => a.localeCompare(b));
  }, [items]);

  const openEditModal = (item: WatchlistItemState) => {
    setEditingItem(item);
    setEditName(item.name || item.symbol);
    setEditThaiName(item.thaiName || item.name || item.symbol);
    setEditSector(item.sector || '');
    setEditError(null);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;
    setEditSubmitting(true);
    setEditError(null);
    try {
      const res = await fetch('/api/watchlist', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: editingItem.symbol,
          name: editName.trim(),
          thaiName: editThaiName.trim(),
          sector: editSector.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setEditError(json.error || `ไม่สามารถอัปเดต ${editingItem.symbol} ได้`);
      } else {
        if (Array.isArray(json.items)) setItems(json.items);
        router.refresh();
        setEditingItem(null);
      }
    } catch {
      setEditError('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleDelete = async (symbol: string) => {
    const confirmed = window.confirm(
      `ยืนยันลบ ${symbol} ออกจาก Watchlist?\n(ระบบจะปิดการติดตามชั่วคราว โดยยังเก็บประวัติกราฟและสัญญาณเดิมไว้)`,
    );
    if (!confirmed) return;

    setDeletingSymbol(symbol);
    setActionError(null);
    try {
      const res = await fetch(`/api/watchlist?symbol=${encodeURIComponent(symbol)}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (!res.ok) {
        setActionError(json.error || `ไม่สามารถลบ ${symbol} ได้`);
      } else {
        if (Array.isArray(json.items)) setItems(json.items);
        router.refresh();
      }
    } catch {
      setActionError('เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์');
    } finally {
      setDeletingSymbol(null);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items
      .filter((s) => {
        if (marketFilter !== 'ALL' && s.market !== marketFilter) return false;
        if (
          sectorFilter &&
          ((s.sector || 'General').trim() || 'General').toLowerCase() !==
          sectorFilter.toLowerCase()
        ) {
          return false;
        }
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
          case 'mansfieldRs':
            diff = (a.mansfieldRs ?? -999999) - (b.mansfieldRs ?? -999999);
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
  }, [items, marketFilter, sectorFilter, zoneFilter, signalFilter, search, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(key === 'symbol' || key === 'cdcZone' ? 'asc' : 'desc');
    }
  };

  const buildExportPayload = (): { headers: string[]; rows: ExportCell[][] } => ({
    headers: [
      'Symbol',
      'Name',
      'Market',
      'Sector',
      'Currency',
      'Trade Date',
      'Raw Close',
      'Change %',
      'CDC Zone',
      'Weekly Stage',
      'Regime',
      'Gate Status',
      'Mansfield RS (52W)',
      'RS Benchmark',
      'Active Signal',
      'RSI(14)',
      'ATR(14)',
      'Suggested Stop',
    ],
    rows: filtered.map((s) => [
      s.symbol,
      s.thaiName,
      s.market,
      s.sector,
      s.currency,
      s.lastTradeDate,
      s.lastRawClose,
      s.pctChange,
      s.cdcZone,
      s.weeklySubstage ? `S${s.weeklySubstage}` : '',
      s.regimeLabel ?? '',
      s.gateStatus ?? '',
      s.mansfieldRs ?? '',
      s.mansfieldRsBenchmark ?? '',
      s.activeSignal,
      s.rsi14,
      s.atr14,
      s.suggestedStopLoss,
    ]),
  });

  const handleExportCsv = () => {
    const { headers, rows } = buildExportPayload();
    downloadCsv(`cdc-watchlist-${todayStamp()}.csv`, headers, rows);
  };

  const handleExportXlsx = () => {
    const { headers, rows } = buildExportPayload();
    downloadXlsx(`cdc-watchlist-${todayStamp()}.xlsx`, [
      { name: 'Watchlist Scanner', headers, rows },
    ]);
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newSymbol.trim().toUpperCase();
    if (!clean) {
      setFormError('กรุณากรอกชื่อย่อสินทรัพย์ (Symbol)');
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
        setFormError(json.error || 'ไม่สามารถเพิ่มรายการได้');
      } else {
        if (Array.isArray(json.items)) setItems(json.items);
        router.refresh();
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
            <h1 className="type-headline-lg text-[var(--color-ink)]">
              Watchlist &amp; Multi-Asset Scanner
            </h1>
            <span className="rounded-full bg-[var(--color-surface-subtle)] px-3 py-0.5 type-label-md text-[var(--color-muted)]">
              {dataSource === 'postgres' ? 'PostgreSQL' : 'Fallback Preview'}
            </span>
          </div>
          <p className="type-body-sm text-[var(--color-muted)] mt-1">
            สแกน SET, US, CRYPTO &amp; GOLD ด้วย 6 โซน CDC ActionZone V3, Weekly Stage (EMA 30W), Regime Gate และ Corporate Action Guard
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filtered.length === 0}
            className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-4 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50 cursor-pointer ui-transition"
            title="ส่งออกตารางปัจจุบันเป็น CSV"
          >
            <Download className="h-4 w-4" strokeWidth={1.5} />
            <span>CSV</span>
          </button>
          <button
            type="button"
            onClick={handleExportXlsx}
            disabled={filtered.length === 0}
            className="inline-flex h-10 items-center gap-1.5 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-4 type-label-md text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50 cursor-pointer ui-transition"
            title="ส่งออกตารางปัจจุบันเป็น Excel (.xlsx)"
          >
            <FileSpreadsheet className="h-4 w-4" strokeWidth={1.5} />
            <span>Excel</span>
          </button>
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-[var(--color-primary)] px-5 type-label-lg text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] cursor-pointer ui-transition"
          >
            <Plus className="h-4 w-4" strokeWidth={1.5} />
            <span>เพิ่มใน Watchlist</span>
          </button>
        </div>
      </div>

      {/* Main Scanner Card */}
      <div className="card-primary space-y-5">
        {/* Search & Market Segmented Control */}
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="relative w-full md:w-80">
            <Search
              className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--color-muted)]"
              strokeWidth={1.5}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหาชื่อย่อ, ชื่อไทย หรือกลุ่ม..."
              className="cobalt-search h-10 w-full pl-10 pr-4 type-body-md"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center rounded-full bg-[var(--color-surface-subtle)] p-1">
              {(['ALL', 'SET', 'US', 'CRYPTO', 'GOLD'] as const).map((mkt) => (
                <button
                  key={mkt}
                  type="button"
                  onClick={() => setMarketFilter(mkt)}
                  className={`rounded-full px-3.5 py-1.5 type-label-md cursor-pointer ui-transition ${marketFilter === mkt
                    ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                    : 'text-[var(--color-ink)] hover:text-[var(--color-primary)]'
                    }`}
                >
                  {mkt === 'ALL' ? 'ทั้งหมด' : mkt}
                </button>
              ))}
            </div>

            {sectorFilter && (
              <button
                type="button"
                onClick={() => setSectorFilter(null)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-primary)] px-3 py-1 type-label-md text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] cursor-pointer ui-transition"
                title="ล้างตัวกรองกลุ่มอุตสาหกรรม"
              >
                <span>กลุ่ม: {sectorFilter}</span>
                <X className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            )}

            <span className="rounded-full bg-[var(--color-primary-tint)] px-3 py-1 type-mono-sm text-[var(--color-on-primary-tint)]">
              {filtered.length} / {items.length} รายการ
            </span>
          </div>
        </div>

        {/* State Machine Filter Chips */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="type-label-md text-[var(--color-muted)] mr-1">State Machine:</span>
          {STATE_CHIPS.map((chip) => {
            const active = signalFilter === chip.value;
            return (
              <button
                key={chip.value}
                type="button"
                onClick={() => setSignalFilter(active ? 'ALL' : chip.value)}
                className={`rounded-full px-3.5 py-1.5 type-label-md cursor-pointer ui-transition ${active
                  ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                  : 'bg-[var(--color-surface-subtle)] text-[var(--color-ink)] hover:bg-[var(--color-surface-hover)]'
                  }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>

        {/* CDC 6-Zone Filter Chips */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="type-label-md text-[var(--color-muted)] mr-1">โซน CDC:</span>
          <button
            type="button"
            onClick={() => setZoneFilter('ALL')}
            className={`rounded-full px-3.5 py-1.5 type-label-md cursor-pointer ui-transition ${zoneFilter === 'ALL'
              ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
              : 'bg-[var(--color-surface-subtle)] text-[var(--color-ink)] hover:bg-[var(--color-surface-hover)]'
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
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 type-label-md cursor-pointer ui-transition ${active
                  ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                  : 'bg-[var(--color-surface-subtle)] text-[var(--color-ink)] hover:bg-[var(--color-surface-hover)]'
                  }`}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{
                    backgroundColor: active ? 'var(--color-on-primary)' : meta.cssSolid,
                  }}
                />
                <span>{meta.nameEn}</span>
              </button>
            );
          })}
        </div>

        {/* Financial Table */}
        {actionError && (
          <div className="flex items-center justify-between rounded-[16px] bg-[var(--zone-red-tint)] px-4 py-2.5 type-body-sm text-[var(--zone-red-on-tint)]">
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="ml-3 hover:opacity-80 cursor-pointer"
              aria-label="ปิดข้อความแจ้งเตือน"
            >
              <X className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>
        )}
        <div className="overflow-x-auto -mx-6 px-6">
          <table className="w-full min-w-[960px] border-collapse">
            <thead>
              <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                <th className="rounded-l-2xl py-2.5 pl-3 pr-2 text-left font-medium whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('symbol')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-ink)] cursor-pointer"
                  >
                    <span>สินทรัพย์</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="py-2.5 px-2 text-right font-medium whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('lastRawClose')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-ink)] cursor-pointer"
                  >
                    <span>ราคาปิด</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="py-2.5 px-2 text-right font-medium whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('pctChange')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-ink)] cursor-pointer"
                  >
                    <span>เปลี่ยน %</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="py-2.5 px-2 text-left font-medium whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('cdcZone')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-ink)] cursor-pointer"
                  >
                    <span>โซน CDC</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="py-2.5 px-2 text-left font-medium whitespace-nowrap">Stage / Gate</th>
                <th className="py-2.5 px-2 text-right font-medium whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('mansfieldRs')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-ink)] cursor-pointer"
                  >
                    <span>RS</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="py-2.5 px-2 text-left font-medium whitespace-nowrap">สัญญาณ</th>
                <th className="py-2.5 px-2 text-right font-medium whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('rsi14')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-ink)] cursor-pointer"
                  >
                    <span>RSI</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="py-2.5 px-2 text-right font-medium whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => toggleSort('atr14')}
                    className="inline-flex items-center gap-1 hover:text-[var(--color-ink)] cursor-pointer"
                  >
                    <span>ATR / Stop</span>
                    <ArrowDownUp className="h-3 w-3" strokeWidth={1.5} />
                  </button>
                </th>
                <th className="rounded-r-2xl py-2.5 pl-2 pr-3 text-right font-medium whitespace-nowrap">แอ็กชัน</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center type-body-md text-[var(--color-muted)]">
                    ไม่พบรายการที่ตรงกับเงื่อนไขการกรอง
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const isPos = s.pctChange >= 0;
                  const stageMeta = getStageBadgeMeta(s.weeklyStage, s.weeklySubstage);
                  const regimeMeta = s.regimeLabel ? REGIME_LABELS[s.regimeLabel] : null;
                  const gateMeta = s.gateStatus ? GATE_STATUS_META[s.gateStatus] : null;
                  const gateAllows = !s.gateStatus || s.gateStatus === 'PASS';
                  const canPlanBuy =
                    !s.bearDivCaution &&
                    gateAllows &&
                    (s.activeSignal === 'BUY_SIGNAL' ||
                      s.activeSignal === 'FIRST_GREEN_BUY' ||
                      s.activeSignal === 'RE_ENTRY' ||
                      s.activeSignal === 'WATCHING_BULL_DIV' ||
                      s.cdcZone === 'BLUE');

                  return (
                    <tr
                      key={s.symbol}
                      className="border-b border-[var(--color-hairline)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] ui-transition"
                    >
                      <td className="py-2.5 pl-3 pr-2">
                        <div className="flex flex-wrap items-center gap-1">
                          <Link
                            href={`/stock/${encodeURIComponent(s.symbol)}`}
                            className="type-title-md text-[var(--color-ink)] hover:text-[var(--color-primary)] whitespace-nowrap ui-transition"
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
                        <p
                          title={s.thaiName}
                          className="type-body-sm text-[var(--color-muted)] truncate max-w-[165px] xl:max-w-[195px]"
                        >
                          {s.thaiName}
                        </p>
                      </td>

                      <td className="py-2.5 px-2 text-right type-mono-md tabular-nums whitespace-nowrap text-[var(--color-ink)]">
                        {formatAssetPrice(s.lastRawClose, s.currency, s.market)}
                      </td>

                      <td
                        className="py-2.5 px-2 text-right type-mono-md tabular-nums whitespace-nowrap"
                        style={{
                          color: isPos ? 'var(--color-positive)' : 'var(--color-negative)',
                        }}
                      >
                        {formatSignedPct(s.pctChange)}
                      </td>

                      <td className="py-2.5 px-2 whitespace-nowrap">
                        <ZoneBadge zone={s.cdcZone} />
                      </td>

                      <td className="py-2.5 px-2">
                        {stageMeta || regimeMeta || gateMeta ? (
                          <div className="flex flex-wrap items-center gap-1">
                            {stageMeta && (
                              <TonePill
                                label={stageMeta.label}
                                title={stageMeta.labelTh}
                                cssTint={stageMeta.cssTint}
                                cssOnTint={stageMeta.cssOnTint}
                              />
                            )}
                            {regimeMeta && (
                              <TonePill
                                label={regimeMeta.label}
                                title={`${regimeMeta.labelTh}${s.chop14 != null ? ` · CHOP ${s.chop14.toFixed(1)}` : ''}${s.er20 != null ? ` · ER ${s.er20.toFixed(2)}` : ''}`}
                                cssTint={regimeMeta.cssTint}
                                cssOnTint={regimeMeta.cssOnTint}
                              />
                            )}
                            {gateMeta && (
                              <TonePill
                                label={gateMeta.label}
                                title={gateMeta.labelTh}
                                cssTint={gateMeta.cssTint}
                                cssOnTint={gateMeta.cssOnTint}
                              />
                            )}
                          </div>
                        ) : (
                          <span className="type-mono-sm text-[var(--color-muted)] whitespace-nowrap">รอซิงก์</span>
                        )}
                      </td>

                      <td className="py-2.5 px-2 text-right whitespace-nowrap">
                        {s.mansfieldRs != null ? (
                          <span
                            title={`Mansfield RS (52W) เทียบ ${s.mansfieldRsBenchmark ?? 'Benchmark'}`}
                            className="inline-flex items-center rounded-full px-2 py-0.5 type-mono-sm tabular-nums whitespace-nowrap"
                            style={{
                              backgroundColor:
                                s.mansfieldRs >= 0
                                  ? 'var(--zone-green-tint)'
                                  : 'var(--zone-red-tint)',
                              color:
                                s.mansfieldRs >= 0
                                  ? 'var(--zone-green-on-tint)'
                                  : 'var(--zone-red-on-tint)',
                            }}
                          >
                            {s.mansfieldRs >= 0 ? '+' : ''}
                            {s.mansfieldRs.toFixed(1)}
                          </span>
                        ) : (
                          <span className="type-mono-sm text-[var(--color-muted)]">—</span>
                        )}
                      </td>

                      <td className="py-2.5 px-2">
                        <div className="flex flex-wrap items-center gap-1">
                          <StateSignalPill signal={s.activeSignal} />
                          {s.bullDivMemory && s.memoryBarsRemaining > 0 && (
                            <span className="rounded-full bg-[var(--color-surface-subtle)] px-2 py-0.5 type-mono-sm whitespace-nowrap text-[var(--color-muted)]">
                              TTL {s.memoryBarsRemaining}d
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-2 text-right type-mono-md tabular-nums whitespace-nowrap text-[var(--color-ink)]">
                        {formatNumber(s.rsi14, 1)}
                      </td>

                      <td className="py-2.5 px-2 text-right whitespace-nowrap">
                        <div className="type-mono-md tabular-nums text-[var(--color-ink)]">
                          {formatAssetNumber(s.atr14, s.market)}
                        </div>
                        <div className="type-mono-sm tabular-nums text-[var(--color-danger)]">
                          {s.corporateActionGuard.suppressStopAlert ? (
                            <span className="text-[var(--color-on-primary-tint)]">
                              Ex-Date Guard
                            </span>
                          ) : (
                            <>
                              Stop {formatAssetPrice(s.suggestedStopLoss, s.currency, s.market)}
                            </>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 pl-2 pr-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <Link
                            href={`/stock/${encodeURIComponent(s.symbol)}`}
                            title={canPlanBuy ? 'วางแผนเข้าซื้อ' : 'ดูกราฟและรายละเอียดเจาะลึก'}
                            className={`inline-flex h-8 items-center rounded-full px-2.5 type-label-md whitespace-nowrap ui-transition ${canPlanBuy
                              ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)]'
                              : 'border border-[var(--color-outline)] bg-[var(--color-surface)] text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)]'
                              }`}
                          >
                            {canPlanBuy ? 'เข้าซื้อ' : 'เจาะลึก'}
                          </Link>
                          <button
                            type="button"
                            onClick={() => openEditModal(s)}
                            title={`แก้ไขรายละเอียด ${s.symbol}`}
                            aria-label={`แก้ไขรายละเอียด ${s.symbol}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] text-[var(--color-muted)] hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] cursor-pointer ui-transition"
                          >
                            <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(s.symbol)}
                            disabled={deletingSymbol === s.symbol}
                            title={`ลบ ${s.symbol} ออกจาก Watchlist`}
                            aria-label={`ลบ ${s.symbol} ออกจาก Watchlist`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] text-[var(--color-muted)] hover:border-[var(--color-danger)] hover:text-[var(--color-danger)] disabled:opacity-50 cursor-pointer ui-transition"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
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

      {/* Edit Symbol Details Flat Modal (28px radius, 1px hairline, NO shadow/glassmorphism) */}
      {editingItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-watchlist-title"
        >
          <div className="w-full max-w-md rounded-[28px] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-6 space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--color-hairline)]">
              <div>
                <div className="flex items-center gap-2">
                  <h2 id="edit-watchlist-title" className="type-headline-md text-[var(--color-ink)]">
                    แก้ไขรายละเอียด {editingItem.symbol}
                  </h2>
                  <MarketTag market={editingItem.market} />
                </div>
                <p className="type-body-sm text-[var(--color-muted)] mt-0.5">
                  อัปเดตชื่อและกลุ่มใน <code className="type-mono-sm">watchlist_symbols</code> (ซิงก์ Sector Heatmap อัตโนมัติ)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:text-[var(--color-ink)] cursor-pointer ui-transition"
                aria-label="ปิดหน้าต่าง"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <form onSubmit={handleEditSubmit} className="space-y-4">
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                  ชื่อภาษาอังกฤษ (English Name)
                </label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="เช่น Advanced Info Service, NVIDIA Corp."
                  className="cobalt-input h-11 w-full px-4 type-body-md"
                  autoFocus
                />
              </div>

              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                  ชื่อภาษาไทย / ชื่อแสดงผล (Thai Name)
                </label>
                <input
                  type="text"
                  value={editThaiName}
                  onChange={(e) => setEditThaiName(e.target.value)}
                  placeholder="เช่น แอดวานซ์ อินโฟร์ เซอร์วิส, ทองคำโลก (COMEX Gold)"
                  className="cobalt-input h-11 w-full px-4 type-body-md"
                />
              </div>

              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                  กลุ่มอุตสาหกรรม / หมวดหมู่ (Sector)
                </label>
                <input
                  type="text"
                  list="watchlist-sector-options"
                  value={editSector}
                  onChange={(e) => setEditSector(e.target.value)}
                  placeholder="เลือกจากกลุ่มเดิม หรือพิมพ์ชื่อกลุ่มใหม่..."
                  className="cobalt-input h-11 w-full px-4 type-body-md"
                />
                <datalist id="watchlist-sector-options">
                  {existingSectors.map((sec) => (
                    <option key={sec} value={sec} />
                  ))}
                </datalist>

                {existingSectors.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {existingSectors.map((sec) => {
                      const selected = editSector.trim().toLowerCase() === sec.toLowerCase();
                      return (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => setEditSector(sec)}
                          className={`rounded-full px-2.5 py-1 type-label-md cursor-pointer ui-transition ${selected
                            ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                            : 'bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-ink)]'
                            }`}
                        >
                          {sec}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {editError && (
                <div className="rounded-[16px] bg-[var(--zone-red-tint)] px-4 py-2.5 type-body-sm text-[var(--zone-red-on-tint)]">
                  {editError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingItem(null)}
                  className="inline-flex h-10 items-center rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-5 type-label-lg text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] cursor-pointer ui-transition"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={editSubmitting}
                  className="inline-flex h-10 items-center rounded-full bg-[var(--color-primary)] px-5 type-label-lg text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 cursor-pointer ui-transition"
                >
                  {editSubmitting ? 'กำลังบันทึก...' : 'บันทึกการแก้ไข'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Symbol Flat Modal (28px radius, 1px hairline, NO shadow/glassmorphism) */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-watchlist-title"
        >
          <div className="w-full max-w-md rounded-[28px] border border-[var(--color-hairline)] bg-[var(--color-surface)] p-6 space-y-5">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--color-hairline)]">
              <div>
                <h2 id="add-watchlist-title" className="type-headline-md text-[var(--color-ink)]">
                  เพิ่มใน Watchlist
                </h2>
                <p className="type-body-sm text-[var(--color-muted)]">
                  บันทึกลงตาราง <code className="type-mono-sm">watchlist_symbols</code>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--color-surface-subtle)] text-[var(--color-muted)] hover:text-[var(--color-ink)] cursor-pointer ui-transition"
                aria-label="ปิดหน้าต่าง"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <form onSubmit={handleAddSubmit} className="space-y-4">
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                  ตลาด (Market)
                </label>
                <div className="inline-flex flex-wrap rounded-full bg-[var(--color-surface-subtle)] p-1">
                  {(
                    [
                      { key: 'SET', label: 'SET (ไทย)' },
                      { key: 'US', label: 'US (สหรัฐฯ)' },
                      { key: 'CRYPTO', label: 'CRYPTO' },
                      { key: 'GOLD', label: 'GOLD (ทองคำ)' },
                    ] as const
                  ).map((mkt) => (
                    <button
                      key={mkt.key}
                      type="button"
                      onClick={() => setNewMarket(mkt.key)}
                      className={`rounded-full px-4 py-1.5 type-label-md cursor-pointer ui-transition ${newMarket === mkt.key
                        ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                        : 'text-[var(--color-ink)]'
                        }`}
                    >
                      {mkt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                  ชื่อย่อสินทรัพย์ (Symbol) *
                </label>
                <input
                  type="text"
                  value={newSymbol}
                  onChange={(e) => setNewSymbol(e.target.value)}
                  placeholder={
                    newMarket === 'SET'
                      ? 'เช่น SCB.BK, MINT.BK, GULF.BK'
                      : newMarket === 'CRYPTO'
                        ? 'เช่น BTC-USD, ETH-USD, SOL-USD'
                        : newMarket === 'GOLD'
                          ? 'เช่น GC=F, MGC=F'
                          : 'เช่น GOOGL, PLTR, NFLX'
                  }
                  className="cobalt-input h-11 w-full px-4 type-mono-md uppercase"
                  maxLength={16}
                  required
                  autoFocus
                />
                {newMarket === 'SET' && (
                  <p className="type-body-sm text-[var(--color-muted)] mt-1">
                    พิมพ์แค่ชื่อย่อได้ เช่น SCB ระบบจะเติม .BK ให้อัตโนมัติ
                  </p>
                )}
              </div>

              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                  ชื่อ (ไม่บังคับ)
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="ชื่อบริษัทหรือเหรียญภาษาไทย/อังกฤษ"
                  className="cobalt-input h-11 w-full px-4 type-body-md"
                />
              </div>

              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                  กลุ่มอุตสาหกรรม / หมวดหมู่ (ไม่บังคับ)
                </label>
                <input
                  type="text"
                  value={newSector}
                  onChange={(e) => setNewSector(e.target.value)}
                  placeholder={
                    newMarket === 'CRYPTO'
                      ? 'เช่น Layer 1, DeFi'
                      : newMarket === 'GOLD'
                        ? 'เช่น Gold & Commodities'
                        : 'เช่น Banking, Semiconductors'
                  }
                  className="cobalt-input h-11 w-full px-4 type-body-md"
                />
              </div>

              {formError && (
                <div className="rounded-[16px] bg-[var(--zone-red-tint)] px-4 py-2.5 type-body-sm text-[var(--zone-red-on-tint)]">
                  {formError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="inline-flex h-10 items-center rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-5 type-label-lg text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] cursor-pointer ui-transition"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex h-10 items-center rounded-full bg-[var(--color-primary)] px-5 type-label-lg text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 cursor-pointer ui-transition"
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