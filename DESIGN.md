# DESIGN.md — CDC Signal Desk (Cobalt Minimal UI — Light & Dark Mode)

## 1. Visual Theme & Atmosphere

**Cobalt Minimal UI** is a high-clarity, dual-theme (**Light & Dark Mode**) financial command center design system built for **CDC Signal Desk** (standalone web app tracking SET Thai stocks and US equities using CDC ActionZone V3 + Non-Repainting Wilder's RSI Divergence).

- **Brand Personality:** Analytical, composed, decisive.
- **Core Philosophy:** Flat minimalism over terminal clutter. Crisp `1px` hairline dividers, zero heavy drop shadows, zero glassmorphism, and generous 8pt breathing room across both themes.
- **Theme Switching:** Controlled via `class="dark"` on `<html>` (persisted in `localStorage`, defaulting to Light Mode) using CSS Custom Properties so all 5 pages, tables, and charts switch seamlessly.
- **Geometry Contrast:** Wide, friendly rounded cards (`24px–32px`) paired with full-capsule interactive controls (`100px`).

---

## 2. Color Palette & Roles (Light / Dark Pairs)

### Core Brand & Surfaces
| Token | Light Mode | Dark Mode | Functional Role |
| :--- | :--- | :--- | :--- |
| `--color-canvas` | `#FFFFFF` | `#0A1317` | Primary page background |
| `--color-surface` | `#FFFFFF` | `#111C22` | Primary content cards, nav bar, chart containers |
| `--color-surface-subtle` | `#F1F4F7` | `#18252D` | Secondary KPI cards, inputs, table headers, segmented tracks |
| `--color-surface-hover` | `#F8FAFC` | `#1E2E38` | Subtle table row and inactive pill hover |
| `--color-ink` | `#0A1317` | `#F1F5F9` | Primary headings, body text, high-contrast figures |
| `--color-muted` | `#566065` | `#94A3B8` | Secondary labels, helper text, timestamps, chart axes |
| `--color-primary` | `#0064E0` | `#1A73E8` | Primary CTA buttons, active nav pills, active toggles |
| `--color-primary-hover` | `#0052B8` | `#3B82F6` | Primary button hover state |
| `--color-on-primary` | `#FFFFFF` | `#FFFFFF` | Text/icons on Cobalt Primary and Hero cards |
| `--color-primary-tint` | `#EBF3FE` | `#0F294A` | Subtle highlight surface for active states or info callouts |
| `--color-on-primary-tint` | `#004299` | `#7CC0FF` | Text on Cobalt tint surfaces |
| `--color-hairline` | `#E2E8F0` | `#1F2F3A` | Primary `1px` card borders and table row dividers |
| `--color-outline` | `#CBD5E1` | `#334857` | Input borders on hover/focus-ring base and outline buttons |

### Semantic 6-Zone CDC ActionZone Palette
Use **Solid** fills for candlesticks, chart markers, and Donut segments; use **Tint / On-Tint** pairs for table badges and status pills to preserve WCAG contrast in both themes.

| CDC Zone | Solid (Light / Dark) | Light Tint / On-Tint | Dark Tint / On-Tint | Market Meaning |
| :--- | :--- | :--- | :--- | :--- |
| **Green** | `#31A24C` / `#31A24C` | `#EAF7ED` / `#166534` | `#0F291A` / `#6EE787` | Strong uptrend / Buy Signal (First Green) |
| **Yellow** | `#EAB308` / `#EAB308` | `#FEF9C3` / `#854D0E` | `#2D2408` / `#FDE047` | Short-term pullback / Hidden Bull Dip |
| **Orange** | `#F97316` / `#F97316` | `#FFF7ED` / `#9A3412` | `#2E180A` / `#FDBA74` | Deep pullback / Bear Div Caution |
| **Red** | `#DC2626` / `#EF4444` | `#FEF2F2` / `#991B1B` | `#2E1215` / `#FCA5A5` | Downtrend / Exit Signal (First Red) |
| **Light Blue** | `#38BDF8` / `#38BDF8` | `#F0F9FF` / `#075985` | `#0B2536` / `#7DD3FC` | Early rebound / Watching Bull Div |
| **Blue** | `#0064E0` / `#3B82F6` | `#EFF6FF` / `#1E40AF` | `#0F2447` / `#93C5FD` | Strong rebound / Aggressive Pre-Buy |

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
- Full-width `var(--color-surface)`, `64px` height, `1px solid var(--color-hairline)` bottom border.
- Navigation links use capsule pills (`border-radius: 100px`, `padding: 8px 16px`). Active link: `var(--color-primary)` with `#FFFFFF`; inactive: transparent with `var(--color-muted)` and `var(--color-surface-subtle)` hover.
- **Theme Toggle Button:** Placed on the right side of the Top Navigation Bar as a capsule icon/pill button (`height: 36px`, `var(--color-surface-subtle)` fill, `1px solid var(--color-hairline)`, `Sun`/`Moon` lucide icon) and synced with the appearance toggle in `/settings`.

### Cards & Surfaces
- **Hero Market Regime / Output Card:** `border-radius: 32px` (`28px` for calculator output), `#FFFFFF` text, no drop shadow.
  - Light: `linear-gradient(135deg, #0A1317 0%, #0064E0 100%)`
  - Dark: `linear-gradient(135deg, #0D1B24 0%, #004EB3 100%)` with `1px solid #1E3A5F` border
- **Primary Content Card (Tables, Charts, Forms):** `var(--color-surface)`, `border-radius: 28px`, `1px solid var(--color-hairline)`, `padding: 24px`.
- **Secondary KPI Card:** `var(--color-surface-subtle)`, `border-radius: 24px`, `1px solid var(--color-hairline)`, `padding: 20px`.

### Buttons, Chips & Inputs
- **Primary Button:** `var(--color-primary)` fill, `#FFFFFF` text, `border-radius: 100px`, `height: 40px` (`padding: 0 20px`), hover `var(--color-primary-hover)`.
- **Secondary / Outline Button:** `var(--color-surface)` fill, `var(--color-ink)` text, `1px solid var(--color-outline)`, `border-radius: 100px`, hover `var(--color-surface-subtle)`.
- **Inputs & Form Controls:** `var(--color-surface-subtle)` background, `var(--color-ink)` text, `border-radius: 16px` (`100px` for search bars), `1px solid transparent`, focus `1px solid var(--color-primary)` with `var(--color-surface)` background.

### Financial Tables (Watchlist Scanner & Audit Log)
- Header row: `var(--color-surface-subtle)`, `label-md` (`var(--color-muted)`), no vertical borders.
- Body rows: `var(--color-surface)`, `1px solid var(--color-hairline)` bottom divider, `padding: 14px 16px`, hover `var(--color-surface-hover)`. Numeric columns right-aligned with `tabular-nums`.

### Charts (TradingView Lightweight Charts & Recharts)
- Hosted inside a `var(--color-surface)` card (`28px` radius, `1px solid var(--color-hairline)`).
- **Lightweight Charts Theme Mapping:**
  - Background: Light `#FFFFFF` | Dark `#111C22`
  - Text / Axis: Light `#566065` | Dark `#94A3B8`
  - Gridlines: Light `#F1F4F7` | Dark `#1A2831`
  - Scale Borders: Light `#E2E8F0` | Dark `#1F2F3A`
  - Crosshair Line / Label Bg: Light `#CBD5E1` / `#0A1317` | Dark `#334857` / `#1A73E8`
  - EMA 12 / EMA 26 / ATR Stop: Light `#0064E0` / `#F97316` / `#DC2626` | Dark `#3B82F6` / `#F97316` / `#EF4444`
  - RSI 70/50/30 Reference Lines: Light `#CBD5E1` / `#94A3B8` | Dark `#334857` / `#64748B`
- **Recharts Donut Tooltip:** Background `var(--color-surface)`, border `1px solid var(--color-hairline)`, text `var(--color-ink)`.

---

## 5. Layout & Spacing Principles

- **Max Container Width:** `1360px` centered with `32px` outer page margins (`16px` on mobile).
- **Grid System:** 12-column responsive CSS Grid with `24px` (`gutter-lg`) gaps.
- **8pt Spacing Scale:** `4px` (`xs`), `8px` (`sm`), `16px` (`md`), `24px` (`lg`), `32px` (`xl` / section gap).
- **Motion:** Crisp `120ms ease-out` transitions for background, border, and opacity changes only. No bounce animations.

---

## 6. Do's and Don'ts

- **DO** reference CSS Variables (`var(--color-*)`) or paired Tailwind `dark:` classes everywhere — NEVER hardcode Light-only hex colors (`#FFFFFF`, `#0A1317`, `#F1F4F7`, `#E2E8F0`) on surfaces, text, borders, or chart options.
- **DO** use `tabular-nums` on every financial number, price, percentage, RSI, ATR, and share count.
- **DO** use Tint/On-Tint pairs matching the active theme for CDC 6-zone badges inside tables.
- **DO** keep all buttons, filter chips, theme toggle, and status badges in full capsule (`100px`) geometry.
- **DON'T** add heavy drop shadows, neon glows, or glassmorphism in either Light or Dark Mode; rely on `1px` hairlines (`var(--color-hairline)`) and subtle surface separation.
- **DON'T** include external notification settings (LINE/Email/Web Push) — this app is strictly a web-only command center.