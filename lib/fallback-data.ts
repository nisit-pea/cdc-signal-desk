import { computeFullSymbolBundle, type ComputedSymbolBundle, type RawBarInput } from './cdc-engine';
import { getTickSize } from './market-rules';
import type {
  CorporateActionItem,
  MarketCode,
  UserSettings,
  WatchlistMarket,
} from './types';
import { DEFAULT_USER_SETTINGS } from './zones';

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function generateTradingDates(count: number, endIso = '2026-12-15'): string[] {
  const dates: string[] = [];
  const d = new Date(`${endIso}T00:00:00Z`);
  while (dates.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) dates.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return dates.reverse();
}

const PREHEAT_DATES = generateTradingDates(320, '2026-12-15');

interface Keyframe {
  bar: number;
  price: number;
}

function roundToTick(price: number, market: MarketCode): number {
  const tick = getTickSize(price, market);
  const scale = 10_000;
  return Math.max(0.01, Number(((Math.round((price * scale) / Math.round(tick * scale)) * Math.round(tick * scale)) / scale).toFixed(2)));
}

function buildSeries(
  keyframes: Keyframe[],
  volPct: number,
  avgVol: number,
  seed: number,
  market: MarketCode,
  actions?: CorporateActionItem[],
): RawBarInput[] {
  const rand = mulberry32(seed);
  const total = PREHEAT_DATES.length;
  const adjCloses: number[] = new Array(total);

  for (let k = 0; k < keyframes.length - 1; k++) {
    const start = keyframes[k];
    const end = keyframes[k + 1];
    const span = Math.max(1, end.bar - start.bar);
    for (let i = start.bar; i <= end.bar && i < total; i++) {
      const t = (i - start.bar) / span;
      const linear = start.price + (end.price - start.price) * t;
      const noise = (rand() - 0.5) * linear * volPct * 0.4;
      const pin = i === start.bar || i === end.bar ? 0.02 : 1.0;
      adjCloses[i] = Math.max(0.5, linear + noise * pin);
    }
  }

  const bars: RawBarInput[] = [];
  for (let i = 0; i < total; i++) {
    const time = PREHEAT_DATES[i];
    const adjClose = Number(adjCloses[i].toFixed(4));
    const prevAdj = i > 0 ? bars[i - 1].adjClose : adjClose * (1 + (rand() - 0.5) * 0.005);
    const adjOpen = Number((prevAdj + (adjClose - prevAdj) * (0.15 + rand() * 0.2)).toFixed(4));
    const hiBody = Math.max(adjOpen, adjClose);
    const loBody = Math.min(adjOpen, adjClose);
    const rf = volPct * (0.38 + rand() * 0.6);
    const adjHigh = Number((hiBody + hiBody * rf * (0.3 + rand() * 0.5)).toFixed(4));
    const adjLow = Number(Math.max(0.25, loBody - loBody * rf * (0.3 + rand() * 0.5)).toFixed(4));

    let addBack = 0;
    if (actions) {
      for (const a of actions) {
        if (time < a.exDate && a.rawDropAmount) addBack += a.rawDropAmount;
      }
    }
    const toRaw = (v: number) => roundToTick(v + addBack, market);
    const open = toRaw(adjOpen);
    const close = toRaw(adjClose);
    const high = Math.max(open, close, toRaw(adjHigh));
    const low = Math.min(open, close, toRaw(adjLow));
    const volume = Math.round(avgVol * (0.65 + rand() * 0.75));

    bars.push({
      time,
      open,
      high,
      low,
      close,
      adjOpen,
      adjHigh,
      adjLow,
      adjClose,
      volume,
    });
  }
  return bars;
}

export interface FallbackSeedDef {
  symbol: string;
  name: string;
  thaiName: string;
  market: WatchlistMarket;
  sector: string;
  currency: 'THB' | 'USD';
  bars: RawBarInput[];
  corporateActions?: CorporateActionItem[];
}

