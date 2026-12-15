# DESIGN.md — CDC Signal Desk (Cobalt Minimal UI)

## 1. Visual Theme & Atmosphere

**Cobalt Minimal UI** is a high-clarity, light-mode financial command center design system built for **CDC Signal Desk** (standalone web app tracking SET Thai stocks and US equities using CDC ActionZone V3 + Non-Repainting Wilder's RSI Divergence).

- **Brand Personality:** Analytical, composed, decisive.
- **Core Philosophy:** Flat minimalism over terminal clutter. Pure Canvas White grounds, Soft Cloud secondary containers, crisp `1px` hairline dividers, zero heavy drop shadows, and generous 8pt breathing room.
- **Geometry Contrast:** Wide, friendly rounded cards (`24px–32px`) paired with full-capsule interactive controls (`100px`).

---

## 2. Color Palette & Roles

### Core Brand & Surfaces (Light Mode)
| Token | Hex | Functional Role |
| :--- | :--- | :--- |
| `--color-canvas-white` | `#FFFFFF` | Primary page background and main content cards |
| `--color-soft-cloud` | `#F1F4F7` | Secondary KPI cards, search inputs, table headers, segmented tracks |
| `--color-deep-ink` | `#0A1317` | Primary headings, body text, dark hero gradient start |
| `--color-muted` | `#566065` | Secondary labels, helper text, timestamps, table captions |
| `--color-primary` | `#0064E0` | Primary CTA buttons, active nav pills, active toggles, EMA 12 line |
| `--color-on-primary` | `#FFFFFF` | Text/icons on Cobalt Primary and dark Hero cards |
| `--color-primary-tint` | `#EBF3FE` | Subtle highlight surface for active states or info callouts |
| `--color-on-primary-tint` | `#004299` | Text on Cobalt tint surfaces |
| `--color-hairline` | `#E2E8F0` | Primary `1px` card borders and table row dividers |
| `--color-outline` | `#CBD5E1` | Input borders on hover/focus-ring base |

### Semantic 6-Zone CDC ActionZone Palette
Use **Solid** fills for candlesticks, chart markers, and high-priority alert tags; use **Tint** backgrounds with **On-Tint** text for table badges and status pills to maintain WCAG contrast on light surfaces.

| CDC Zone | Solid Hex | On-Solid | Tint Background | On-Tint Text | Market Meaning |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Green** | `#31A24C` | `#0A1317` | `#EAF7ED` | `#166534` | Strong uptrend / Buy Signal (First Green) |
| **Yellow** | `#EAB308` | `#0A1317` | `#FEF9C3` | `#854D0E` | Short-term pullback / Hidden Bull Dip |
| **Orange** | `#F97316` | `#0A1317` | `#FFF7ED` | `#9A3412` | Deep pullback / Bear Div Caution |
| **Red** | `#DC2626` | `#FFFFFF` | `#FEF2F2` | `#991B1B` | Downtrend / Exit Signal (First Red) |
| **Light Blue** | `#38BDF8` | `#0A1317` | `#F0F9FF` | `#075985` | Early rebound / Watching Bull Div |
| **Blue** | `#0064E0` | `#FFFFFF` | `#EFF6FF` | `#1E40AF` | Strong rebound / Aggressive Pre-Buy |

---

## 3. Typography Rules

Load via Google Fonts: **`Wix Madefor Display`** (500), **`Noto Sans Thai`** (400, 500, 600), and **`Red Hat Mono`** (500).

| Style Token | Font Family | Size | Weight | Line Height | Letter Spacing | Usage |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `display-lg` | Wix Madefor Display | `36px` (mobile `28px`) | `500` | `44px` (`36px`) | `-0.5px` | Hero KPI outputs, recommended shares |
| `headline-lg` | Wix Madefor Display | `24px` | `500` | `32px` | `-0.25px` | Page titles |
| `headline-md` | Wix Madefor Display | `18px` | `500` | `26px` | `-0.1px` | Card & section headers |
| `title-md` | Noto Sans Thai | `16px` | `600` | `24px` | `0` | Sub-headers, stock symbol names |
| `body-md` | Noto Sans Thai | `14px` | `400` | `22px` | `0` | Primary Thai/English body copy |
| `body-sm` | Noto Sans Thai | `13px` | `400` | `20px` | `0` | Helper text, subtitles, table notes |
| `label-lg` | Noto Sans Thai | `14px` | `500` | `20px` | `0` | Button labels, nav pills |
| `label-md` | Noto Sans Thai | `12px` | `500` | `16px` | `0` | Zone badges, market tags (SET/US) |
| `mono-md` | Red Hat Mono | `14px` | `500` | `20px` | `0` | Prices, %, RSI, ATR, Stop Loss, timestamps |

- **Numeric Alignment Rule:** Apply `font-variant-numeric: tabular-nums` (`tabular-nums`) to **all** prices, percentages, RSI/ATR values, share counts, and dates. Always include explicit `+` or `-` signs on percentage changes.

---

## 4. Component Stylings

### Top Navigation Bar
- Full-width Canvas White (`#FFFFFF`), `64px` height, `1px solid #E2E8F0` bottom border.
- Navigation links use capsule pills (`border-radius: 100px`, `padding: 8px 16px`). Active link: `#0064E0` fill with `#FFFFFF` text; inactive: transparent with `#566065` text and `#F1F4F7` hover.

### Cards & Surfaces
- **Hero Market Regime / Output Card:** `border-radius: 32px` (or `28px` for calculator output), linear gradient `135deg, #0A1317 0%, #0064E0 100%`, `#FFFFFF` text, no drop shadow.
- **Primary Content Card (Tables, Charts, Forms):** `#FFFFFF` fill, `border-radius: 28px`, `1px solid #E2E8F0`, `padding: 24px`.
- **Secondary KPI Card:** `#F1F4F7` fill, `border-radius: 24px`, `1px solid #E2E8F0`, `padding: 20px`.

### Buttons & Chips
- **Primary Button:** `#0064E0` fill, `#FFFFFF` text, `border-radius: 100px`, `height: 40px` (`padding: 0 20px`), hover `#0052B8`.
- **Secondary / Outline Button:** `#FFFFFF` fill, `#0A1317` text, `1px solid #CBD5E1`, `border-radius: 100px`, hover `#F1F4F7`.
- **Filter Chips & Segmented Controls:** Full capsule (`100px`), inactive `#F1F4F7` with `#0A1317`, active `#0064E0` with `#FFFFFF`.

### Inputs & Form Controls
- Background `#F1F4F7`, `border-radius: 16px` (or `100px` for search bars), `1px solid transparent`, focus `1px solid #0064E0` with `#FFFFFF` background.
- Toggle switches: pill track (`100px`), active `#0064E0`, inactive `#CBD5E1`, white circular thumb.

### Financial Tables (Watchlist Scanner & Audit Log)
- Header row: `#F1F4F7` background, `label-md` (`#566065`), no vertical borders.
- Body rows: `#FFFFFF` background, `1px solid #E2E8F0` bottom divider, `padding: 14px 16px`, subtle `#F8FAFC` hover. Numeric columns right-aligned with `tabular-nums`.

### Charts (TradingView Lightweight Charts & Recharts)
- Hosted inside a `#FFFFFF` card (`28px` radius, `1px solid #E2E8F0`).
- Gridlines: `#F1F4F7`; axis text: `#566065` (`12px` tabular-nums).
- EMA 12 line: `#0064E0` (`2px`); EMA 26 line: `#F97316` (`2px`); ATR Stop Loss line: dashed `#DC2626`.

---

## 5. Layout & Spacing Principles

- **Max Container Width:** `1360px` centered with `32px` outer page margins (`16px` on mobile).
- **Grid System:** 12-column responsive CSS Grid with `24px` (`gutter-lg`) gaps.
  - Command Center & Deep-Dive: `8 cols` (main feed/chart) + `4 cols` (donut/calculator).
  - Risk Settings: `6 cols` + `6 cols`.
- **8pt Spacing Scale:** `4px` (`xs`), `8px` (`sm`), `16px` (`md`), `24px` (`lg`), `32px` (`xl` / section gap).
- **Motion:** Crisp `120ms ease-out` transitions for background, border, and opacity changes only. No bounce animations; financial tables and charts load statically.

---

## 6. Do's and Don'ts

- **DO** use `tabular-nums` on every financial number, price, percentage, RSI, ATR, and share count.
- **DO** use Tint/On-Tint pairs for CDC 6-zone badges inside tables so light-mode pages stay calm and readable.
- **DO** keep all buttons, filter chips, and status badges in full capsule (`100px`) geometry.
- **DO** use Thai action labels (`วางแผนเข้าซื้อ`, `ดูรายละเอียด`) paired with concise English technical terms (`First Green`, `Bull Div Confirmed`, `Hidden Bull Div`).
- **DON'T** add heavy drop shadows, glassmorphism, or dark-mode terminal chrome; rely on `1px` hairlines (`#E2E8F0`) and Soft Cloud (`#F1F4F7`) contrast.
- **DON'T** use sharp corners (`< 16px`) on cards or mix non-capsule rectangular buttons into the UI.
- **DON'T** include external notification settings (LINE/Email/Web Push) — this app is strictly a web-only command center.
