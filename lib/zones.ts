import type { CDCZone, UserSettings } from './types';

export interface ZoneMeta {
  key: CDCZone;
  nameEn: string;
  nameTh: string;
  meaningEn: string;
  meaningTh: string;
  // Light Mode Solid & Tint/On-Tint
  solid: string;
  onSolid: string;
  tint: string;
  onTint: string;
  // Dark Mode Solid & Tint/On-Tint (DESIGN.md Section 2)
  darkSolid: string;
  darkOnSolid: string;
  darkTint: string;
  darkOnTint: string;
  // CSS Custom Property references (auto-switch with `.dark` on <html>)
  cssSolid: string;
  cssOnSolid: string;
  cssTint: string;
  cssOnTint: string;
  order: number;
}

export const CDC_ZONES: Record<CDCZone, ZoneMeta> = {
  GREEN: {
    key: 'GREEN',
    nameEn: 'Green',
    nameTh: 'โซนเขียว',
    meaningEn: 'Strong uptrend / Buy Signal (First Green)',
    meaningTh: 'ขาขึ้นแข็งแกร่ง / สัญญาณซื้อ (First Green)',
    solid: '#31A24C',
    onSolid: '#0A1317',
    tint: '#EAF7ED',
    onTint: '#166534',
    darkSolid: '#31A24C',
    darkOnSolid: '#0A1317',
    darkTint: '#0F291A',
    darkOnTint: '#6EE787',
    cssSolid: 'var(--zone-green-solid)',
    cssOnSolid: 'var(--zone-green-on-solid)',
    cssTint: 'var(--zone-green-tint)',
    cssOnTint: 'var(--zone-green-on-tint)',
    order: 1,
  },
  YELLOW: {
    key: 'YELLOW',
    nameEn: 'Yellow',
    nameTh: 'โซนเหลือง',
    meaningEn: 'Short-term pullback / Hidden Bull Dip',
    meaningTh: 'พักตัวระยะสั้น / ย่อตัวในขาขึ้น',
    solid: '#EAB308',
    onSolid: '#0A1317',
    tint: '#FEF9C3',
    onTint: '#854D0E',
    darkSolid: '#EAB308',
    darkOnSolid: '#0A1317',
    darkTint: '#2D2408',
    darkOnTint: '#FDE047',
    cssSolid: 'var(--zone-yellow-solid)',
    cssOnSolid: 'var(--zone-yellow-on-solid)',
    cssTint: 'var(--zone-yellow-tint)',
    cssOnTint: 'var(--zone-yellow-on-tint)',
    order: 2,
  },
  ORANGE: {
    key: 'ORANGE',
    nameEn: 'Orange',
    nameTh: 'โซนส้ม',
    meaningEn: 'Deep pullback / Bear Div Caution',
    meaningTh: 'พักตัวลึก / เฝ้าระวัง Bear Div',
    solid: '#F97316',
    onSolid: '#0A1317',
    tint: '#FFF7ED',
    onTint: '#9A3412',
    darkSolid: '#F97316',
    darkOnSolid: '#0A1317',
    darkTint: '#2E180A',
    darkOnTint: '#FDBA74',
    cssSolid: 'var(--zone-orange-solid)',
    cssOnSolid: 'var(--zone-orange-on-solid)',
    cssTint: 'var(--zone-orange-tint)',
    cssOnTint: 'var(--zone-orange-on-tint)',
    order: 3,
  },
  RED: {
    key: 'RED',
    nameEn: 'Red',
    nameTh: 'โซนแดง',
    meaningEn: 'Downtrend / Exit Signal (First Red)',
    meaningTh: 'ขาลงเต็มตัว / สัญญาณออก (First Red)',
    solid: '#DC2626',
    onSolid: '#FFFFFF',
    tint: '#FEF2F2',
    onTint: '#991B1B',
    darkSolid: '#EF4444',
    darkOnSolid: '#FFFFFF',
    darkTint: '#2E1215',
    darkOnTint: '#FCA5A5',
    cssSolid: 'var(--zone-red-solid)',
    cssOnSolid: 'var(--zone-red-on-solid)',
    cssTint: 'var(--zone-red-tint)',
    cssOnTint: 'var(--zone-red-on-tint)',
    order: 4,
  },
  LIGHT_BLUE: {
    key: 'LIGHT_BLUE',
    nameEn: 'Light Blue',
    nameTh: 'โซนฟ้าอ่อน',
    meaningEn: 'Early rebound / Watching Bull Div',
    meaningTh: 'เริ่มรีบาวด์ / จับตา Bull Div',
    solid: '#38BDF8',
    onSolid: '#0A1317',
    tint: '#F0F9FF',
    onTint: '#075985',
    darkSolid: '#38BDF8',
    darkOnSolid: '#0A1317',
    darkTint: '#0B2536',
    darkOnTint: '#7DD3FC',
    cssSolid: 'var(--zone-light-blue-solid)',
    cssOnSolid: 'var(--zone-light-blue-on-solid)',
    cssTint: 'var(--zone-light-blue-tint)',
    cssOnTint: 'var(--zone-light-blue-on-tint)',
    order: 5,
  },
  BLUE: {
    key: 'BLUE',
    nameEn: 'Blue',
    nameTh: 'โซนน้ำเงิน',
    meaningEn: 'Strong rebound / Aggressive Pre-Buy',
    meaningTh: 'รีบาวด์แรง / เตรียมเข้าซื้อเชิงรุก',
    solid: '#0064E0',
    onSolid: '#FFFFFF',
    tint: '#EFF6FF',
    onTint: '#1E40AF',
    darkSolid: '#3B82F6',
    darkOnSolid: '#FFFFFF',
    darkTint: '#0F2447',
    darkOnTint: '#93C5FD',
    cssSolid: 'var(--zone-blue-solid)',
    cssOnSolid: 'var(--zone-blue-on-solid)',
    cssTint: 'var(--zone-blue-tint)',
    cssOnTint: 'var(--zone-blue-on-tint)',
    order: 6,
  },
};

export function getZoneSolidColor(zone: CDCZone, theme: 'light' | 'dark'): string {
  return theme === 'dark' ? CDC_ZONES[zone].darkSolid : CDC_ZONES[zone].solid;
}

export const CDC_ZONE_ORDER: CDCZone[] = [
  'GREEN',
  'YELLOW',
  'ORANGE',
  'RED',
  'LIGHT_BLUE',
  'BLUE',
];

export const DEFAULT_USER_SETTINGS: UserSettings = {
  buyTriggerMode: 'CONSERVATIVE',
  pivotLbL: 5,
  pivotLbR: 5,
  bullMemoryBars: 15,
  useRsiZoneFilter: true,
  atrStopMultiplier: 2.0,
  atrCautionMultiplier: 1.25,
  corpActionGuardEnabled: true,
  setCapitalThb: 1_000_000,
  usCapitalUsd: 50_000,
  usdThbRate: 34.5,
  riskPerTradePct: 1.5,
  maxPositionPct: 20.0,
  setCommissionPct: 0.157,
  usCommissionPct: 0.1,
  roundSetLot: true,
};
