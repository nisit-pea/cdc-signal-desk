export type DemoAccountId = 'SET' | 'US' | 'CRYPTO' | 'GOLD';

export interface CombinedEquityAccountInput {
  accountId: DemoAccountId;
  currency: 'THB' | 'USD';
  initialCapital: number;
}

export interface CombinedEquitySnapshotInput {
  accountId: DemoAccountId;
  snapshotDate: string; // YYYY-MM-DD
  totalEquity: number;
}

export interface EquityCurvePoint {
  date: string;
  equity: number;
}

export interface CombinedEquityCurveResult {
  points: EquityCurvePoint[];
  maxDrawdownPct: number;
}

/**
 * Build a combined THB Equity Curve across all wallets (SET, US, CRYPTO, GOLD)
 * using Forward-Fill (Carry-Forward) for dates where a market is closed or
 * has not yet recorded a snapshot.
 *
 * Prevents artificial drawdowns on weekends/holidays (when only CRYPTO records
 * a snapshot) and missing-wallet drops on the latest date.
 */
export function buildCombinedEquityCurveThb(params: {
  accounts: ReadonlyArray<CombinedEquityAccountInput>;
  snapshots: ReadonlyArray<CombinedEquitySnapshotInput>;
  usdThbRate: number;
}): CombinedEquityCurveResult {
  const { accounts, snapshots } = params;
  const fx = Number.isFinite(params.usdThbRate) && params.usdThbRate > 0 ? params.usdThbRate : 34.5;

  if (accounts.length === 0 || snapshots.length === 0) {
    return { points: [], maxDrawdownPct: 0 };
  }

  const toThb = (val: number, currency: 'THB' | 'USD'): number =>
    currency === 'USD' ? val * fx : val;

  const accountIds = new Set<DemoAccountId>(accounts.map((a) => a.accountId));
  const dateSet = new Set<string>();
  const snapByAccountDate = new Map<string, number>();

  for (const s of snapshots) {
    if (!accountIds.has(s.accountId) || !s.snapshotDate) continue;
    dateSet.add(s.snapshotDate);
    snapByAccountDate.set(`${s.accountId}::${s.snapshotDate}`, s.totalEquity);
  }

  const sortedDates = Array.from(dateSet).sort((a, b) => a.localeCompare(b));
  if (sortedDates.length === 0) {
    return { points: [], maxDrawdownPct: 0 };
  }

  // Seed each wallet's carry-forward equity with its initialCapital so a missing
  // snapshot on day 1 never drops that wallet to 0.
  const lastKnownEquity = new Map<DemoAccountId, number>(
    accounts.map((a) => [a.accountId, a.initialCapital]),
  );

  const points: EquityCurvePoint[] = [];

  for (const date of sortedDates) {
    let dayTotalThb = 0;
    for (const acc of accounts) {
      const key = `${acc.accountId}::${date}`;
      const recorded = snapByAccountDate.get(key);
      if (recorded !== undefined && Number.isFinite(recorded)) {
        lastKnownEquity.set(acc.accountId, recorded);
      }
      const carryEquity = lastKnownEquity.get(acc.accountId) ?? acc.initialCapital;
      dayTotalThb += toThb(carryEquity, acc.currency);
    }
    points.push({ date, equity: dayTotalThb });
  }

  const initialCapitalThb = accounts.reduce(
    (sum, acc) => sum + toThb(acc.initialCapital, acc.currency),
    0,
  );

  let peak = initialCapitalThb;
  let maxDrawdownPct = 0;

  for (const p of points) {
    if (p.equity > peak) peak = p.equity;
    if (peak > 0) {
      const dd = ((peak - p.equity) / peak) * 100;
      if (dd > maxDrawdownPct) maxDrawdownPct = dd;
    }
  }

  return { points, maxDrawdownPct };
}
