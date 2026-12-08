/**
 * Loads the usage snapshot for the current filters and keeps it fresh.
 *
 * One refresh asks each endpoint once: summary, per-key leaderboard and per-key time series,
 * plus the model and effort breakdowns while a key is opened. A snapshot is applied only when
 * every request succeeded, so the page never mixes numbers from two different views.
 */

import { useCallback, useEffect, useRef } from 'react';
import { apiClient, usageStatsApi } from '@/services/api';
import { useUsageStatsStore, type UsageSnapshot } from '@/stores/useUsageStatsStore';
import type { ApiError } from '@/types';
import {
  USAGE_METRIC_API,
  resolveDrillKey,
  toUsageQuery,
  usageRequestKey,
  type UsageFilters,
} from './filters';
import { createUsageRefresher, type UsageRefresher } from './refresh';
import { USAGE_SERIES_TOP } from './stacking';

const LEADERBOARD_LIMIT = 50;
const BREAKDOWN_LIMIT = 20;
/** Typing or clicking through several filters sends one refresh, not one per change. */
const FILTER_DEBOUNCE_MS = 400;

/**
 * The gateway answers 503 for two reasons: usage stats are turned off (no `Retry-After`), or
 * its store was busy for a moment (with `Retry-After`). Only the first is a state of the page;
 * the second is a transient failure, handled like a 429.
 */
export const isUsageDisabledError = (error: unknown): boolean => {
  const failure = error as ApiError | undefined;
  return failure?.status === 503 && failure.retryAfterMs === undefined;
};

/** When several requests fail, report the one that explains the page best. */
const failureRank = (error: unknown): number => {
  if (isUsageDisabledError(error)) return 0;
  const status = (error as ApiError | undefined)?.status;
  return status === 429 || status === 503 ? 1 : 2;
};

/**
 * The failure to report when several requests failed. A `Retry-After` is a promise about the
 * gateway, not about one request, so the reported failure carries the longest wait that any
 * 429 or 503 asked for. A "turned off" 503 stays as it is: it has no wait to merge.
 */
const pickFailure = (failures: unknown[]): unknown => {
  const [chosen] = [...failures].sort((a, b) => failureRank(a) - failureRank(b));
  if (isUsageDisabledError(chosen) || typeof chosen !== 'object' || chosen === null) return chosen;
  const waits = failures
    .filter((failure) => {
      const status = (failure as ApiError | undefined)?.status;
      return status === 429 || status === 503;
    })
    .map((failure) => (failure as ApiError).retryAfterMs)
    .filter((wait): wait is number => typeof wait === 'number');
  if (waits.length === 0) return chosen;
  (chosen as ApiError).retryAfterMs = Math.max(...waits);
  return chosen;
};

export const loadUsageSnapshot = async (
  filters: UsageFilters,
  signal: AbortSignal,
  nowMs: number = Date.now()
): Promise<UsageSnapshot> => {
  const query = toUsageQuery(filters, nowMs);
  const sort = USAGE_METRIC_API[filters.metric];
  const drillKey = resolveDrillKey(filters);
  const drillQuery = { ...query, keys: drillKey ? [drillKey] : [] };

  const requests = [
    usageStatsApi.summary(query, { signal }),
    usageStatsApi.leaderboard({ ...query, groupBy: 'key', sort, limit: LEADERBOARD_LIMIT }, { signal }),
    usageStatsApi.timeseries(
      { ...query, groupBy: 'key', metric: sort, top: USAGE_SERIES_TOP },
      { signal }
    ),
    drillKey
      ? usageStatsApi.leaderboard(
          { ...drillQuery, groupBy: 'model', sort, limit: BREAKDOWN_LIMIT },
          { signal }
        )
      : null,
    drillKey
      ? usageStatsApi.leaderboard(
          { ...drillQuery, groupBy: 'effort', sort, limit: BREAKDOWN_LIMIT },
          { signal }
        )
      : null,
  ] as const;

  const settled = await Promise.allSettled(requests);
  const failures = settled
    .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    .map((result) => result.reason as unknown);
  if (failures.length > 0) throw pickFailure(failures);

  const [summary, leaderboard, timeseries, models, efforts] = settled.map(
    (result) => (result as PromiseFulfilledResult<unknown>).value
  ) as [
    UsageSnapshot['summary'],
    UsageSnapshot['leaderboard'],
    UsageSnapshot['timeseries'],
    UsageSnapshot['leaderboard'] | null,
    UsageSnapshot['leaderboard'] | null,
  ];
  return {
    summary,
    leaderboard,
    timeseries,
    drill: drillKey && models && efforts ? { key: drillKey, models, efforts } : null,
  };
};

const toFailure = (error: unknown) => ({
  status: (error as ApiError | undefined)?.status,
  message: error instanceof Error ? error.message : String(error),
});

/**
 * Starts refreshing when `enabled` turns true (the section is on screen) and stops, aborting
 * anything in flight and clearing the store, when it turns false or the page unmounts.
 */
export function useUsageStats(filters: UsageFilters, enabled: boolean) {
  const filtersRef = useRef(filters);
  const refresherRef = useRef<UsageRefresher | null>(null);
  const requestedKeyRef = useRef<string | null>(null);
  const key = usageRequestKey(filters);

  // Declared before the effect that starts the refresher: it loads immediately and must see
  // the filters of this render.
  useEffect(() => {
    filtersRef.current = filters;
  }, [filters]);

  useEffect(() => {
    if (!enabled) return;
    const store = useUsageStatsStore.getState();
    requestedKeyRef.current = usageRequestKey(filtersRef.current);
    const refresher = createUsageRefresher({
      getKey: () => usageRequestKey(filtersRef.current),
      onStart: () => useUsageStatsStore.getState().begin(),
      load: async (signal) => {
        const requestKey = usageRequestKey(filtersRef.current);
        // A snapshot from before a login switch or logout must not reach the new session.
        const revision = apiClient.getConnectionRevision();
        const loadStartSeq = useUsageStatsStore.getState().renameSeq;
        const snapshot = await loadUsageSnapshot(filtersRef.current, signal);
        if (signal.aborted || apiClient.getConnectionRevision() !== revision) return;
        useUsageStatsStore.getState().apply(snapshot, requestKey, Date.now(), loadStartSeq);
      },
      onError: (error, retryAt) => {
        const current = useUsageStatsStore.getState();
        if (isUsageDisabledError(error)) current.markDisabled(retryAt);
        else current.fail(toFailure(error), retryAt);
      },
    });
    refresherRef.current = refresher;
    return () => {
      refresher.stop();
      refresherRef.current = null;
      store.reset();
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || key === requestedKeyRef.current) return;
    const timer = window.setTimeout(() => {
      requestedKeyRef.current = key;
      refresherRef.current?.refresh();
    }, FILTER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, key]);

  const refresh = useCallback(() => refresherRef.current?.refresh(), []);
  return { refresh };
}
