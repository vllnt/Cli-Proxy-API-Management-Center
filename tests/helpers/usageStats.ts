/**
 * Synthetic gateway payloads for the usage dashboard tests (contract v2 shapes).
 * Everything here is invented: labels such as team-a, hash-style ids, and no real hosts,
 * addresses or credentials.
 */

import { spyOn } from 'bun:test';
import { apiClient } from '@/services/api/client';

export const TEAM_A = { id: 'key-0a1b2c3d', label: 'team-a' } as const;
export const CI_BOT = { id: 'key-1b2c3d4e', label: 'ci-bot' } as const;
export const BATCH = { id: 'key-2c3d4e5f', label: 'batch-jobs' } as const;
export const UNLABELED = { id: 'key-3d4e5f60', label: '' } as const;

export const rawTotals = (overrides: Record<string, unknown> = {}) => ({
  requests: 0,
  failed: 0,
  input_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  output_tokens: 0,
  reasoning_tokens: 0,
  unclassified_tokens: 0,
  total_tokens: 0,
  weighted_tokens: 0,
  est_cost_usd: 0,
  unpriced_tokens: 0,
  unpriced_models: [] as string[],
  ...overrides,
});

export const rawSummary = () => ({
  from: '2026-11-28T12:00:00Z',
  to: '2026-12-05T12:00:00Z',
  granularity: '1h',
  estimate: true,
  totals: rawTotals({ requests: 1200, total_tokens: 4_200_000, est_cost_usd: 31.5 }),
  windows: {
    today: rawTotals({ requests: 90, failed: 2, total_tokens: 640_000, est_cost_usd: 4.8 }),
    '7d': rawTotals({
      requests: 1200,
      failed: 14,
      total_tokens: 4_200_000,
      est_cost_usd: 31.5,
      unpriced_tokens: 1200,
      unpriced_models: ['model-x'],
    }),
    '30d': rawTotals({ requests: 4800, failed: 40, total_tokens: 15_800_000, est_cost_usd: 118.25 }),
  },
  dimensions: {
    keys: [TEAM_A, CI_BOT, BATCH, UNLABELED],
    models: ['model-large', 'model-small'],
    providers: ['provider-a', 'provider-b'],
    efforts: ['high', 'low'],
  },
  coverage: { since: '2026-11-01T00:00:00Z', live_since: '2026-11-01T00:00:00Z' },
});

interface RawRowInput {
  key: { id: string; label: string };
  tokens: number;
  cost: number;
  share: number;
  change: number | null;
  last24h: number;
  baseline: number;
  budgetUsed?: number;
}

const rawRow = (input: RawRowInput) => ({
  ...rawTotals({
    requests: Math.round(input.tokens / 1000),
    failed: 1,
    total_tokens: input.tokens,
    weighted_tokens: input.tokens,
    est_cost_usd: input.cost,
  }),
  id: input.key.id,
  label: input.key.label,
  share_tokens: input.share,
  share_cost: input.share,
  share_weighted: input.share,
  previous: { total_tokens: 1000, est_cost_usd: 0.01 },
  change_pct: input.change,
  last_24h_tokens: input.last24h,
  baseline_7d_daily_avg_tokens: input.baseline,
  budget:
    input.budgetUsed === undefined
      ? null
      : { used_pct: input.budgetUsed, window: 'week', limit: 3_000_000, mode: 'enforce' },
});

/** team-a: budget and share flags. ci-bot: spike. batch-jobs: calm and new. unlabeled: calm. */
export const rawKeyRows = () => [
  rawRow({
    key: TEAM_A,
    tokens: 2_600_000,
    cost: 19.5,
    share: 0.62,
    change: 0.25,
    last24h: 300_000,
    baseline: 350_000,
    budgetUsed: 0.91,
  }),
  rawRow({
    key: CI_BOT,
    tokens: 900_000,
    cost: 7.1,
    share: 0.21,
    change: -0.1,
    last24h: 600_000,
    baseline: 100_000,
  }),
  rawRow({
    key: BATCH,
    tokens: 500_000,
    cost: 3.4,
    share: 0.12,
    change: null,
    last24h: 70_000,
    baseline: 70_000,
  }),
  rawRow({
    key: UNLABELED,
    tokens: 200_000,
    cost: 1.5,
    share: 0.05,
    change: 0,
    last24h: 30_000,
    baseline: 30_000,
  }),
];

export const rawLeaderboard = (rows: unknown[] = rawKeyRows()) => ({
  from: '2026-11-28T12:00:00Z',
  to: '2026-12-05T12:00:00Z',
  estimate: true,
  totals: rawTotals({ requests: 1200, total_tokens: 4_200_000, est_cost_usd: 31.5 }),
  rows,
});

export const rawDimensionRows = (names: string[]) =>
  names.map((name, index) =>
    rawRow({
      key: { id: name, label: '' },
      tokens: 1_000_000 - index * 400_000,
      cost: 8 - index * 3,
      share: index === 0 ? 0.7 : 0.3,
      change: 0.05,
      last24h: 0,
      baseline: 0,
    })
  );

export const BUCKETS = [
  '2026-12-05T08:00:00Z',
  '2026-12-05T09:00:00Z',
  '2026-12-05T10:00:00Z',
  '2026-12-05T11:00:00Z',
];

export const rawTimeseries = (metric = 'total_tokens') => ({
  from: '2026-12-05T08:00:00Z',
  to: '2026-12-05T12:00:00Z',
  granularity: '1h',
  metric,
  estimate: true,
  buckets: BUCKETS,
  series: [
    { ...TEAM_A, values: [100, 200, 300, 400], total: 1000 },
    { ...CI_BOT, values: [50, 0, 150, 100], total: 300 },
    { ...BATCH, values: [10, 20, 0, 30], total: 60 },
    { id: 'other', label: 'other', values: [5, 5, 5, 5], total: 20 },
  ],
});

export interface FakeRequest {
  path: string;
  params: Record<string, unknown>;
}

type Responder = (request: FakeRequest) => unknown;

/** Default answers for the three usage endpoints, keyed by path and group_by. */
export const defaultResponder: Responder = ({ path, params }) => {
  if (path.endsWith('/summary')) return rawSummary();
  if (path.endsWith('/timeseries')) return rawTimeseries(String(params.metric ?? 'total_tokens'));
  if (path.endsWith('/leaderboard')) {
    if (params.group_by === 'model') return rawLeaderboard(rawDimensionRows(['model-large', 'model-small']));
    if (params.group_by === 'effort') return rawLeaderboard(rawDimensionRows(['high', 'low']));
    return rawLeaderboard();
  }
  throw new Error(`unexpected path ${path}`);
};

/** Replaces `apiClient.get` with a recorder that answers through `responder` (may throw). */
export const mockUsageApi = (responder: Responder = defaultResponder) => {
  const requests: FakeRequest[] = [];
  const spy = spyOn(apiClient, 'get').mockImplementation(((
    path: string,
    config?: { params?: Record<string, unknown> }
  ) => {
    const request = { path, params: config?.params ?? {} };
    requests.push(request);
    try {
      return Promise.resolve(responder(request));
    } catch (error) {
      return Promise.reject(error);
    }
  }) as never);
  return { requests, restore: () => spy.mockRestore() };
};

/** An error shaped like the ones `apiClient` rejects with. */
export const apiFailure = (status: number, message = `HTTP ${status}`, retryAfterMs?: number) =>
  Object.assign(new Error(message), { status, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });
