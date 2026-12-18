'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity,
  Compass,
  History,
  LineChart,
  Moon,
  SlidersHorizontal,
  Sun,
  TableProperties,
  Wallet,
} from 'lucide-react';
import { useTheme } from '@/components/ThemeProvider';

const NAV_LINKS = [
  { href: '/', label: 'ภาพรวม', match: (p: string) => p === '/', icon: Compass },
  {
    href: '/watchlist',
    label: 'สแกนหุ้น',
    match: (p: string) => p.startsWith('/watchlist'),
    icon: TableProperties,
  },
  {
    href: '/stock/ADVANC',
    label: 'เจาะลึกหุ้น',
    match: (p: string) => p.startsWith('/stock'),
    icon: LineChart,
  },
  {
    href: '/demo-portfolio',
    label: 'พอร์ตจำลอง',
    match: (p: string) => p.startsWith('/demo-portfolio'),
    icon: Wallet,
  },
  {
    href: '/history',
    label: 'ประวัติ & กฎ',
    match: (p: string) => p.startsWith('/history'),
    icon: History,
  },
  {
    href: '/settings',
    label: 'ตั้งค่าความเสี่ยง',
    match: (p: string) => p.startsWith('/settings'),
    icon: SlidersHorizontal,
  },
];

export function TopNav() {
  const pathname = usePathname() || '/';
  const { theme, mounted, toggleTheme } = useTheme();
  const isDark = mounted && theme === 'dark';

  return (
    <header className="print:hidden sticky top-0 z-30 w-full bg-[var(--color-surface)] border-b border-[var(--color-hairline)]">
      <div className="mx-auto flex h-16 max-w-[1360px] items-center justify-between gap-2 lg:gap-3 px-4 md:px-6 xl:px-8">
        {/* Brand */}
        <Link href="/" className="flex items-center gap-3 shrink-0">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--color-primary)] text-[var(--color-on-primary)]">
            <Activity className="h-4.5 w-4.5" strokeWidth={1.75} />
          </span>
          <div className="leading-tight">
            <div className="flex items-center gap-2">
              <span className="type-headline-md text-[var(--color-ink)] tracking-[-0.2px]">
                CDC Signal Desk
              </span>
              <span className="hidden sm:inline-flex items-center rounded-full bg-[var(--color-primary-tint)] px-2.5 py-0.5 type-label-md text-[var(--color-on-primary-tint)]">
                V3
              </span>
            </div>
            <p className="hidden xl:block type-label-md text-[var(--color-muted)]">
              SET · US · CRYPTO · GOLD ActionZone · Wilder&apos;s RSI
            </p>
          </div>
        </Link>

        {/* 6 Capsule Navigation Pills */}
        <nav
          aria-label="Primary navigation"
          className="flex items-center gap-1 overflow-x-auto py-1"
        >
          {NAV_LINKS.map((item) => {
            const Icon = item.icon;
            const active = item.match(pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`inline-flex items-center gap-1.5 xl:gap-2 rounded-full px-2.5 lg:px-3 xl:px-4 py-2 type-label-lg whitespace-nowrap ui-transition ${active
                  ? 'bg-[var(--color-primary)] text-[var(--color-on-primary)]'
                  : 'bg-transparent text-[var(--color-muted)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-ink)]'
                  }`}
              >
                <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        {/* Right Controls: Capsule Light/Dark Theme Toggle + Web-Only Status */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={isDark ? 'สลับเป็น Light Mode' : 'สลับเป็น Dark Mode'}
            title={isDark ? 'สลับเป็น Light Mode' : 'สลับเป็น Dark Mode'}
            className="inline-flex h-9 items-center gap-2 rounded-full border border-[var(--color-hairline)] bg-[var(--color-surface-subtle)] px-3.5 type-label-md text-[var(--color-ink)] hover:border-[var(--color-outline)] hover:bg-[var(--color-surface-hover)] cursor-pointer ui-transition"
          >
            {isDark ? (
              <>
                <Sun className="h-4 w-4 text-[var(--zone-yellow-solid)]" strokeWidth={1.5} />
                <span className="hidden sm:inline">Light</span>
              </>
            ) : (
              <>
                <Moon className="h-4 w-4 text-[var(--color-primary)]" strokeWidth={1.5} />
                <span className="hidden sm:inline">Dark</span>
              </>
            )}
          </button>

          <div className="hidden xl:flex items-center gap-2 rounded-full bg-[var(--color-surface-subtle)] px-3.5 py-1.5">
            <span className="h-2 w-2 rounded-full bg-[var(--zone-green-solid)]" />
            <span className="type-label-md text-[var(--color-muted)]">Web-Only EOD</span>
          </div>
        </div>
      </div>
    </header>
  );
}