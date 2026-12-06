/**
 * Per-key usage statistics (gateway `observability/usage/stats`, v1 contract).
 *
 * Responses are normalized on read: counters default to 0, lists to empty, and anything that
 * is not the expected shape is dropped, so the UI never has to defend against raw payloads.
 * Cost is always an estimate computed by the gateway from its price table.
 */

import { apiClient } from './client';
import type { HttpRequestConfig } from './http';
import { isRecord } from '@/utils/helpers';

const BASE = '/observability/usage/stats';

export type UsageGranularity = '5m' | '1h' | '1d';
export type UsageGroupBy = 'key' | 'model' | 'provider' | 'effort' | 'none';
export type UsageMetric = 'total_tokens' | 'est_cost_usd' | 'requests' | 'weighted_tokens';

/** Filters shared by every endpoint. Times are unix seconds; empty lists mean "all". */
export interface UsageStatsQuery {
  from?: number;
  to?: number;
  keys?: readonly string[];
  models?: readonly string[];
  providers?: readonly string[];
  efforts?: readonly string[];
  /** `auto` lets the gateway choose from the range. */
  granularity?: UsageGranularity | 'auto';
}

export interface UsageTotals {
  requests: number;
  failed: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  unclassifiedTokens: number;
  totalTokens: number;
  weightedTokens: number;
  estCostUsd: number;
  unpricedTokens: number;
  unpricedModels: string[];
}

export interface UsageKeyOption {
  id: string;
  label: string;
}

export interface UsageSummary {
  from: string;
  to: string;
  granularity: string;
  estimate: boolean;
  totals: UsageTotals;
  windows: { today: UsageTotals; d7: UsageTotals; d30: UsageTotals };
  dimensions: { keys: UsageKeyOption[]; models: string[]; providers: string[]; efforts: string[] };
  coverage: { since: string; liveSince: string };
}

export interface UsageSeries {
  id: string;
  label: string;
  values: number[];
  total: number;
}

export interface UsageTimeseries {
  from: string;
  to: string;
  granularity: string;
  metric: UsageMetric;
  estimate: boolean;
  buckets: string[];
  series: UsageSeries[];
}

export interface UsageBudget {
  usedPct: number;
  window: string;
  limit: number;
  mode: string;
}

export interface UsageLeaderboardRow extends UsageTotals {
  id: string;
  label: string;
  shareTokens: number;
  shareCost: number;
  shareWeighted: number;
  previousTotalTokens: number;
  previousEstCostUsd: number;
  /** Fractional change versus the previous window (0.25 = +25%); null when it had no usage. */
  changePct: number | null;
  last24hTokens: number;
  baseline7dDailyAvgTokens: number;
  budget: UsageBudget | null;
}

export interface UsageLeaderboard {
  from: string;
  to: string;
  estimate: boolean;
  totals: UsageTotals;
  rows: UsageLeaderboardRow[];
}

const num = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const rec = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

export const normalizeUsageTotals = (value: unknown): UsageTotals => {
  const raw = rec(value);
  return {
    requests: num(raw.requests),
    failed: num(raw.failed),
    inputTokens: num(raw.input_tokens),
    cacheReadTokens: num(raw.cache_read_tokens),
    cacheWriteTokens: num(raw.cache_write_tokens),
    outputTokens: num(raw.output_tokens),
    reasoningTokens: num(raw.reasoning_tokens),
    unclassifiedTokens: num(raw.unclassified_tokens),
    totalTokens: num(raw.total_tokens),
    weightedTokens: num(raw.weighted_tokens),
    estCostUsd: num(raw.est_cost_usd),
    unpricedTokens: num(raw.unpriced_tokens),
    unpricedModels: strings(raw.unpriced_models),
  };
};

export const normalizeUsageSummary = (value: unknown): UsageSummary => {
  const raw = rec(value);
  const windows = rec(raw.windows);
  const dimensions = rec(raw.dimensions);
  const coverage = rec(raw.coverage);
  return {
    from: str(raw.from),
    to: str(raw.to),
    granularity: str(raw.granularity),
    estimate: raw.estimate !== false,
    totals: normalizeUsageTotals(raw.totals),
    windows: {
      today: normalizeUsageTotals(windows.today),
      d7: normalizeUsageTotals(windows['7d']),
      d30: normalizeUsageTotals(windows['30d']),
    },
    dimensions: {
      keys: (Array.isArray(dimensions.keys) ? dimensions.keys : [])
        .map((item) => rec(item))
        .filter((item) => str(item.id))
        .map((item) => ({ id: str(item.id), label: str(item.label) })),
      models: strings(dimensions.models),
      providers: strings(dimensions.providers),
      efforts: strings(dimensions.efforts),
    },
    coverage: { since: str(coverage.since), liveSince: str(coverage.live_since) },
  };
};

