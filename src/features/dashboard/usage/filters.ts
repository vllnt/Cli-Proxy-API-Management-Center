/**
 * Usage dashboard filters: the shape, the URL query-string codec and the request mapping.
 *
 * The URL is the source of truth, so a filtered view can be shared and back/forward works.
 * Only non-default values are written; unknown or malformed values fall back to defaults.
 */

import type { UsageGranularity, UsageMetric, UsageStatsQuery } from '@/services/api';

export const USAGE_RANGES = ['24h', '7d', '30d', 'custom'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

export const USAGE_GRANULARITIES = ['auto', '5m', '1h', '1d'] as const;
export type UsageGranularityChoice = (typeof USAGE_GRANULARITIES)[number];

export const USAGE_METRICS = ['tokens', 'cost', 'requests', 'weighted'] as const;
export type UsageMetricChoice = (typeof USAGE_METRICS)[number];

export const USAGE_METRIC_API: Record<UsageMetricChoice, UsageMetric> = {
  tokens: 'total_tokens',
  cost: 'est_cost_usd',
  requests: 'requests',
  weighted: 'weighted_tokens',
};

/** The panel's name for a metric the gateway reports, for data that carries its own metric. */
export const usageMetricChoiceOf = (metric: UsageMetric): UsageMetricChoice =>
  USAGE_METRICS.find((choice) => USAGE_METRIC_API[choice] === metric) ?? 'tokens';

export interface UsageFilters {
  range: UsageRange;
  /** `YYYY-MM-DD` (UTC), only used by the custom range. */
  customFrom: string;
  customTo: string;
  keys: string[];
  models: string[];
  providers: string[];
  efforts: string[];
  granularity: UsageGranularityChoice;
  metric: UsageMetricChoice;
  /** A key opened for its model and effort breakdown. */
  focus: string | null;
}

export const DEFAULT_USAGE_FILTERS: UsageFilters = {
  range: '7d',
  customFrom: '',
  customTo: '',
  keys: [],
  models: [],
  providers: [],
  efforts: [],
  granularity: 'auto',
  metric: 'tokens',
  focus: null,
};

/** Query-string names owned by this section; any other parameter is left alone. */
const PARAM = {
  range: 'range',
  from: 'from',
  to: 'to',
  keys: 'key',
  models: 'model',
  providers: 'provider',
  efforts: 'effort',
  granularity: 'gran',
  metric: 'metric',
  focus: 'focus',
} as const;

const MAX_VALUES = 50;
const MAX_VALUE_LENGTH = 128;
const MAX_RANGE_SECONDS = 400 * 86_400;
const RANGE_SECONDS: Record<Exclude<UsageRange, 'custom'>, number> = {
  '24h': 86_400,
  '7d': 7 * 86_400,
  '30d': 30 * 86_400,
};
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const pick = <T extends string>(allowed: readonly T[], value: string | null, fallback: T): T =>
  allowed.find((candidate) => candidate === value) ?? fallback;

const cleanList = (values: string[]): string[] => {
  const seen = new Set<string>();
  for (const raw of values) {
    const value = raw.trim();
    if (value && value.length <= MAX_VALUE_LENGTH) seen.add(value);
    if (seen.size >= MAX_VALUES) break;
  }
  return [...seen];
};

const dayStart = (day: string): number | null => {
  if (!DAY_PATTERN.test(day)) return null;
  const at = Date.parse(`${day}T00:00:00Z`);
  // Date.parse accepts 2026-02-31 as a rollover in some engines; require a faithful round trip.
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== day ? null : at / 1000;
};

export const parseUsageFilters = (params: URLSearchParams): UsageFilters => {
  let range = pick(USAGE_RANGES, params.get(PARAM.range), DEFAULT_USAGE_FILTERS.range);
  let customFrom = params.get(PARAM.from)?.trim() ?? '';
  let customTo = params.get(PARAM.to)?.trim() ?? '';
  if (range === 'custom') {
    const from = dayStart(customFrom);
    const to = dayStart(customTo);
    if (from === null || to === null) {
      range = DEFAULT_USAGE_FILTERS.range;
      customFrom = '';
      customTo = '';
    } else if (from > to) {
      [customFrom, customTo] = [customTo, customFrom];
    }
  } else {
    customFrom = '';
    customTo = '';
  }
  const focus = params.get(PARAM.focus)?.trim() ?? '';
  return {
    range,
    customFrom,
    customTo,
    keys: cleanList(params.getAll(PARAM.keys)),
    models: cleanList(params.getAll(PARAM.models)),
    providers: cleanList(params.getAll(PARAM.providers)),
    efforts: cleanList(params.getAll(PARAM.efforts)),
    granularity: pick(USAGE_GRANULARITIES, params.get(PARAM.granularity), 'auto'),
    metric: pick(USAGE_METRICS, params.get(PARAM.metric), 'tokens'),
    focus: focus && focus.length <= MAX_VALUE_LENGTH ? focus : null,
  };
};

/** Returns a copy of `base` with this section's parameters replaced by `filters`. */
export const writeUsageFilters = (base: URLSearchParams, filters: UsageFilters): URLSearchParams => {
  const next = new URLSearchParams(base);
  Object.values(PARAM).forEach((name) => next.delete(name));
  const defaults = DEFAULT_USAGE_FILTERS;
  if (filters.range !== defaults.range) next.set(PARAM.range, filters.range);
  if (filters.range === 'custom') {
    next.set(PARAM.from, filters.customFrom);
    next.set(PARAM.to, filters.customTo);
  }
  filters.keys.forEach((value) => next.append(PARAM.keys, value));
  filters.models.forEach((value) => next.append(PARAM.models, value));
  filters.providers.forEach((value) => next.append(PARAM.providers, value));
  filters.efforts.forEach((value) => next.append(PARAM.efforts, value));
  if (filters.granularity !== defaults.granularity) next.set(PARAM.granularity, filters.granularity);
  if (filters.metric !== defaults.metric) next.set(PARAM.metric, filters.metric);
  if (filters.focus) next.set(PARAM.focus, filters.focus);
  return next;
};

export const hasActiveUsageFilters = (filters: UsageFilters): boolean =>
  filters.keys.length + filters.models.length + filters.providers.length + filters.efforts.length >
    0 ||
  filters.range !== DEFAULT_USAGE_FILTERS.range ||
  filters.granularity !== DEFAULT_USAGE_FILTERS.granularity;

/** The key whose model and effort breakdown is shown: the opened one, or a lone key filter. */
export const resolveDrillKey = (filters: UsageFilters): string | null =>
  filters.focus ?? (filters.keys.length === 1 ? filters.keys[0] : null);

/**
 * Identity of everything a refresh asks for. Presets are relative to "now", so time is not
 * part of it: two refreshes of the same view have the same key.
 */
export const usageRequestKey = (filters: UsageFilters): string => JSON.stringify(filters);

/** Unix-second bounds of the selected range. Custom days are whole UTC days, capped at now. */
export const resolveUsageRange = (
  filters: UsageFilters,
  nowMs: number
): { from: number; to: number } => {
  const now = Math.floor(nowMs / 1000);
  if (filters.range !== 'custom') {
    return { from: now - RANGE_SECONDS[filters.range], to: now };
  }
  const start = dayStart(filters.customFrom) ?? now - RANGE_SECONDS['7d'];
  const endOfDay = (dayStart(filters.customTo) ?? now) + 86_400;
  const to = Math.max(start + 60, Math.min(endOfDay, now));
  return { from: Math.max(start, to - MAX_RANGE_SECONDS), to };
};

/** The gateway answers 400 when a range needs more buckets than this. */
export const MAX_USAGE_BUCKETS = 2000;
const BUCKET_SECONDS = { '5m': 300, '1h': 3600, '1d': 86_400 } as const;
type FixedGranularity = keyof typeof BUCKET_SECONDS;

/**
 * The fixed granularities (finest first) whose UTC-aligned buckets over `range` stay within
 * the gateway's cap. One bucket of margin covers the end of a range moving with the clock.
 */
export const usageGranularitiesFor = (range: { from: number; to: number }): FixedGranularity[] =>
  (Object.keys(BUCKET_SECONDS) as FixedGranularity[]).filter((granularity) => {
    const step = BUCKET_SECONDS[granularity];
    return Math.ceil(range.to / step) - Math.floor(range.from / step) + 1 <= MAX_USAGE_BUCKETS;
  });

/**
 * What a request asks for: the chosen granularity, or the next coarser one that fits the range
 * ("auto" is the gateway's own pick and always fits). A day always fits, since a range is
 * at most 400 days.
 */
export const effectiveUsageGranularity = (
  choice: UsageGranularityChoice,
  range: { from: number; to: number }
): UsageGranularityChoice =>
  choice === 'auto'
    ? choice
    : (usageGranularitiesFor(range).find(
        (granularity) => BUCKET_SECONDS[granularity] >= BUCKET_SECONDS[choice]
      ) ?? '1d');

export const toUsageQuery = (filters: UsageFilters, nowMs: number): UsageStatsQuery => {
  const range = resolveUsageRange(filters, nowMs);
  return {
    ...range,
    keys: filters.keys,
    models: filters.models,
    providers: filters.providers,
    efforts: filters.efforts,
    granularity: effectiveUsageGranularity(filters.granularity, range) as UsageGranularity | 'auto',
  };
};
