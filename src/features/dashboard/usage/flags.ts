/**
 * Over-consumer rules and their editable thresholds.
 *
 * A key is flagged when ANY rule matches: its budget is nearly used, it takes a large share of
 * all tokens, or its last 24 hours are a multiple of its usual daily average (a spike).
 */

import type { UsageLeaderboardRow } from '@/services/api';

export interface UsageThresholds {
  /** Budget used, as a fraction (0.8 = 80%). */
  budget: number;
  /** Share of all tokens, as a fraction. */
  share: number;
  /** Last 24 hours as a multiple of the 7-day daily average. */
  spike: number;
}

export const DEFAULT_USAGE_THRESHOLDS: UsageThresholds = { budget: 0.8, share: 0.5, spike: 2 };

export type UsageFlagReason =
  | { kind: 'budget'; value: number }
  | { kind: 'share'; value: number }
  | { kind: 'spike'; value: number };

const LIMITS = {
  budget: { min: 0.05, max: 1 },
  share: { min: 0.05, max: 1 },
  spike: { min: 1.1, max: 50 },
} as const;

const clampField = (value: unknown, field: keyof UsageThresholds): number => {
  const { min, max } = LIMITS[field];
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : DEFAULT_USAGE_THRESHOLDS[field];
};

/** Accepts anything (parsed storage, form values) and returns usable thresholds. */
export const sanitizeThresholds = (input: unknown): UsageThresholds => {
  const raw = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  return {
    budget: clampField(raw.budget, 'budget'),
    share: clampField(raw.share, 'share'),
    spike: clampField(raw.spike, 'spike'),
  };
};

/**
 * Reasons this key is flagged, in rule order; empty when it is not.
 * `rowCount` is the number of keys in the view: with a single key its share is always 100%,
 * which says nothing, so the share rule needs at least two keys.
 */
export const evaluateUsageFlags = (
  row: Pick<
    UsageLeaderboardRow,
    'budget' | 'shareTokens' | 'last24hTokens' | 'baseline7dDailyAvgTokens'
  >,
  thresholds: UsageThresholds,
  rowCount: number
): UsageFlagReason[] => {
  const reasons: UsageFlagReason[] = [];
  if (row.budget && row.budget.usedPct >= thresholds.budget) {
    reasons.push({ kind: 'budget', value: row.budget.usedPct });
  }
  if (rowCount > 1 && row.shareTokens >= thresholds.share) {
    reasons.push({ kind: 'share', value: row.shareTokens });
  }
  const baseline = row.baseline7dDailyAvgTokens;
  if (baseline > 0 && row.last24hTokens >= thresholds.spike * baseline) {
    reasons.push({ kind: 'spike', value: row.last24hTokens / baseline });
  }
  return reasons;
};

export const USAGE_THRESHOLDS_STORAGE_KEY = 'usage-dashboard-thresholds';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const defaultStorage = (): StorageLike | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

/** Thresholds saved in this browser; defaults when none are saved or storage is unavailable. */
export const loadUsageThresholds = (storage: StorageLike | null = defaultStorage()): UsageThresholds => {
  try {
    const text = storage?.getItem(USAGE_THRESHOLDS_STORAGE_KEY);
    return text ? sanitizeThresholds(JSON.parse(text)) : DEFAULT_USAGE_THRESHOLDS;
  } catch {
    return DEFAULT_USAGE_THRESHOLDS;
  }
};

export const saveUsageThresholds = (
  thresholds: UsageThresholds,
  storage: StorageLike | null = defaultStorage()
): void => {
  try {
    storage?.setItem(USAGE_THRESHOLDS_STORAGE_KEY, JSON.stringify(sanitizeThresholds(thresholds)));
  } catch {
    // Private windows and blocked storage: thresholds then last for this page view only.
  }
};
