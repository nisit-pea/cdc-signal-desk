'use client';

import React, { useState } from 'react';
import { CheckCircle2, RotateCcw, ShieldCheck } from 'lucide-react';
import { ToggleSwitch } from '@/components/Badges';
import { formatCompactCurrency, formatCurrencyAmount } from '@/lib/format';
import type { UserSettings } from '@/lib/types';
import { DEFAULT_USER_SETTINGS } from '@/lib/zones';

export function RiskSettingsClient({
  initialSettings,
  dataSource,
}: {
  initialSettings: UserSettings;
  dataSource: 'postgres' | 'fallback';
}) {
  const [form, setForm] = useState<UserSettings>(initialSettings);
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);

  const update = <K extends keyof UserSettings>(key: K, value: UserSettings[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setSavedOk(false);
  };

  const totalCapitalThb = form.setCapitalThb + form.usCapitalUsd * form.usdThbRate;
  const maxRiskSetThb = (form.setCapitalThb * form.riskPerTradePct) / 100;
  const maxRiskUsUsd = (form.usCapitalUsd * form.riskPerTradePct) / 100;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedOk(false);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      if (res.ok) {
        const json = await res.json();
        if (json.settings) setForm(json.settings);
        setSavedOk(true);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    setForm({ ...DEFAULT_USER_SETTINGS });
    setSavedOk(false);
  };

  return (
    <form onSubmit={handleSave} className="space-y-8">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="type-headline-lg text-[#0A1317]">Risk Settings</h1>
            <span className="rounded-full bg-[#F1F4F7] px-3 py-0.5 type-label-md text-[#566065]">
              {dataSource === 'postgres' ? 'PostgreSQL' : 'Fallback Preview'}
            </span>
          </div>
          <p className="type-body-sm text-[#566065] mt-1">
            ตั้งค่าขนาดพอร์ต, ความเสี่ยงต่อไม้, ATR Multiplier, Corporate Action Guard และค่าธรรมเนียมในตาราง <code className="type-mono-sm">user_settings</code>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex h-10 items-center gap-2 rounded-full border border-[#CBD5E1] bg-[#FFFFFF] px-4 type-label-lg text-[#0A1317] hover:bg-[#F1F4F7] cursor-pointer ui-transition"
          >
            <RotateCcw className="h-4 w-4" strokeWidth={1.5} />
            <span>รีเซ็ตค่าเริ่มต้น</span>
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-[#0064E0] px-5 type-label-lg text-[#FFFFFF] hover:bg-[#0052B8] disabled:opacity-50 cursor-pointer ui-transition"
          >
            {savedOk ? (
              <>
                <CheckCircle2 className="h-4 w-4" strokeWidth={1.5} />
                <span>บันทึกแล้ว</span>
              </>
            ) : saving ? (
              <span>กำลังบันทึก...</span>
            ) : (
              <span>บันทึกการตั้งค่า</span>
            )}
          </button>
        </div>
      </div>

      {/* Hero Summary Strip (32px radius, Cobalt gradient, zero shadow) */}
      <section className="hero-gradient rounded-[32px] p-6 md:p-8">
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="type-label-md text-[#FFFFFF]/75">พอร์ตอ้างอิงรวม (THB Eq.)</p>
            <p className="type-display-lg text-[#FFFFFF] tabular-nums mt-1">
              {formatCompactCurrency(totalCapitalThb, 'THB')}
            </p>
            <p className="type-mono-sm text-[#FFFFFF]/75 mt-1">
              SET {formatCompactCurrency(form.setCapitalThb, 'THB')} + US{' '}
              {formatCompactCurrency(form.usCapitalUsd, 'USD')}
            </p>
          </div>

          <div>
            <p className="type-label-md text-[#FFFFFF]/75">ความเสี่ยงสูงสุด / ไม้ (1R)</p>
            <p className="type-display-lg text-[#FFFFFF] tabular-nums mt-1">
              {form.riskPerTradePct.toFixed(2)}%
            </p>
            <p className="type-mono-sm text-[#FFFFFF]/75 mt-1">
              {formatCurrencyAmount(maxRiskSetThb, 'THB')} ·{' '}
              {formatCurrencyAmount(maxRiskUsUsd, 'USD')}
            </p>
          </div>

          <div>
            <p className="type-label-md text-[#FFFFFF]/75">เพดานถือครองต่อหุ้น</p>
            <p className="type-display-lg text-[#FFFFFF] tabular-nums mt-1">
              {form.maxPositionPct.toFixed(0)}%
            </p>
            <p className="type-mono-sm text-[#FFFFFF]/75 mt-1">
              ATR Stop {form.atrStopMultiplier}× / Caution {form.atrCautionMultiplier}×
            </p>
          </div>

          <div>
            <p className="type-label-md text-[#FFFFFF]/75">อัตราแลกเปลี่ยนอ้างอิง</p>
            <p className="type-display-lg text-[#FFFFFF] tabular-nums mt-1">
              ฿{form.usdThbRate.toFixed(2)}
            </p>
            <p className="type-mono-sm text-[#FFFFFF]/75 mt-1">
              USD / THB · SET Tick 16 พ.ย. 2569
            </p>
          </div>
        </div>
      </section>

      {/* 6 + 6 Grid Form per DESIGN.md */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left 6 cols: Portfolio Capital & Position Sizing */}
        <section className="card-primary lg:col-span-6 space-y-5">
          <div className="pb-4 border-b border-[#E2E8F0]">
            <h2 className="type-headline-md text-[#0A1317]">
              พอร์ตอ้างอิงและกรอบความเสี่ยง (Portfolio &amp; ATR Risk)
            </h2>
            <p className="type-body-sm text-[#566065]">
              กำหนดขนาดพอร์ต SET/US, Risk % ต่อไม้, เพดานต่อหุ้น และตัวคูณ ATR Stop
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block type-label-md text-[#566065] mb-1.5">
                พอร์ต SET (THB)
              </label>
              <input
                type="number"
                min={0}
                step={50000}
                value={form.setCapitalThb}
                onChange={(e) => update('setCapitalThb', Math.max(0, Number(e.target.value) || 0))}
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>

            <div>
              <label className="block type-label-md text-[#566065] mb-1.5">
                พอร์ต US (USD)
              </label>
              <input
                type="number"
                min={0}
                step={2500}
                value={form.usCapitalUsd}
                onChange={(e) => update('usCapitalUsd', Math.max(0, Number(e.target.value) || 0))}
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>

            <div>
              <label className="block type-label-md text-[#566065] mb-1.5">
                อัตราแลกเปลี่ยน USD/THB
              </label>
              <input
                type="number"
                min={1}
                step={0.1}
                value={form.usdThbRate}
                onChange={(e) => update('usdThbRate', Math.max(1, Number(e.target.value) || 34.5))}
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <label className="block type-label-md text-[#566065] mb-1.5">
                Risk / ไม้ (%)
              </label>
              <input
                type="number"
                min={0.25}
                max={5}
                step={0.25}
                value={form.riskPerTradePct}
                onChange={(e) =>
                  update('riskPerTradePct', Math.max(0.25, Math.min(5, Number(e.target.value) || 1)))
                }
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>

            <div>
              <label className="block type-label-md text-[#566065] mb-1.5">
                Max Position (%)
              </label>
              <input
                type="number"
                min={5}
                max={100}
                step={5}
                value={form.maxPositionPct}
                onChange={(e) =>
                  update('maxPositionPct', Math.max(5, Math.min(100, Number(e.target.value) || 20)))
                }
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>

            <div>
              <label className="block type-label-md text-[#566065] mb-1.5">
                ATR Stop (×)
              </label>
              <input
                type="number"
                min={0.5}
                max={5}
                step={0.25}
                value={form.atrStopMultiplier}
                onChange={(e) =>
                  update('atrStopMultiplier', Math.max(0.5, Math.min(5, Number(e.target.value) || 2)))
                }
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>

            <div>
              <label className="block type-label-md text-[#566065] mb-1.5">
                Bear Caution (×)
              </label>
              <input
                type="number"
                min={0.5}
                max={4}
                step={0.25}
                value={form.atrCautionMultiplier}
                onChange={(e) =>
                  update(
                    'atrCautionMultiplier',
                    Math.max(0.5, Math.min(4, Number(e.target.value) || 1.25)),
                  )
                }
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>
          </div>

          <div className="rounded-[20px] bg-[#F1F4F7] p-4 flex items-center justify-between gap-4">
            <div>
              <p className="type-label-lg text-[#0A1317]">ปัดเศษ Board Lot หุ้นไทยอัตโนมัติ</p>
              <p className="type-body-sm text-[#566065]">
                SET &lt; ฿500 = 100 หุ้น · SET ≥ ฿500 = 50 หุ้น · หุ้นสหรัฐฯ US = 1 หุ้น
              </p>
            </div>
            <ToggleSwitch
              checked={form.roundSetLot}
              onChange={(v) => update('roundSetLot', v)}
              ariaLabel="ปัดเศษ Board Lot หุ้นไทยอัตโนมัติ"
            />
          </div>
        </section>

        {/* Right 6 cols: Fees, Corporate Action Guard & SET 16 Nov 2569 Tick Lock */}
        <section className="card-primary lg:col-span-6 space-y-5">
          <div className="pb-4 border-b border-[#E2E8F0]">
            <h2 className="type-headline-md text-[#0A1317]">
              ค่าธรรมเนียม, Corporate Action Guard &amp; เกณฑ์ Tick Size
            </h2>
            <p className="type-body-sm text-[#566065]">
              ใช้คำนวณต้นทุนไป-กลับและป้องกันสัญญาณ Stop Loss หลอกในวันขึ้นเครื่องหมาย XD/Split
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block type-label-md text-[#566065] mb-1.5">
                ค่าธรรมเนียม SET ต่อขา (%)
              </label>
              <input
                type="number"
                min={0}
                max={2}
                step={0.005}
                value={form.setCommissionPct}
                onChange={(e) =>
                  update('setCommissionPct', Math.max(0, Number(e.target.value) || 0))
                }
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
              <p className="type-body-sm text-[#566065] mt-1">
                คำนวณบวก VAT 7% อัตโนมัติทั้งขาซื้อและขาขาย
              </p>
            </div>

            <div>
              <label className="block type-label-md text-[#566065] mb-1.5">
                ค่าธรรมเนียม US ต่อขา (%)
              </label>
              <input
                type="number"
                min={0}
                max={2}
                step={0.01}
                value={form.usCommissionPct}
                onChange={(e) =>
                  update('usCommissionPct', Math.max(0, Number(e.target.value) || 0))
                }
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
              <p className="type-body-sm text-[#566065] mt-1">
                ใส่ 0.00 สำหรับโบรกเกอร์ US ค่าคอม 0%
              </p>
            </div>
          </div>

          <div className="rounded-[20px] bg-[#F1F4F7] p-4 flex items-center justify-between gap-4">
            <div>
              <p className="type-label-lg text-[#0A1317]">Corporate Action Guard (14 วัน)</p>
              <p className="type-body-sm text-[#566065]">
                ติดป้ายเตือน XD/Split ล่วงหน้า 14 วัน และระงับ Stop Loss alert หลอกในวัน Ex-Date
              </p>
            </div>
            <ToggleSwitch
              checked={form.corpActionGuardEnabled}
              onChange={(v) => update('corpActionGuardEnabled', v)}
              ariaLabel="เปิดใช้งาน Corporate Action Guard"
            />
          </div>

          {/* SET Tick Size Confirmation Badge Card (16 พ.ย. 2569) */}
          <div className="rounded-[24px] border border-[#E2E8F0] bg-[#EBF3FE] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[#004299]">
                <ShieldCheck className="h-4.5 w-4.5 shrink-0" strokeWidth={1.5} />
                <span className="type-label-lg font-medium">
                  ล็อกเกณฑ์ช่วงราคา SET Tick Size ใหม่ (มีผล 16 พ.ย. 2569)
                </span>
              </div>
              <span className="rounded-full bg-[#0064E0] px-3 py-0.5 type-label-md text-[#FFFFFF]">
                Active Lock
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 type-mono-sm text-[#0A1317]">
              <div className="rounded-full bg-[#FFFFFF] px-3 py-1.5 border border-[#E2E8F0]">
                5–&lt;10: <strong className="text-[#0064E0]">0.02</strong>
              </div>
              <div className="rounded-full bg-[#FFFFFF] px-3 py-1.5 border border-[#E2E8F0]">
                10–&lt;25: <strong className="text-[#0064E0]">0.05</strong>
              </div>
              <div className="rounded-full bg-[#FFFFFF] px-3 py-1.5 border border-[#E2E8F0]">
                25–&lt;50: <strong className="text-[#0064E0]">0.10</strong>
              </div>
              <div className="rounded-full bg-[#FFFFFF] px-3 py-1.5 border border-[#E2E8F0]">
                50–&lt;100: 0.25
              </div>
              <div className="rounded-full bg-[#FFFFFF] px-3 py-1.5 border border-[#E2E8F0]">
                100–&lt;200: 0.50
              </div>
              <div className="rounded-full bg-[#FFFFFF] px-3 py-1.5 border border-[#E2E8F0]">
                200–&lt;400: 1.00 / ≥400: 2.00
              </div>
            </div>
            <p className="type-body-sm text-[#004299]">
              ระบบปัดราคา Stop Loss ลงตาม Tick ที่ถูกต้องเสมอ (Integer Scaling) และล็อกตรงกับ <code className="type-mono-sm">engine/market_rules.py</code>
            </p>
          </div>
        </section>
      </div>
    </form>
  );
}