const METRICS: readonly UsageMetric[] = [
  'total_tokens',
  'est_cost_usd',
  'requests',
  'weighted_tokens',
];

export const normalizeUsageTimeseries = (value: unknown): UsageTimeseries => {
  const raw = rec(value);
  const buckets = strings(raw.buckets);
  const metric = METRICS.find((candidate) => candidate === raw.metric) ?? 'total_tokens';
  return {
    from: str(raw.from),
    to: str(raw.to),
    granularity: str(raw.granularity),
    metric,
    estimate: raw.estimate !== false,
    buckets,
    series: (Array.isArray(raw.series) ? raw.series : [])
      .map((item) => rec(item))
      .filter((item) => str(item.id))
      .map((item) => {
        const values = Array.isArray(item.values) ? item.values.map(num) : [];
        // Buckets are dense; pad or cut defensively so every series lines up with them.
        const aligned = buckets.map((_, index) => values[index] ?? 0);
        return {
          id: str(item.id),
          label: str(item.label),
          values: aligned,
          total: num(item.total) || aligned.reduce((sum, entry) => sum + entry, 0),
        };
      }),
  };
};

const normalizeBudget = (value: unknown): UsageBudget | null => {
  if (!isRecord(value)) return null;
  return {
    usedPct: num(value.used_pct),
    window: str(value.window),
    limit: num(value.limit),
    mode: str(value.mode),
  };
};

export const normalizeUsageLeaderboard = (value: unknown): UsageLeaderboard => {
  const raw = rec(value);
  return {
    from: str(raw.from),
    to: str(raw.to),
    estimate: raw.estimate !== false,
    totals: normalizeUsageTotals(raw.totals),
    rows: (Array.isArray(raw.rows) ? raw.rows : [])
      .map((item) => rec(item))
      .filter((item) => str(item.id))
      .map((item) => {
        const previous = rec(item.previous);
        return {
          ...normalizeUsageTotals(item),
          id: str(item.id),
          label: str(item.label),
          shareTokens: num(item.share_tokens),
          shareCost: num(item.share_cost),
          shareWeighted: num(item.share_weighted),
          previousTotalTokens: num(previous.total_tokens),
          previousEstCostUsd: num(previous.est_cost_usd),
          changePct:
            typeof item.change_pct === 'number' && Number.isFinite(item.change_pct)
              ? item.change_pct
              : null,
          last24hTokens: num(item.last_24h_tokens),
          baseline7dDailyAvgTokens: num(item.baseline_7d_daily_avg_tokens),
          budget: normalizeBudget(item.budget),
        };
      }),
  };
};

const list = (values: readonly string[] | undefined): string | undefined =>
  values && values.length > 0 ? values.join(',') : undefined;

/** Query parameters shared by all three endpoints. Empty filters are left out. */
export const buildUsageStatsParams = (query: UsageStatsQuery): Record<string, string | number> => {
  const params: Record<string, string | number> = {};
  if (query.from !== undefined) params.from = Math.floor(query.from);
  if (query.to !== undefined) params.to = Math.floor(query.to);
  const keys = list(query.keys);
  const models = list(query.models);
  const providers = list(query.providers);
  const efforts = list(query.efforts);
  if (keys) params.keys = keys;
  if (models) params.models = models;
  if (providers) params.providers = providers;
  if (efforts) params.efforts = efforts;
  if (query.granularity) params.granularity = query.granularity;
  return params;
};

type RequestOptions = Pick<HttpRequestConfig, 'signal'>;

export const usageStatsApi = {
  summary: async (query: UsageStatsQuery, options?: RequestOptions): Promise<UsageSummary> =>
    normalizeUsageSummary(
      await apiClient.get(`${BASE}/summary`, { params: buildUsageStatsParams(query), ...options })
    ),

  timeseries: async (
    query: UsageStatsQuery & { groupBy: UsageGroupBy; metric: UsageMetric; top?: number },
    options?: RequestOptions
  ): Promise<UsageTimeseries> =>
    normalizeUsageTimeseries(
      await apiClient.get(`${BASE}/timeseries`, {
        params: {
          ...buildUsageStatsParams(query),
          group_by: query.groupBy,
          metric: query.metric,
          ...(query.top ? { top: query.top } : {}),
        },
        ...options,
      })
    ),

  leaderboard: async (
    query: UsageStatsQuery & {
      groupBy: Exclude<UsageGroupBy, 'none'>;
      sort: UsageMetric;
      limit?: number;
    },
    options?: RequestOptions
  ): Promise<UsageLeaderboard> =>
    normalizeUsageLeaderboard(
      await apiClient.get(`${BASE}/leaderboard`, {
        params: {
          ...buildUsageStatsParams(query),
          group_by: query.groupBy,
          sort: query.sort,
          ...(query.limit ? { limit: query.limit } : {}),
        },
        ...options,
      })
    ),
};
