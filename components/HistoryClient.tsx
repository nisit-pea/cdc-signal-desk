'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import {
  MarketTag,
  StateSignalPill,
  ToggleSwitch,
  ZoneBadge,
} from '@/components/Badges';
import { formatNumber, formatPrice } from '@/lib/format';
import type { BuyTriggerMode, MarketCode, SignalLogRow, UserSettings } from '@/lib/types';

const LOG_SIGNAL_FILTERS = [
  { value: 'ALL', label: 'ทุกสัญญาณ' },
  { value: 'BUY_SIGNAL', label: 'Buy Signal' },
  { value: 'FIRST_GREEN_BUY', label: 'First Green' },
  { value: 'RE_ENTRY', label: 'Re-Entry' },
  { value: 'BEAR_CAUTION', label: 'Bear Caution' },
  { value: 'EXIT_SIGNAL', label: 'Exit Signal' },
];

export function HistoryClient({
  initialLogs,
  initialSettings,
  dataSource,
}: {
  initialLogs: SignalLogRow[];
  initialSettings: UserSettings;
  dataSource: 'postgres' | 'fallback';
}) {
  const [marketFilter, setMarketFilter] = useState<'ALL' | MarketCode>('ALL');
  const [signalFilter, setSignalFilter] = useState<string>('ALL');

  // Strategy Rules Form State (user_settings)
  const [buyTriggerMode, setBuyTriggerMode] = useState<BuyTriggerMode>(
    initialSettings.buyTriggerMode,
  );
  const [pivotLbL, setPivotLbL] = useState<number>(initialSettings.pivotLbL);
  const [pivotLbR, setPivotLbR] = useState<number>(initialSettings.pivotLbR);
  const [bullMemoryBars, setBullMemoryBars] = useState<number>(
    initialSettings.bullMemoryBars,
  );
  const [useRsiZoneFilter, setUseRsiZoneFilter] = useState<boolean>(
    initialSettings.useRsiZoneFilter,
  );
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);

  const filteredLogs = useMemo(() => {
    return initialLogs.filter((l) => {
      if (marketFilter !== 'ALL' && l.market !== marketFilter) return false;
      if (signalFilter !== 'ALL' && l.signalType !== signalFilter) return false;
      return true;
    });
  }, [initialLogs, marketFilter, signalFilter]);

  const handleSaveStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedOk(false);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          buyTriggerMode,
          pivotLbL,
          pivotLbR,
          bullMemoryBars,
          useRsiZoneFilter,
        }),
      });
      if (res.ok) setSavedOk(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2.5">
          <h1 className="type-headline-lg text-[var(--color-ink)]">
            History &amp; Strategy Rules
          </h1>
          <span className="rounded-full bg-[var(--color-surface-subtle)] px-3 py-0.5 type-label-md text-[var(--color-muted)]">
            {dataSource === 'postgres' ? 'PostgreSQL' : 'Fallback Preview'}
          </span>
        </div>
        <p className="type-body-sm text-[var(--color-muted)] mt-1">
          ตรวจสอบบันทึกสัญญาณย้อนหลัง (Paper Tracking) จาก{' '}
          <code className="type-mono-sm">signals_log</code> และปรับพารามิเตอร์กลยุทธ์ใน{' '}
          <code className="type-mono-sm">user_settings</code>
        </p>
      </div>

      {/* 2-Column Split (8 / 4) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left 8 cols: Signal Audit Log */}
        <section className="card-primary lg:col-span-8 space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="type-headline-md text-[var(--color-ink)]">
                Signal Audit Log (Paper Tracking)
              </h2>
              <p className="type-body-sm text-[var(--color-muted)]">
                บันทึกทุก State Transition แบบ Non-Repainting ({filteredLogs.length} รายการ)
              </p>
            </div>

            <div className="inline-flex rounded-full bg-[var(--color-surface-subtle)] p-1 self-start sm:self-auto">
              {(['ALL', 'SET', 'US'] as const).map((mkt) => (
                <button
                  key={mkt}
                  type="button"
                  onClick={() => setMarketFilter(mkt)}
                  className={`rounded-full px-3.5 py-1 type-label-md cursor-pointer ui-transition ${
                    marketFilter === mkt
                      ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                      : 'text-[var(--color-ink)]'
                  }`}
                >
                  {mkt === 'ALL' ? 'ทั้งหมด' : mkt}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {LOG_SIGNAL_FILTERS.map((f) => {
              const active = signalFilter === f.value;
              return (
                <button
                  key={f.value}
                  type="button"
                  onClick={() => setSignalFilter(active ? 'ALL' : f.value)}
                  className={`rounded-full px-3.5 py-1.5 type-label-md cursor-pointer ui-transition ${
                    active
                      ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                      : 'bg-[var(--color-surface-subtle)] text-[var(--color-ink)] hover:bg-[var(--color-surface-hover)]'
                  }`}
                >
                  {f.label}
                </button>
              );
            })}
          </div>

          <div className="overflow-x-auto -mx-6 px-6">
            <table className="w-full min-w-[760px] border-collapse">
              <thead>
                <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] type-label-md">
                  <th className="rounded-l-2xl py-3 px-4 text-left font-medium">วันที่</th>
                  <th className="py-3 px-4 text-left font-medium">หุ้น</th>
                  <th className="py-3 px-4 text-left font-medium">โซน CDC</th>
                  <th className="py-3 px-4 text-left font-medium">สัญญาณ</th>
                  <th className="py-3 px-4 text-right font-medium">ราคา Trigger</th>
                  <th className="py-3 px-4 text-right font-medium">Suggested Stop</th>
                  <th className="py-3 px-4 text-right font-medium">RSI(14)</th>
                  <th className="rounded-r-2xl py-3 px-4 text-left font-medium">หมายเหตุ</th>
                </tr>
              </thead>
              <tbody>
                {filteredLogs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center type-body-md text-[var(--color-muted)]">
                      ไม่พบประวัติสัญญาณที่ตรงกับตัวกรอง
                    </td>
                  </tr>
                ) : (
                  filteredLogs.map((log) => (
                    <tr
                      key={log.id}
                      className="border-b border-[var(--color-hairline)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)] ui-transition"
                    >
                      <td className="py-3.5 px-4 type-mono-sm text-[var(--color-muted)] whitespace-nowrap">
                        {log.tradeDate}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <Link
                            href={`/stock/${encodeURIComponent(log.symbol)}`}
                            className="type-title-md text-[var(--color-ink)] hover:text-[var(--color-primary)] ui-transition"
                          >
                            {log.symbol}
                          </Link>
                          <MarketTag market={log.market} />
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <ZoneBadge zone={log.cdcZone} compact />
                      </td>
                      <td className="py-3.5 px-4">
                        <StateSignalPill signal={log.signalType} />
                      </td>
                      <td className="py-3.5 px-4 text-right type-mono-md text-[var(--color-ink)]">
                        {formatPrice(log.triggerPrice, log.currency)}
                      </td>
                      <td className="py-3.5 px-4 text-right type-mono-md text-[var(--color-danger)]">
                        {log.suggestedStopLoss !== null
                          ? formatPrice(log.suggestedStopLoss, log.currency)
                          : '—'}
                      </td>
                      <td className="py-3.5 px-4 text-right type-mono-sm text-[var(--color-ink)]">
                        {formatNumber(log.rsi14, 1)}
                      </td>
                      <td className="py-3.5 px-4 type-body-sm text-[var(--color-muted)] max-w-[220px] truncate">
                        {log.notes}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right 4 cols: Strategy Rules Form (user_settings) — Strictly Web-Only */}
        <section className="card-primary lg:col-span-4 space-y-5 self-start">
          <div className="flex items-start justify-between gap-2 pb-4 border-b border-[var(--color-hairline)]">
            <div>
              <h2 className="type-headline-md text-[var(--color-ink)]">
                พารามิเตอร์กลยุทธ์
              </h2>
              <p className="type-body-sm text-[var(--color-muted)]">
                อัปเดตตาราง <code className="type-mono-sm">user_settings</code>
              </p>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-primary-tint)] px-3 py-1 type-label-md text-[var(--color-on-primary-tint)]">
              <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.5} />
              Zero-Drift
            </span>
          </div>

          <form onSubmit={handleSaveStrategy} className="space-y-4">
            {/* Buy Trigger Mode */}
            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-2">
                โหมดยืนยันสัญญาณซื้อ (Buy Trigger Mode)
              </label>
              <div className="grid grid-cols-1 gap-2">
                {(
                  [
                    {
                      value: 'CONSERVATIVE',
                      title: 'Conservative — First Green',
                      desc: 'รอแท่งเขียวแรกยืนยันแนวโน้มขาขึ้นก่อนเข้าซื้อ',
                    },
                    {
                      value: 'AGGRESSIVE',
                      title: 'Aggressive — Blue Pre-Buy',
                      desc: 'อนุญาตให้ Trigger เร็วในโซนน้ำเงินเมื่อมี Bull Div Memory',
                    },
                  ] as const
                ).map((opt) => {
                  const active = buyTriggerMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setBuyTriggerMode(opt.value);
                        setSavedOk(false);
                      }}
                      className={`rounded-[20px] border p-3.5 text-left cursor-pointer ui-transition ${
                        active
                          ? 'border-[var(--color-primary)] bg-[var(--color-primary-tint)]'
                          : 'border-[var(--color-hairline)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-subtle)]'
                      }`}
                    >
                      <div className="type-label-lg text-[var(--color-ink)]">{opt.title}</div>
                      <p className="type-body-sm text-[var(--color-muted)] mt-0.5">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* lbL / lbR */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                  Pivot Left (lbL)
                </label>
                <input
                  type="number"
                  min={2}
                  max={12}
                  value={pivotLbL}
                  onChange={(e) => {
                    setPivotLbL(Number(e.target.value) || 5);
                    setSavedOk(false);
                  }}
                  className="cobalt-input h-11 w-full px-4 type-mono-md"
                />
              </div>
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                  Pivot Right (lbR)
                </label>
                <input
                  type="number"
                  min={2}
                  max={10}
                  value={pivotLbR}
                  onChange={(e) => {
                    setPivotLbR(Number(e.target.value) || 5);
                    setSavedOk(false);
                  }}
                  className="cobalt-input h-11 w-full px-4 type-mono-md"
                />
              </div>
            </div>

            {/* bull_memory_bars */}
            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                อายุหน่วยความจำ Bull Div Memory (แท่งวัน)
              </label>
              <input
                type="number"
                min={3}
                max={60}
                value={bullMemoryBars}
                onChange={(e) => {
                  setBullMemoryBars(Number(e.target.value) || 15);
                  setSavedOk(false);
                }}
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
              <p className="type-body-sm text-[var(--color-muted)] mt-1">
                ล้างหน่วยความจำทันทีเมื่อหมดอายุหรือราคาหลุด{' '}
                <code className="type-mono-sm">pivot_low_price</code>
              </p>
            </div>

            {/* RSI Zone Filter */}
            <div className="rounded-[20px] bg-[var(--color-surface-subtle)] p-4 flex items-center justify-between gap-3">
              <div>
                <p className="type-label-lg text-[var(--color-ink)]">
                  RSI Zone Filter (&lt;50 / &gt;50)
                </p>
                <p className="type-body-sm text-[var(--color-muted)]">
                  รับ Bull Div เฉพาะ RSI &lt; 50 และ Bear Div เฉพาะ RSI &gt; 50
                </p>
              </div>
              <ToggleSwitch
                checked={useRsiZoneFilter}
                onChange={(v) => {
                  setUseRsiZoneFilter(v);
                  setSavedOk(false);
                }}
                ariaLabel="เปิดใช้งาน RSI Zone Filter"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[var(--color-primary)] px-5 type-label-lg text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 cursor-pointer ui-transition"
            >
              {savedOk ? (
                <>
                  <CheckCircle2 className="h-4 w-4" strokeWidth={1.5} />
                  <span>บันทึกพารามิเตอร์เรียบร้อย</span>
                </>
              ) : saving ? (
                <span>กำลังบันทึก...</span>
              ) : (
                <span>บันทึกกฎกลยุทธ์</span>
              )}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
