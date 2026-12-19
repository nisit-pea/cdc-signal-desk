'use client';

import React, { useState } from 'react';
import { CheckCircle2, Moon, RotateCcw, ShieldCheck, Sun } from 'lucide-react';
import { ToggleSwitch } from '@/components/Badges';
import { useTheme } from '@/components/ThemeProvider';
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
  const { theme, mounted, setTheme } = useTheme();
  const activeTheme = mounted ? theme : 'light';

  const update = <K extends keyof UserSettings>(key: K, value: UserSettings[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setSavedOk(false);
  };

  const cryptoCapUsd = form.cryptoCapitalUsd ?? 4_780;
  const goldCapUsd = form.goldCapitalUsd ?? 19_460;
  const maxPortfolioRiskPct = form.maxPortfolioRiskPct ?? 6.0;
  const setRiskPct = form.setRiskPerTradePct ?? form.riskPerTradePct;
  const usRiskPct = form.usRiskPerTradePct ?? form.riskPerTradePct;
  const cryptoRiskPct = form.cryptoRiskPerTradePct ?? 0.5;
  const goldRiskPct = form.goldRiskPerTradePct ?? form.riskPerTradePct;
  const setAtrStop = form.setAtrStopMultiplier ?? 2.5;
  const usAtrStop = form.usAtrStopMultiplier ?? 2.5;
  const cryptoAtrStop = form.cryptoAtrStopMultiplier ?? form.atrStopMultiplier;
  const goldAtrStop = form.goldAtrStopMultiplier ?? form.atrStopMultiplier;
  const totalUsdCapital = form.usCapitalUsd + cryptoCapUsd + goldCapUsd;
  const totalCapitalThb = form.setCapitalThb + totalUsdCapital * form.usdThbRate;
  const setWeightPct = totalCapitalThb > 0 ? (form.setCapitalThb / totalCapitalThb) * 100 : 0;
  const usWeightPct = totalCapitalThb > 0 ? ((form.usCapitalUsd * form.usdThbRate) / totalCapitalThb) * 100 : 0;
  const cryptoWeightPct = totalCapitalThb > 0 ? ((cryptoCapUsd * form.usdThbRate) / totalCapitalThb) * 100 : 0;
  const goldWeightPct = totalCapitalThb > 0 ? ((goldCapUsd * form.usdThbRate) / totalCapitalThb) * 100 : 0;
  const maxRiskSetThb = (form.setCapitalThb * setRiskPct) / 100;
  const maxRiskUsUsd = (form.usCapitalUsd * usRiskPct) / 100;
  const maxRiskCryptoUsd = (cryptoCapUsd * cryptoRiskPct) / 100;
  const maxRiskGoldUsd = (goldCapUsd * goldRiskPct) / 100;

  const applyAllocationPreset = (preset: 'INVERSE_VOL' | 'DEFENSIVE_SAA' | 'CORE_SAA') => {
    if (preset === 'INVERSE_VOL') {
      setForm((prev) => ({
        ...prev,
        setCapitalThb: 566_000,
        usCapitalUsd: 18_350,
        cryptoCapitalUsd: 4_780,
        goldCapitalUsd: 19_460,
        riskPerTradePct: 1.0,
        setRiskPerTradePct: 1.0,
        usRiskPerTradePct: 1.0,
        cryptoRiskPerTradePct: 0.5,
        goldRiskPerTradePct: 1.0,
        setAtrStopMultiplier: 2.5,
        usAtrStopMultiplier: 2.5,
        cryptoAtrStopMultiplier: 2.0,
        goldAtrStopMultiplier: 2.0,
        maxPortfolioRiskPct: 6.0,
      }));
    } else if (preset === 'DEFENSIVE_SAA') {
      setForm((prev) => ({
        ...prev,
        setCapitalThb: 407_000,
        usCapitalUsd: 26_540,
        cryptoCapitalUsd: 5_900,
        goldCapitalUsd: 14_750,
      }));
    } else {
      setForm((prev) => ({
        ...prev,
        setCapitalThb: 407_000,
        usCapitalUsd: 29_500,
        cryptoCapitalUsd: 5_900,
        goldCapitalUsd: 11_800,
      }));
    }
    setSavedOk(false);
  };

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
    setForm({
      ...DEFAULT_USER_SETTINGS,
      setCapitalThb: 566_000,
      usCapitalUsd: 18_350,
      riskPerTradePct: 1.0,
      cryptoCapitalUsd: 4_780,
      cryptoCommissionPct: 0.25,
      goldCapitalUsd: 19_460,
      goldCommissionPct: 0.1,
      slippageBpsSet: 5,
      slippageBpsUs: 5,
      slippageBpsCrypto: 10,
      slippageBpsGold: 5,
      maxPortfolioRiskPct: 6.0,
      setRiskPerTradePct: 1.0,
      usRiskPerTradePct: 1.0,
      cryptoRiskPerTradePct: 0.5,
      goldRiskPerTradePct: 1.0,
      setAtrStopMultiplier: 2.5,
      usAtrStopMultiplier: 2.5,
      cryptoAtrStopMultiplier: 2.0,
      goldAtrStopMultiplier: 2.0,
    });
    setSavedOk(false);
  };

  return (
    <form onSubmit={handleSave} className="space-y-8">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="type-headline-lg text-[var(--color-ink)]">Risk Settings</h1>
            <span className="rounded-full bg-[var(--color-surface-subtle)] px-3 py-0.5 type-label-md text-[var(--color-muted)]">
              {dataSource === 'postgres' ? 'PostgreSQL' : 'Fallback Preview'}
            </span>
          </div>
          <p className="type-body-sm text-[var(--color-muted)] mt-1">
            ตั้งค่าขนาดพอร์ต, ความเสี่ยงต่อไม้, ATR Multiplier, Corporate Action Guard, ค่าธรรมเนียม และลักษณะหน้าจอ
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex h-10 items-center gap-2 rounded-full border border-[var(--color-outline)] bg-[var(--color-surface)] px-4 type-label-lg text-[var(--color-ink)] hover:bg-[var(--color-surface-subtle)] cursor-pointer ui-transition"
          >
            <RotateCcw className="h-4 w-4" strokeWidth={1.5} />
            <span>รีเซ็ตค่าเริ่มต้น</span>
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-[var(--color-primary)] px-5 type-label-lg text-[var(--color-on-primary)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50 cursor-pointer ui-transition"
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
            <p className="type-label-md text-white/75">พอร์ตอ้างอิงรวม (THB Eq.)</p>
            <p className="type-display-lg text-white tabular-nums mt-1">
              {formatCompactCurrency(totalCapitalThb, 'THB')}
            </p>
            <p className="type-mono-sm text-white/75 mt-1">
              SET {formatCompactCurrency(form.setCapitalThb, 'THB')} + USD{' '}
              {formatCompactCurrency(totalUsdCapital, 'USD')} (US/Crypto/Gold)
            </p>
          </div>

          <div>
            <p className="type-label-md text-white/75">ความเสี่ยง / ไม้ (SET·US·GOLD / CRYPTO)</p>
            <p className="type-display-lg text-white tabular-nums mt-1">
              {setRiskPct.toFixed(2)}% <span className="text-white/70 text-xl">/ {cryptoRiskPct.toFixed(2)}%</span>
            </p>
            <p className="type-mono-sm text-white/75 mt-1">
              {formatCurrencyAmount(maxRiskSetThb, 'THB')} · US {formatCurrencyAmount(maxRiskUsUsd, 'USD')} · BTC {formatCurrencyAmount(maxRiskCryptoUsd, 'USD')}
            </p>
          </div>

          <div>
            <p className="type-label-md text-white/75">เพดาน Heat / ถือครองต่อหุ้น</p>
            <p className="type-display-lg text-white tabular-nums mt-1">
              {maxPortfolioRiskPct.toFixed(1)}% <span className="text-white/70 text-xl">/ {form.maxPositionPct.toFixed(0)}%</span>
            </p>
            <p className="type-mono-sm text-white/75 mt-1">
              ATR {setAtrStop}/{usAtrStop}/{cryptoAtrStop}/{goldAtrStop}× · Caution {form.atrCautionMultiplier}×
            </p>
          </div>

          <div>
            <p className="type-label-md text-white/75">อัตราแลกเปลี่ยนอ้างอิง</p>
            <p className="type-display-lg text-white tabular-nums mt-1">
              ฿{form.usdThbRate.toFixed(2)}
            </p>
            <p className="type-mono-sm text-white/75 mt-1">
              USD / THB · SET Tick 16 พ.ย. 2569
            </p>
          </div>
        </div>
      </section>

      {/* Appearance Section (Synced with TopNav via useTheme) */}
      <section className="card-primary flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="type-headline-md text-[var(--color-ink)]">
            ลักษณะหน้าจอ (Appearance)
          </h2>
          <p className="type-body-sm text-[var(--color-muted)] mt-0.5">
            สลับธีม Cobalt Minimal UI ระหว่าง Light Mode และ Dark Mode (บันทึกอัตโนมัติในเบราว์เซอร์และซิงก์กับแถบนำทางด้านบน)
          </p>
        </div>

        <div className="inline-flex items-center rounded-full bg-[var(--color-surface-subtle)] p-1 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setTheme('light')}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 type-label-lg cursor-pointer ui-transition ${activeTheme === 'light'
              ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
              : 'text-[var(--color-ink)] hover:text-[var(--color-primary)]'
              }`}
          >
            <Sun className="h-4 w-4" strokeWidth={1.5} />
            <span>Light Mode</span>
          </button>
          <button
            type="button"
            onClick={() => setTheme('dark')}
            className={`inline-flex items-center gap-2 rounded-full px-4 py-2 type-label-lg cursor-pointer ui-transition ${activeTheme === 'dark'
              ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
              : 'text-[var(--color-ink)] hover:text-[var(--color-primary)]'
              }`}
          >
            <Moon className="h-4 w-4" strokeWidth={1.5} />
            <span>Dark Mode</span>
          </button>
        </div>
      </section>

      {/* 6 + 6 Grid Form per DESIGN.md */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left 6 cols: Portfolio Capital & Position Sizing */}
        <section className="card-primary lg:col-span-6 space-y-5">
          <div className="pb-4 border-b border-[var(--color-hairline)]">
            <h2 className="type-headline-md text-[var(--color-ink)]">
              พอร์ตอ้างอิงและกรอบความเสี่ยง (Portfolio &amp; ATR Risk)
            </h2>
            <p className="type-body-sm text-[var(--color-muted)]">
              กำหนดขนาดพอร์ตทั้ง 4 ตลาด (SET/US/CRYPTO/GOLD), Risk % ต่อไม้ และตัวคูณ ATR Stop
            </p>
          </div>

          {/* Phase 5.4 Allocation Presets */}
          <div className="rounded-[20px] bg-[var(--color-surface-subtle)] p-3.5 space-y-2">
            <p className="type-label-md text-[var(--color-muted)]">
              ชุดจัดสรรทุน 4 กระเป๋า (ฐานรวม ~2.035M THB)
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => applyAllocationPreset('INVERSE_VOL')}
                className="rounded-full border border-[var(--color-primary)] bg-[var(--color-primary-tint)] px-3 py-1.5 type-label-md text-[var(--color-on-primary-tint)] hover:opacity-90 cursor-pointer ui-transition"
              >
                Inverse-Vol 27.8/31.1/8.1/33%
              </button>
              <button
                type="button"
                onClick={() => applyAllocationPreset('DEFENSIVE_SAA')}
                className="rounded-full border border-[var(--color-hairline)] bg-[var(--color-surface)] px-3 py-1.5 type-label-md text-[var(--color-ink)] hover:border-[var(--color-outline)] cursor-pointer ui-transition"
              >
                Defensive SAA 20/45/10/25%
              </button>
              <button
                type="button"
                onClick={() => applyAllocationPreset('CORE_SAA')}
                className="rounded-full border border-[var(--color-hairline)] bg-[var(--color-surface)] px-3 py-1.5 type-label-md text-[var(--color-ink)] hover:border-[var(--color-outline)] cursor-pointer ui-transition"
              >
                Core SAA 20/50/10/20%
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                พอร์ต SET (THB) · <span className="text-[var(--color-primary)]">{setWeightPct.toFixed(1)}%</span>
              </label>
              <input
                type="number"
                min={0}
                step={10000}
                value={form.setCapitalThb}
                onChange={(e) => update('setCapitalThb', Math.max(0, Number(e.target.value) || 0))}
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>

            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                พอร์ต US (USD) · <span className="text-[var(--color-primary)]">{usWeightPct.toFixed(1)}%</span>
              </label>
              <input
                type="number"
                min={0}
                step={500}
                value={form.usCapitalUsd}
                onChange={(e) => update('usCapitalUsd', Math.max(0, Number(e.target.value) || 0))}
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>

            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                พอร์ต CRYPTO (USD) · <span className="text-[var(--color-primary)]">{cryptoWeightPct.toFixed(1)}%</span>
              </label>
              <input
                type="number"
                min={0}
                step={100}
                value={cryptoCapUsd}
                onChange={(e) => update('cryptoCapitalUsd', Math.max(0, Number(e.target.value) || 0))}
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>

            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                พอร์ต GOLD (USD) · <span className="text-[var(--color-primary)]">{goldWeightPct.toFixed(1)}%</span>
              </label>
              <input
                type="number"
                min={0}
                step={500}
                value={goldCapUsd}
                onChange={(e) => update('goldCapitalUsd', Math.max(0, Number(e.target.value) || 0))}
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                USD/THB Rate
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

            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                Max Portfolio Heat (%)
              </label>
              <input
                type="number"
                min={1}
                max={25}
                step={0.5}
                value={maxPortfolioRiskPct}
                onChange={(e) =>
                  update(
                    'maxPortfolioRiskPct',
                    Math.max(1, Math.min(25, Number(e.target.value) || 6.0)),
                  )
                }
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
            </div>

            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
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
          </div>

          {/* Per-Market Risk / Trade (%) */}
          <div className="space-y-2">
            <p className="type-label-md text-[var(--color-muted)]">
              Risk / ไม้ แยกรายตลาด (1R %)
            </p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1">SET (%)</label>
                <input
                  type="number"
                  min={0.1}
                  max={5}
                  step={0.25}
                  value={setRiskPct}
                  onChange={(e) => {
                    const v = Math.max(0.1, Math.min(5, Number(e.target.value) || 1));
                    update('setRiskPerTradePct', v);
                    update('riskPerTradePct', v);
                  }}
                  className="cobalt-input h-10 w-full px-3 type-mono-md"
                />
                <p className="type-mono-sm text-[var(--color-muted)] mt-1">
                  {formatCurrencyAmount(maxRiskSetThb, 'THB')}
                </p>
              </div>
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1">US (%)</label>
                <input
                  type="number"
                  min={0.1}
                  max={5}
                  step={0.25}
                  value={usRiskPct}
                  onChange={(e) =>
                    update('usRiskPerTradePct', Math.max(0.1, Math.min(5, Number(e.target.value) || 1)))
                  }
                  className="cobalt-input h-10 w-full px-3 type-mono-md"
                />
                <p className="type-mono-sm text-[var(--color-muted)] mt-1">
                  {formatCurrencyAmount(maxRiskUsUsd, 'USD')}
                </p>
              </div>
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1">CRYPTO (%)</label>
                <input
                  type="number"
                  min={0.1}
                  max={5}
                  step={0.25}
                  value={cryptoRiskPct}
                  onChange={(e) =>
                    update('cryptoRiskPerTradePct', Math.max(0.1, Math.min(5, Number(e.target.value) || 0.5)))
                  }
                  className="cobalt-input h-10 w-full px-3 type-mono-md"
                />
                <p className="type-mono-sm text-[var(--color-muted)] mt-1">
                  {formatCurrencyAmount(maxRiskCryptoUsd, 'USD')}
                </p>
              </div>
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1">GOLD (%)</label>
                <input
                  type="number"
                  min={0.1}
                  max={5}
                  step={0.25}
                  value={goldRiskPct}
                  onChange={(e) =>
                    update('goldRiskPerTradePct', Math.max(0.1, Math.min(5, Number(e.target.value) || 1)))
                  }
                  className="cobalt-input h-10 w-full px-3 type-mono-md"
                />
                <p className="type-mono-sm text-[var(--color-muted)] mt-1">
                  {formatCurrencyAmount(maxRiskGoldUsd, 'USD')}
                </p>
              </div>
            </div>
          </div>

          {/* Per-Market ATR Stop Multiplier (x) + Bear Caution */}
          <div className="space-y-2">
            <p className="type-label-md text-[var(--color-muted)]">
              ATR Stop Multiplier แยกรายตลาด (×) และ Bear Caution (×)
            </p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1">SET (×)</label>
                <input
                  type="number"
                  min={0.5}
                  max={5}
                  step={0.25}
                  value={setAtrStop}
                  onChange={(e) =>
                    update('setAtrStopMultiplier', Math.max(0.5, Math.min(5, Number(e.target.value) || 2.5)))
                  }
                  className="cobalt-input h-10 w-full px-3 type-mono-md"
                />
              </div>
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1">US (×)</label>
                <input
                  type="number"
                  min={0.5}
                  max={5}
                  step={0.25}
                  value={usAtrStop}
                  onChange={(e) =>
                    update('usAtrStopMultiplier', Math.max(0.5, Math.min(5, Number(e.target.value) || 2.5)))
                  }
                  className="cobalt-input h-10 w-full px-3 type-mono-md"
                />
              </div>
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1">CRYPTO (×)</label>
                <input
                  type="number"
                  min={0.5}
                  max={5}
                  step={0.25}
                  value={cryptoAtrStop}
                  onChange={(e) =>
                    update('cryptoAtrStopMultiplier', Math.max(0.5, Math.min(5, Number(e.target.value) || 2.0)))
                  }
                  className="cobalt-input h-10 w-full px-3 type-mono-md"
                />
              </div>
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1">GOLD (×)</label>
                <input
                  type="number"
                  min={0.5}
                  max={5}
                  step={0.25}
                  value={goldAtrStop}
                  onChange={(e) =>
                    update('goldAtrStopMultiplier', Math.max(0.5, Math.min(5, Number(e.target.value) || 2.0)))
                  }
                  className="cobalt-input h-10 w-full px-3 type-mono-md"
                />
              </div>
              <div>
                <label className="block type-label-md text-[var(--color-muted)] mb-1">Caution (×)</label>
                <input
                  type="number"
                  min={0.5}
                  max={4}
                  step={0.25}
                  value={form.atrCautionMultiplier}
                  onChange={(e) =>
                    update(
                      'atrCautionMultiplier',
                      Math.max(0.5, Math.min(4, Number(e.target.value) || 1.5)),
                    )
                  }
                  className="cobalt-input h-10 w-full px-3 type-mono-md"
                />
              </div>
            </div>
          </div>
          <p className="type-body-sm text-[var(--color-muted)] -mt-2">
            <strong>Max Portfolio Heat:</strong> เพดานความเสี่ยงเปิดรวมต่อกระเป๋า (ค่าแนะนำ 5%–6%) หากใกล้ชนเพดาน ระบบจะลดขนาดไม้ใหม่ให้พอดีกับ Heat คงเหลือ ส่วนไม้ที่ Trailing Stop ยกพ้นทุนแล้วนับความเสี่ยงเป็น 0%
          </p>

          <div className="rounded-[20px] bg-[var(--color-surface-subtle)] p-4 flex items-center justify-between gap-4">
            <div>
              <p className="type-label-lg text-[var(--color-ink)]">ปัดเศษ Board Lot หุ้นไทยอัตโนมัติ</p>
              <p className="type-body-sm text-[var(--color-muted)]">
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
          <div className="pb-4 border-b border-[var(--color-hairline)]">
            <h2 className="type-headline-md text-[var(--color-ink)]">
              ค่าธรรมเนียม, Corporate Action Guard &amp; เกณฑ์ Tick Size
            </h2>
            <p className="type-body-sm text-[var(--color-muted)]">
              ใช้คำนวณต้นทุนไป-กลับและป้องกันสัญญาณ Stop Loss หลอกในวันขึ้นเครื่องหมาย XD/Split
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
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
              <p className="type-body-sm text-[var(--color-muted)] mt-1">
                คำนวณบวก VAT 7% อัตโนมัติทั้งขาซื้อและขาขาย
              </p>
            </div>

            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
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
              <p className="type-body-sm text-[var(--color-muted)] mt-1">
                ใส่ 0.00 สำหรับโบรกเกอร์ US ค่าคอม 0%
              </p>
            </div>

            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                ค่าธรรมเนียม CRYPTO ต่อขา (%)
              </label>
              <input
                type="number"
                min={0}
                max={2}
                step={0.01}
                value={form.cryptoCommissionPct ?? 0.25}
                onChange={(e) =>
                  update('cryptoCommissionPct', Math.max(0, Number(e.target.value) || 0))
                }
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
              <p className="type-body-sm text-[var(--color-muted)] mt-1">
                ค่าเริ่มต้น 0.25% ต่อขา (เช่น Bitkub)
              </p>
            </div>

            <div>
              <label className="block type-label-md text-[var(--color-muted)] mb-1.5">
                ค่าธรรมเนียม GOLD ต่อขา (%)
              </label>
              <input
                type="number"
                min={0}
                max={2}
                step={0.01}
                value={form.goldCommissionPct ?? 0.1}
                onChange={(e) =>
                  update('goldCommissionPct', Math.max(0, Number(e.target.value) || 0))
                }
                className="cobalt-input h-11 w-full px-4 type-mono-md"
              />
              <p className="type-body-sm text-[var(--color-muted)] mt-1">
                ค่าเริ่มต้น 0.10% ต่อขา (GC=F · Step 0.01 oz)
              </p>
            </div>
          </div>

          <div className="rounded-[20px] bg-[var(--color-surface-subtle)] p-4 flex items-center justify-between gap-4">
            <div>
              <p className="type-label-lg text-[var(--color-ink)]">Corporate Action Guard (14 วัน)</p>
              <p className="type-body-sm text-[var(--color-muted)]">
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
          <div className="rounded-[24px] border border-[var(--color-hairline)] bg-[var(--color-primary-tint)] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[var(--color-on-primary-tint)]">
                <ShieldCheck className="h-4.5 w-4.5 shrink-0" strokeWidth={1.5} />
                <span className="type-label-lg font-medium">
                  ล็อกเกณฑ์ช่วงราคา SET Tick Size ใหม่ (มีผล 16 พ.ย. 2569)
                </span>
              </div>
              <span className="rounded-full bg-[var(--color-primary)] px-3 py-0.5 type-label-md text-[var(--color-on-primary)]">
                Active Lock
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 type-mono-sm text-[var(--color-ink)]">
              <div className="rounded-full bg-[var(--color-surface)] px-3 py-1.5 border border-[var(--color-hairline)]">
                5–&lt;10: <strong className="text-[var(--color-primary)]">0.02</strong>
              </div>
              <div className="rounded-full bg-[var(--color-surface)] px-3 py-1.5 border border-[var(--color-hairline)]">
                10–&lt;25: <strong className="text-[var(--color-primary)]">0.05</strong>
              </div>
              <div className="rounded-full bg-[var(--color-surface)] px-3 py-1.5 border border-[var(--color-hairline)]">
                25–&lt;50: <strong className="text-[var(--color-primary)]">0.10</strong>
              </div>
              <div className="rounded-full bg-[var(--color-surface)] px-3 py-1.5 border border-[var(--color-hairline)]">
                50–&lt;100: 0.25
              </div>
              <div className="rounded-full bg-[var(--color-surface)] px-3 py-1.5 border border-[var(--color-hairline)]">
                100–&lt;200: 0.50
              </div>
              <div className="rounded-full bg-[var(--color-surface)] px-3 py-1.5 border border-[var(--color-hairline)]">
                200–&lt;400: 1.00 / ≥400: 2.00
              </div>
            </div>
            <p className="type-body-sm text-[var(--color-on-primary-tint)]">
              ระบบปัดราคา Stop Loss ลงตาม Tick ที่ถูกต้องเสมอ (Integer Scaling) และล็อกตรงกับ{' '}
              <code className="type-mono-sm">engine/market_rules.py</code>
            </p>
          </div>
        </section>
      </div>
    </form>
  );
}