export const FALLBACK_SEED_DEFS: FallbackSeedDef[] = [
  // Market Indices (Hero Market Regime Card)
  {
    symbol: '^SET.BK',
    name: 'SET Index',
    thaiName: 'ดัชนีตลาดหลักทรัพย์แห่งประเทศไทย',
    market: 'INDEX',
    sector: 'Index',
    currency: 'THB',
    bars: buildSeries(
      [
        { bar: 0, price: 1368 },
        { bar: 110, price: 1412 },
        { bar: 220, price: 1388 },
        { bar: 280, price: 1435 },
        { bar: 308, price: 1458 },
        { bar: 319, price: 1476.4 },
      ],
      0.0055,
      1_250_000_000,
      901,
      'US',
    ),
  },
  {
    symbol: '^GSPC',
    name: 'S&P 500',
    thaiName: 'ดัชนี S&P 500 สหรัฐฯ',
    market: 'INDEX',
    sector: 'Index',
    currency: 'USD',
    bars: buildSeries(
      [
        { bar: 0, price: 5420 },
        { bar: 110, price: 5690 },
        { bar: 220, price: 5880 },
        { bar: 285, price: 6040 },
        { bar: 310, price: 6155 },
        { bar: 319, price: 6118.2 }, // Healthy Yellow pullback in Bullish regime
      ],
      0.006,
      3_900_000_000,
      902,
      'US',
    ),
  },
  // SET Thai Equities
  {
    symbol: 'ADVANC',
    name: 'Advanced Info Service',
    thaiName: 'แอดวานซ์ อินโฟร์ เซอร์วิส',
    market: 'SET',
    sector: 'ICT',
    currency: 'THB',
    corporateActions: [
      { symbol: 'ADVANC', actionType: 'XD', exDate: '2026-12-22', detail: '฿4.80/sh' },
    ],
    bars: buildSeries(
      [
        { bar: 0, price: 248 },
        { bar: 110, price: 284 },
        { bar: 235, price: 298 },
        { bar: 268, price: 262 },
        { bar: 284, price: 277 },
        { bar: 299, price: 256 },
        { bar: 312, price: 260 },
        { bar: 316, price: 263 },
        { bar: 319, price: 278.0 }, // Fresh BUY_SIGNAL (First Green + Bull Div Memory)
      ],
      0.0065,
      5_400_000,
      101,
      'SET',
    ),
  },
  {
    symbol: 'PTT',
    name: 'PTT Public Company',
    thaiName: 'ปตท. จำกัด (มหาชน)',
    market: 'SET',
    sector: 'Energy & Utilities',
    currency: 'THB',
    bars: buildSeries(
      [
        { bar: 0, price: 36.0 },
        { bar: 140, price: 37.0 },
        { bar: 268, price: 35.8 },
        { bar: 284, price: 31.2 },
        { bar: 298, price: 33.4 },
        { bar: 310, price: 30.6 },
        { bar: 316, price: 31.1 },
        { bar: 319, price: 31.3 }, // LIGHT_BLUE + WATCHING_BULL_DIV
      ],
      0.006,
      46_000_000,
      103,
      'SET',
    ),
  },
  {
    symbol: 'BEM',
    name: 'Bangkok Expressway & Metro',
    thaiName: 'ทางด่วนและรถไฟฟ้ากรุงเทพ',
    market: 'SET',
    sector: 'Transportation',
    currency: 'THB',
    corporateActions: [
      { symbol: 'BEM', actionType: 'XD', exDate: '2026-12-28', detail: '฿0.15/sh' },
    ],
    bars: buildSeries(
      [
        { bar: 0, price: 7.4 },
        { bar: 160, price: 7.2 },
        { bar: 260, price: 7.52 },
        { bar: 295, price: 7.78 },
        { bar: 319, price: 8.24 }, // 5-<10 THB -> 0.02 tick!
      ],
      0.007,
      24_000_000,
      109,
      'SET',
    ),
  },
  {
    symbol: 'BDMS',
    name: 'Bangkok Dusit Medical',
    thaiName: 'กรุงเทพดุสิตเวชการ',
    market: 'SET',
    sector: 'Health Care',
    currency: 'THB',
    bars: buildSeries(
      [
        { bar: 0, price: 20.4 },
        { bar: 140, price: 21.2 },
        { bar: 270, price: 21.8 },
        { bar: 288, price: 24.4 },
        { bar: 300, price: 23.3 },
        { bar: 311, price: 24.85 },
        { bar: 316, price: 24.15 },
        { bar: 319, price: 24.1 }, // 10-<25 THB (0.05 tick) + BEAR_CAUTION
      ],
      0.0055,
      28_500_000,
      104,
      'SET',
    ),
  },
  {
    symbol: 'DELTA',
    name: 'Delta Electronics Thailand',
    thaiName: 'เดลต้า อีเลคโทรนิคส์',
    market: 'SET',
    sector: 'Electronics',
    currency: 'THB',
    bars: buildSeries(
      [
        { bar: 0, price: 108 },
        { bar: 140, price: 132 },
        { bar: 275, price: 152 },
        { bar: 304, price: 174 },
        { bar: 316, price: 169 },
        { bar: 318, price: 166 },
        { bar: 319, price: 161.5 }, // ORANGE
      ],
      0.0085,
      11_200_000,
      102,
      'SET',
    ),
  },
  {
    symbol: 'KBANK',
    name: 'Kasikornbank',
    thaiName: 'ธนาคารกสิกรไทย',
    market: 'SET',
    sector: 'Banking',
    currency: 'THB',
    bars: buildSeries(
      [
        { bar: 0, price: 152 },
        { bar: 150, price: 164 },
        { bar: 268, price: 158 },
        { bar: 284, price: 140 },
        { bar: 298, price: 149 },
        { bar: 309, price: 137.5 },
        { bar: 315, price: 142.5 },
        { bar: 319, price: 147.5 }, // BLUE + Bull Div Memory
      ],
      0.0065,
      9_800_000,
      105,
      'SET',
    ),
  },
  {
    symbol: 'CPALL',
    name: 'CP ALL Public Company',
    thaiName: 'ซีพี ออลล์',
    market: 'SET',
    sector: 'Commerce',
    currency: 'THB',
    corporateActions: [
      { symbol: 'CPALL', actionType: 'XD', exDate: '2026-12-15', detail: '฿2.50/sh', rawDropAmount: 2.5 },
    ],
    bars: buildSeries(
      [
        { bar: 0, price: 54.0 },
        { bar: 150, price: 58.2 },
        { bar: 275, price: 62.5 },
        { bar: 302, price: 65.5 },
        { bar: 319, price: 68.5 },
      ],
      0.0075,
      19_400_000,
      106,
      'SET',
      [{ symbol: 'CPALL', actionType: 'XD', exDate: '2026-12-15', detail: '฿2.50/sh', rawDropAmount: 2.5 }],
    ),
  },
  {
    symbol: 'METCO',
    name: 'Muramoto Electron Thailand',
    thaiName: 'มูราโมโต้ อีเล็คตรอน (Lot 50)',
    market: 'SET',
    sector: 'Electronics',
    currency: 'THB',
    bars: buildSeries(
      [
        { bar: 0, price: 472 },
        { bar: 160, price: 498 },
        { bar: 275, price: 518 },
        { bar: 302, price: 534 },
        { bar: 319, price: 556.0 }, // >= 500 THB -> 50-share Board Lot & 2.00 tick
      ],
      0.0065,
      420_000,
      110,
      'SET',
    ),
  },
  {
    symbol: 'AOT',
    name: 'Airports of Thailand',
    thaiName: 'ท่าอากาศยานไทย',
    market: 'SET',
    sector: 'Transportation',
    currency: 'THB',
    bars: buildSeries(
      [
        { bar: 0, price: 58.0 },
        { bar: 160, price: 63.0 },
        { bar: 295, price: 67.5 },
        { bar: 314, price: 66.8 },
        { bar: 317, price: 64.4 },
        { bar: 319, price: 60.5 }, // Fresh EXIT_SIGNAL (First Red)
      ],
      0.0065,
      16_200_000,
      107,
      'SET',
    ),
  },
  // US Equities
  {
    symbol: 'NVDA',
    name: 'NVIDIA Corporation',
    thaiName: 'เอ็นวิเดีย (Semiconductors)',
    market: 'US',
    sector: 'Semiconductors',
    currency: 'USD',
    bars: buildSeries(
      [
        { bar: 0, price: 108 },
        { bar: 140, price: 132 },
        { bar: 250, price: 138 },
        { bar: 268, price: 114 },
        { bar: 284, price: 125 },
        { bar: 299, price: 110.5 },
        { bar: 312, price: 114.5 },
        { bar: 316, price: 117.0 },
        { bar: 319, price: 128.4 }, // Fresh BUY_SIGNAL (First Green + Bull Div Memory)
      ],
      0.0085,
      185_000_000,
      201,
      'US',
    ),
  },
  {
    symbol: 'MSFT',
    name: 'Microsoft Corporation',
    thaiName: 'ไมโครซอฟท์ (Cloud & AI)',
    market: 'US',
    sector: 'Software',
    currency: 'USD',
    bars: buildSeries(
      [
        { bar: 0, price: 392 },
        { bar: 160, price: 425 },
        { bar: 274, price: 452 },
        { bar: 288, price: 486 },
        { bar: 300, price: 468 },
        { bar: 311, price: 495 },
        { bar: 316, price: 482 },
        { bar: 319, price: 481.2 }, // BEAR_CAUTION
      ],
      0.006,
      22_400_000,
      202,
      'US',
    ),
  },
  {
    symbol: 'AAPL',
    name: 'Apple Inc.',
    thaiName: 'แอปเปิล (Consumer Tech)',
    market: 'US',
    sector: 'Technology',
    currency: 'USD',
    bars: buildSeries(
      [
        { bar: 0, price: 204 },
        { bar: 160, price: 222 },
        { bar: 275, price: 238 },
        { bar: 302, price: 246 },
        { bar: 319, price: 254.2 },
      ],
      0.0075,
      48_000_000,
      203,
      'US',
    ),
  },
  {
    symbol: 'META',
    name: 'Meta Platforms',
    thaiName: 'เมตา แพลตฟอร์มส์',
    market: 'US',
    sector: 'Interactive Media',
    currency: 'USD',
    bars: buildSeries(
      [
        { bar: 0, price: 495 },
        { bar: 160, price: 560 },
        { bar: 270, price: 585 },
        { bar: 288, price: 668 },
        { bar: 300, price: 632 },
        { bar: 311, price: 682 },
        { bar: 316, price: 660 },
        { bar: 319, price: 658.5 }, // YELLOW + BEAR_CAUTION
      ],
      0.0065,
      14_600_000,
      204,
      'US',
    ),
  },
  {
    symbol: 'AVGO',
    name: 'Broadcom Inc.',
    thaiName: 'บรอดคอม (AI Networking)',
    market: 'US',
    sector: 'Semiconductors',
    currency: 'USD',
    corporateActions: [
      { symbol: 'AVGO', actionType: 'XD', exDate: '2026-12-23', detail: '$0.59/sh' },
    ],
    bars: buildSeries(
      [
        { bar: 0, price: 152 },
        { bar: 160, price: 180 },
        { bar: 275, price: 204 },
        { bar: 302, price: 218 },
        { bar: 319, price: 231.6 },
      ],
      0.009,
      26_000_000,
      206,
      'US',
    ),
  },
  {
    symbol: 'TSLA',
    name: 'Tesla Inc.',
    thaiName: 'เทสลา (EV & Autonomy)',
    market: 'US',
    sector: 'Automotive',
    currency: 'USD',
    bars: buildSeries(
      [
        { bar: 0, price: 328 },
        { bar: 160, price: 350 },
        { bar: 268, price: 332 },
        { bar: 284, price: 276 },
        { bar: 298, price: 302 },
        { bar: 309, price: 268 },
        { bar: 315, price: 281 },
        { bar: 319, price: 295.0 }, // BLUE + Bull Div Memory
      ],
      0.008,
      74_000_000,
      207,
      'US',
    ),
  },
  {
    symbol: 'AMD',
    name: 'Advanced Micro Devices',
    thaiName: 'เอเอ็มดี (Semiconductors)',
    market: 'US',
    sector: 'Semiconductors',
    currency: 'USD',
    bars: buildSeries(
      [
        { bar: 0, price: 138 },
        { bar: 160, price: 158 },
        { bar: 295, price: 176 },
        { bar: 314, price: 173 },
        { bar: 317, price: 164 },
        { bar: 319, price: 153.2 }, // Fresh EXIT_SIGNAL (First Red)
      ],
      0.0075,
      44_000_000,
      208,
      'US',
    ),
  },
];

