import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCombinedEquityCurveThb } from '../lib/demo-equity.ts';

const ACCOUNTS = [
  { accountId: 'SET', currency: 'THB', initialCapital: 566_000 },
  { accountId: 'US', currency: 'USD', initialCapital: 18_350 },
  { accountId: 'GOLD', currency: 'USD', initialCapital: 19_460 },
  { accountId: 'CRYPTO', currency: 'USD', initialCapital: 4_780 },
];

const FX = 34.5;
// 566,000 + (18,350 + 19,460 + 4,780) * 34.5 = 2,035,355.00
const INITIAL_THB = 566_000 + (18_350 + 19_460 + 4_780) * FX;

test('Holiday / weekend with CRYPTO-only snapshot carries forward SET/US/GOLD (no -91.90% fake DD)', () => {
  const snapshots = [
    // Day 1 (2026-12-19): all 4 wallets
    { accountId: 'SET', snapshotDate: '2026-12-19', totalEquity: 566_000 },
    { accountId: 'US', snapshotDate: '2026-12-19', totalEquity: 18_350 },
    { accountId: 'GOLD', snapshotDate: '2026-12-19', totalEquity: 19_460 },
    { accountId: 'CRYPTO', snapshotDate: '2026-12-19', totalEquity: 4_780 },
    // Day 2 (2026-12-20, Sunday): ONLY CRYPTO has snapshot
    { accountId: 'CRYPTO', snapshotDate: '2026-12-20', totalEquity: 4_780 },
    // Day 3 (2026-12-21): all 4 wallets, US slightly down
    { accountId: 'SET', snapshotDate: '2026-12-21', totalEquity: 566_000 },
    { accountId: 'US', snapshotDate: '2026-12-21', totalEquity: 18_336.3321 },
    { accountId: 'GOLD', snapshotDate: '2026-12-21', totalEquity: 19_460 },
    { accountId: 'CRYPTO', snapshotDate: '2026-12-21', totalEquity: 4_780 },
  ];

  const { points, maxDrawdownPct } = buildCombinedEquityCurveThb({
    accounts: ACCOUNTS,
    snapshots,
    usdThbRate: FX,
  });

  assert.equal(points.length, 3);
  assert.equal(points[0].date, '2026-12-19');
  assert.ok(Math.abs(points[0].equity - INITIAL_THB) < 1e-6);

  // Sunday point must carry forward SET, US, GOLD instead of collapsing to CRYPTO only
  assert.equal(points[1].date, '2026-12-20');
  assert.ok(Math.abs(points[1].equity - INITIAL_THB) < 1e-6);

  // Max DD reflects only the real minor US dip (~0.023%), NOT -91.90%
  assert.ok(maxDrawdownPct < 0.05, `Expected realistic DD < 0.05%, got ${maxDrawdownPct}`);
  assert.ok(maxDrawdownPct > 0.01);
});

test('Latest date with missing wallet snapshot carries forward latest prior equity (no missing-wallet drop)', () => {
  const snapshots = [
    // Day 1: all 4
    { accountId: 'SET', snapshotDate: '2026-12-22', totalEquity: 566_215.6472 },
    { accountId: 'US', snapshotDate: '2026-12-22', totalEquity: 18_364.9816 },
    { accountId: 'GOLD', snapshotDate: '2026-12-22', totalEquity: 19_460 },
    { accountId: 'CRYPTO', snapshotDate: '2026-12-22', totalEquity: 4_790 },
    // Day 2 (latest): SET, US, GOLD updated — CRYPTO snapshot not recorded yet
    { accountId: 'SET', snapshotDate: '2026-12-23', totalEquity: 566_215.6472 },
    { accountId: 'US', snapshotDate: '2026-12-23', totalEquity: 18_368.6409 },
    { accountId: 'GOLD', snapshotDate: '2026-12-23', totalEquity: 19_460 },
  ];

  const { points, maxDrawdownPct } = buildCombinedEquityCurveThb({
    accounts: ACCOUNTS,
    snapshots,
    usdThbRate: FX,
  });

  const expectedLatest = 566_215.6472 + (18_368.6409 + 19_460 + 4_790) * FX;
  assert.equal(points.length, 2);
  assert.equal(points[1].date, '2026-12-23');
  assert.ok(
    Math.abs(points[1].equity - expectedLatest) < 1e-6,
    `Expected ${expectedLatest}, got ${points[1].equity}`,
  );
  assert.equal(maxDrawdownPct, 0);
});

test('Day-1 partial snapshot seeds missing wallets from initialCapital (no false day-1 plunge)', () => {
  const snapshots = [
    // Only CRYPTO recorded on day 1
    { accountId: 'CRYPTO', snapshotDate: '2026-12-19', totalEquity: 4_800 },
    // All 4 recorded on day 2
    { accountId: 'SET', snapshotDate: '2026-12-20', totalEquity: 566_000 },
    { accountId: 'US', snapshotDate: '2026-12-20', totalEquity: 18_350 },
    { accountId: 'GOLD', snapshotDate: '2026-12-20', totalEquity: 19_460 },
    { accountId: 'CRYPTO', snapshotDate: '2026-12-20', totalEquity: 4_800 },
  ];

  const { points, maxDrawdownPct } = buildCombinedEquityCurveThb({
    accounts: ACCOUNTS,
    snapshots,
    usdThbRate: FX,
  });

  const expected = 566_000 + (18_350 + 19_460 + 4_800) * FX;
  assert.ok(Math.abs(points[0].equity - expected) < 1e-6);
  assert.ok(Math.abs(points[1].equity - expected) < 1e-6);
  assert.equal(maxDrawdownPct, 0);
});

test('Computes genuine Max DD accurately on forward-filled combined THB series (handles unsorted input)', () => {
  const accounts = [
    { accountId: 'SET', currency: 'THB', initialCapital: 100_000 },
    { accountId: 'US', currency: 'USD', initialCapital: 1_000 }, // 35,000 THB @ FX=35 -> total 135,000
  ];
  const snapshots = [
    // Unsorted dates intentionally
    { accountId: 'SET', snapshotDate: '2026-12-03', totalEquity: 100_000 }, // total = 135,000 (recover)
    { accountId: 'US', snapshotDate: '2026-12-02', totalEquity: 800 }, // SET carried=115,000 + 28,000 = 143,000
    { accountId: 'SET', snapshotDate: '2026-12-01', totalEquity: 115_000 }, // peak = 115,000 + 35,000 = 150,000
    { accountId: 'US', snapshotDate: '2026-12-01', totalEquity: 1_000 },
    { accountId: 'US', snapshotDate: '2026-12-03', totalEquity: 800 }, // total = 100,000 + 28,000 = 128,000
  ];

  const { points, maxDrawdownPct } = buildCombinedEquityCurveThb({
    accounts,
    snapshots,
    usdThbRate: 35,
  });

  assert.deepEqual(
    points.map((p) => [p.date, p.equity]),
    [
      ['2026-12-01', 150_000],
      ['2026-12-02', 143_000],
      ['2026-12-03', 128_000],
    ],
  );
  // Peak 150,000 -> Trough 128,000 => DD = 22,000 / 150,000 = 14.6666...%
  const expectedDd = ((150_000 - 128_000) / 150_000) * 100;
  assert.ok(Math.abs(maxDrawdownPct - expectedDd) < 1e-6);
});

test('Empty snapshots return empty points and 0 Max DD', () => {
  const res = buildCombinedEquityCurveThb({
    accounts: ACCOUNTS,
    snapshots: [],
    usdThbRate: FX,
  });
  assert.deepEqual(res, { points: [], maxDrawdownPct: 0 });
});
