'use client';

import React from 'react';
import { CDC_ZONES } from '@/lib/zones';
import type { CDCZone, WatchlistMarket } from '@/lib/types';

export function ZoneBadge({
  zone,
  variant = 'tint',
  compact = false,
}: {
  zone: CDCZone;
  variant?: 'tint' | 'solid';
  compact?: boolean;
}) {
  const meta = CDC_ZONES[zone];
  const bg = variant === 'solid' ? meta.solid : meta.tint;
  const fg = variant === 'solid' ? meta.onSolid : meta.onTint;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full type-label-md whitespace-nowrap ${
        compact ? 'px-2.5 py-0.5' : 'px-3 py-1'
      }`}
      style={{ backgroundColor: bg, color: fg }}
    >
      {variant === 'tint' && (
        <span
          className="h-2 w-2 rounded-full shrink-0"
          style={{ backgroundColor: meta.solid }}
        />
      )}
      <span>{meta.nameEn}</span>
    </span>
  );
}

export function MarketTag({ market }: { market: WatchlistMarket }) {
  const isSet = market === 'SET';
  return (
    <span
      className="inline-flex items-center rounded-full px-2.5 py-0.5 type-label-md whitespace-nowrap"
      style={{
        backgroundColor: isSet ? '#EBF3FE' : '#F1F4F7',
        color: isSet ? '#004299' : '#0A1317',
      }}
    >
      {market}
    </span>
  );
}

const SIGNAL_STYLES: Record<string, { label: string; bg: string; fg: string }> = {
  BUY_SIGNAL: { label: 'Buy Signal (Bull Div)', bg: '#EAF7ED', fg: '#166534' },
  FIRST_GREEN_BUY: { label: 'First Green', bg: '#EAF7ED', fg: '#166534' },
  RE_ENTRY: { label: 'Re-Entry (Hidden Bull)', bg: '#FEF9C3', fg: '#854D0E' },
  WATCHING_BULL_DIV: { label: 'Watching Bull Div', bg: '#F0F9FF', fg: '#075985' },
  DIP_WATCHING: { label: 'Hidden Bull Dip', bg: '#FEF9C3', fg: '#854D0E' },
  BEAR_CAUTION: { label: 'Bear Div Caution', bg: '#FFF7ED', fg: '#9A3412' },
  EXIT_SIGNAL: { label: 'Exit Signal (First Red)', bg: '#FEF2F2', fg: '#991B1B' },
  NEUTRAL: { label: 'Trend Monitor', bg: '#F1F4F7', fg: '#566065' },
};

export function StateSignalPill({
  signal,
  solid = false,
}: {
  signal: string;
  solid?: boolean;
}) {
  const style = SIGNAL_STYLES[signal] ?? {
    label: signal,
    bg: '#F1F4F7',
    fg: '#566065',
  };

  let bg = style.bg;
  let fg = style.fg;
  if (solid && (signal === 'BUY_SIGNAL' || signal === 'FIRST_GREEN_BUY')) {
    bg = '#31A24C';
    fg = '#0A1317';
  } else if (solid && signal === 'EXIT_SIGNAL') {
    bg = '#DC2626';
    fg = '#FFFFFF';
  }

  return (
    <span
      className="inline-flex items-center rounded-full px-3 py-1 type-label-md whitespace-nowrap"
      style={{ backgroundColor: bg, color: fg }}
    >
      {style.label}
    </span>
  );
}

export function CorporateActionBadge({
  text,
  isExDateToday = false,
}: {
  text: string;
  isExDateToday?: boolean;
}) {
  return (
    <span
      className="inline-flex items-center rounded-full px-2.5 py-0.5 type-label-md whitespace-nowrap"
      style={{
        backgroundColor: isExDateToday ? '#EBF3FE' : '#FFF7ED',
        color: isExDateToday ? '#004299' : '#9A3412',
      }}
    >
      {text}
    </span>
  );
}

export function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full p-1 ui-transition"
      style={{ backgroundColor: checked ? '#0064E0' : '#CBD5E1' }}
    >
      <span
        className="inline-block h-5 w-5 rounded-full bg-[#FFFFFF] ui-transition"
        style={{ transform: checked ? 'translateX(20px)' : 'translateX(0px)' }}
      />
    </button>
  );
}