// In-memory runtime fallback store so mutations work cleanly even without DATABASE_URL
declare global {
  // eslint-disable-next-line no-var
  var __cdcFallbackSettings: UserSettings | undefined;
  // eslint-disable-next-line no-var
  var __cdcFallbackDefs: FallbackSeedDef[] | undefined;
}

export function getFallbackSettings(): UserSettings {
  if (!globalThis.__cdcFallbackSettings) {
    globalThis.__cdcFallbackSettings = { ...DEFAULT_USER_SETTINGS };
  }
  return globalThis.__cdcFallbackSettings;
}

export function updateFallbackSettings(partial: Partial<UserSettings>): UserSettings {
  const current = getFallbackSettings();
  const merged: UserSettings = {
    ...current,
    ...partial,
    updatedAt: new Date().toISOString(),
  };
  if (merged.atrCautionMultiplier >= merged.atrStopMultiplier) {
    merged.atrCautionMultiplier = Math.max(
      0.5,
      Number((merged.atrStopMultiplier * 0.65).toFixed(2)),
    );
  }
  globalThis.__cdcFallbackSettings = merged;
  return merged;
}

export function getFallbackDefs(): FallbackSeedDef[] {
  if (!globalThis.__cdcFallbackDefs) {
    globalThis.__cdcFallbackDefs = [...FALLBACK_SEED_DEFS];
  }
  return globalThis.__cdcFallbackDefs;
}

