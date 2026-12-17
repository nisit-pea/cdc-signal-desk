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
  const bg = variant === 'solid' ? meta.cssSolid : meta.cssTint;
  const fg = variant === 'solid' ? meta.cssOnSolid : meta.cssOnTint;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full type-label-md whitespace-nowrap ${compact ? 'px-2.5 py-0.5' : 'px-3 py-1'
        }`}
      style={{ backgroundColor: bg, color: fg }}
    >
      {variant === 'tint' && (
        <span
          className="h-2 w-2 rounded-full shrink-0"
          style={{ backgroundColor: meta.cssSolid }}
        />
      )}
      <span>{meta.nameEn}</span>
    </span>
  );
}

export function MarketTag({ market }: { market: WatchlistMarket }) {
  const isSet = market === 'SET';
  const isGold = market === 'GOLD';
  return (
    <span
      className="inline-flex items-center rounded-full px-2.5 py-0.5 type-label-md whitespace-nowrap"
      style={{
        backgroundColor: isSet
          ? 'var(--color-primary-tint)'
          : isGold
            ? 'var(--zone-yellow-tint)'
            : 'var(--color-surface-subtle)',
        color: isSet
          ? 'var(--color-on-primary-tint)'
          : isGold
            ? 'var(--zone-yellow-on-tint)'
            : 'var(--color-ink)',
      }}
    >
      {market}
    </span>
  );
}

const SIGNAL_STYLES: Record<string, { label: string; bg: string; fg: string }> = {
  BUY_SIGNAL: {
    label: 'Buy Signal (Bull Div)',
    bg: 'var(--zone-green-tint)',
    fg: 'var(--zone-green-on-tint)',
  },
  FIRST_GREEN_BUY: {
    label: 'First Green',
    bg: 'var(--zone-green-tint)',
    fg: 'var(--zone-green-on-tint)',
  },
  RE_ENTRY: {
    label: 'Re-Entry (Hidden Bull)',
    bg: 'var(--zone-yellow-tint)',
    fg: 'var(--zone-yellow-on-tint)',
  },
  WATCHING_BULL_DIV: {
    label: 'Watching Bull Div',
    bg: 'var(--zone-light-blue-tint)',
    fg: 'var(--zone-light-blue-on-tint)',
  },
  DIP_WATCHING: {
    label: 'Hidden Bull Dip',
    bg: 'var(--zone-yellow-tint)',
    fg: 'var(--zone-yellow-on-tint)',
  },
  BEAR_CAUTION: {
    label: 'Bear Div Caution',
    bg: 'var(--zone-orange-tint)',
    fg: 'var(--zone-orange-on-tint)',
  },
  EXIT_SIGNAL: {
    label: 'Exit Signal (First Red)',
    bg: 'var(--zone-red-tint)',
    fg: 'var(--zone-red-on-tint)',
  },
  NEUTRAL: {
    label: 'Trend Monitor',
    bg: 'var(--color-surface-subtle)',
    fg: 'var(--color-muted)',
  },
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
    bg: 'var(--color-surface-subtle)',
    fg: 'var(--color-muted)',
  };

  let bg = style.bg;
  let fg = style.fg;
  if (solid && (signal === 'BUY_SIGNAL' || signal === 'FIRST_GREEN_BUY')) {
    bg = 'var(--zone-green-solid)';
    fg = 'var(--zone-green-on-solid)';
  } else if (solid && signal === 'EXIT_SIGNAL') {
    bg = 'var(--zone-red-solid)';
    fg = 'var(--zone-red-on-solid)';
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
        backgroundColor: isExDateToday
          ? 'var(--color-primary-tint)'
          : 'var(--zone-orange-tint)',
        color: isExDateToday
          ? 'var(--color-on-primary-tint)'
          : 'var(--zone-orange-on-tint)',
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
      style={{
        backgroundColor: checked ? 'var(--color-primary)' : 'var(--color-outline)',
      }}
    >
      <span
        className="inline-block h-5 w-5 rounded-full bg-[var(--color-on-primary)] ui-transition"
        style={{ transform: checked ? 'translateX(20px)' : 'translateX(0px)' }}
      />
    </button>
  );
}