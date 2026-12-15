'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity,
  Compass,
  History,
  LineChart,
  SlidersHorizontal,
  TableProperties,
} from 'lucide-react';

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

  return (
    <header className="sticky top-0 z-30 w-full bg-[#FFFFFF] border-b border-[#E2E8F0]">
      <div className="mx-auto flex h-16 max-w-[1360px] items-center justify-between gap-4 px-4 md:px-8">
        {/* Brand */}
        <Link href="/" className="flex items-center gap-3 shrink-0">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#0064E0] text-[#FFFFFF]">
            <Activity className="h-4.5 w-4.5" strokeWidth={1.75} />
          </span>
          <div className="leading-tight">
            <div className="flex items-center gap-2">
              <span className="type-headline-md text-[#0A1317] tracking-[-0.2px]">
                CDC Signal Desk
              </span>
              <span className="hidden sm:inline-flex items-center rounded-full bg-[#EBF3FE] px-2.5 py-0.5 type-label-md text-[#004299]">
                V3
              </span>
            </div>
            <p className="hidden lg:block type-label-md text-[#566065]">
              SET &amp; US ActionZone · Wilder&apos;s RSI
            </p>
          </div>
        </Link>

        {/* 5 Capsule Navigation Pills */}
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
                className={`inline-flex items-center gap-2 rounded-full px-4 py-2 type-label-lg whitespace-nowrap ui-transition ${
                  active
                    ? 'bg-[#0064E0] text-[#FFFFFF]'
                    : 'bg-transparent text-[#566065] hover:bg-[#F1F4F7] hover:text-[#0A1317]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        {/* Web-Only Status Indicator */}
        <div className="hidden xl:flex items-center gap-2 rounded-full bg-[#F1F4F7] px-3.5 py-1.5 shrink-0">
          <span className="h-2 w-2 rounded-full bg-[#31A24C]" />
          <span className="type-label-md text-[#566065]">Web-Only EOD</span>
        </div>
      </div>
    </header>
  );
}