export function addFallbackSymbol(input: {
  symbol: string;
  market: MarketCode;
  name?: string;
  thaiName?: string;
  sector?: string;
}): FallbackSeedDef {
  const clean = input.symbol.trim().toUpperCase();
  const defs = getFallbackDefs();
  const existing = defs.find((d) => d.symbol === clean);
  if (existing) return existing;

  let hash = 0;
  for (let i = 0; i < clean.length; i++) hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
  const base = input.market === 'SET' ? 18 + (hash % 180) : 45 + (hash % 240);
  const rand = mulberry32(hash + 77);
  const drift = (rand() - 0.35) * 0.3;

  const created: FallbackSeedDef = {
    symbol: clean,
    name: input.name?.trim() || `${clean} ${input.market === 'SET' ? 'PCL' : 'Corp.'}`,
    thaiName:
      input.thaiName?.trim() ||
      (input.market === 'SET' ? `หุ้นไทย ${clean}` : `หุ้นสหรัฐฯ ${clean}`),
    market: input.market,
    sector: input.sector?.trim() || 'Watchlist',
    currency: input.market === 'SET' ? 'THB' : 'USD',
    bars: buildSeries(
      [
        { bar: 0, price: base },
        { bar: 120, price: base * (1 + drift * 0.45) },
        { bar: 240, price: base * (1 + drift * 0.7) },
        { bar: 319, price: base * (1 + drift) },
      ],
      0.009,
      6_500_000,
      hash + 19,
      input.market,
    ),
  };

  defs.push(created);
  return created;
}

export function removeFallbackSymbol(symbol: string): boolean {
  const clean = symbol.trim().toUpperCase();
  const defs = getFallbackDefs();
  const idx = defs.findIndex((d) => d.symbol === clean && d.market !== 'INDEX');
  if (idx === -1) return false;
  defs.splice(idx, 1);
  return true;
}

export function computeFallbackBundles(settings?: UserSettings): ComputedSymbolBundle[] {
  const cfg = settings ?? getFallbackSettings();
  return getFallbackDefs().map((def) =>
    computeFullSymbolBundle({
      symbol: def.symbol,
      name: def.name,
      thaiName: def.thaiName,
      market: def.market,
      sector: def.sector,
      currency: def.currency,
      rawBars: def.bars,
      corporateActions: def.corporateActions,
      settings: cfg,
    }),
  );
}
