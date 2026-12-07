/**
 * Refresh policy for the usage section.
 *
 * One interval, re-armed whenever a request starts, so an automatic refresh always comes a full
 * minute after the last request (a person's refresh included) and no tick is ever skipped. Nothing
 * is sent while the tab is hidden, identical requests are never in flight twice, a changed view
 * replaces the stale request, and transient failures (429, 5xx, network) back off exponentially and
 * honor `Retry-After`.
 */

import {
  defaultIsHidden,
  defaultSubscribeVisibility,
  type QuotaAutoRefreshSchedulerOptions,
} from '@/features/quota/hooks/useQuotaAutoRefresh';
import { isTransientQuotaFailure } from '@/stores/useQuotaFreshnessStore';
import type { ApiError } from '@/types';

/** One refresh (a handful of requests) per minute at most while the tab is visible. */
export const USAGE_REFRESH_INTERVAL_MS = 60_000;
export const USAGE_BACKOFF_MAX_MS = 15 * 60_000;
const RETRY_AFTER_MAX_MS = 60 * 60_000;
/** An automatic refresh (a timer tick, or the return to a hidden tab) never follows a request by less than this. */
const AUTOMATIC_MIN_GAP_MS = USAGE_REFRESH_INTERVAL_MS;

const defaultSetInterval = (callback: () => void, delay: number): unknown =>
  globalThis.setInterval(callback, delay);
const defaultClearInterval = (id: unknown) =>
  globalThis.clearInterval(id as ReturnType<typeof globalThis.setInterval>);

/**
 * Wait after the n-th failure in a row: 2 min, 4 min, 8 min ... capped at 15 min. A longer
 * `Retry-After` from the server wins, up to an hour.
 */
export const usageBackoffMs = (failures: number, retryAfterMs?: number): number => {
  const exponential = Math.min(
    USAGE_BACKOFF_MAX_MS,
    USAGE_REFRESH_INTERVAL_MS * 2 ** Math.max(1, failures)
  );
  const requested = Math.min(RETRY_AFTER_MAX_MS, Math.max(0, retryAfterMs ?? 0));
  return Math.max(exponential, requested);
};

export interface UsageRefresherOptions {
  /** Fetch and apply one snapshot. Rejects on failure; must stop when `signal` aborts. */
  load: (signal: AbortSignal) => Promise<void>;
  /** Identity of what a load would fetch now (the current view). */
  getKey: () => string;
  onStart?: () => void;
  onSuccess?: () => void;
  /** `retryAt` is when the next attempt is allowed, or null when the failure is not transient. */
  onError?: (error: unknown, retryAt: number | null) => void;
  now?: () => number;
  scheduler?: Pick<
    QuotaAutoRefreshSchedulerOptions,
    'isHidden' | 'setInterval' | 'clearInterval' | 'subscribeVisibility'
  >;
}

export interface UsageRefresher {
  /** Ask for a refresh now (view changed, or a person clicked). Subject to coalescing and backoff. */
  refresh: () => void;
  /** Earliest time the next request may start; 0 when none is blocked. */
  getRetryAt: () => number;
  stop: () => void;
}

const errorStatus = (error: unknown): number | undefined =>
  typeof error === 'object' && error !== null ? (error as ApiError).status : undefined;

const errorRetryAfter = (error: unknown): number | undefined =>
  typeof error === 'object' && error !== null ? (error as ApiError).retryAfterMs : undefined;

export function createUsageRefresher(options: UsageRefresherOptions): UsageRefresher {
  const { load, getKey, onStart, onSuccess, onError, now = Date.now, scheduler } = options;
  let inflight: { key: string; controller: AbortController } | null = null;
  let failures = 0;
  let blockedUntil = 0;
  let stopped = false;
  let lastStartAt: number | null = null;
  let wantedWhileHidden = false;
  const isHidden = scheduler?.isHidden ?? defaultIsHidden;
  const subscribeVisibility = scheduler?.subscribeVisibility ?? defaultSubscribeVisibility;
  const setTimer = scheduler?.setInterval ?? defaultSetInterval;
  const clearTimer = scheduler?.clearInterval ?? defaultClearInterval;
  let timerId: unknown = null;

  // (Re)start the minute timer so its next tick is a full interval from now.
  const arm = () => {
    if (timerId !== null) clearTimer(timerId);
    timerId = setTimer(() => automatic(), USAGE_REFRESH_INTERVAL_MS);
  };

  // Every request starts here, whatever asked for it, so nothing is sent from a hidden tab.
  const start = () => {
    if (stopped) return;
    if (isHidden()) {
      // Remember that the view changed or was asked for; the tab fetches it when it is back.
      wantedWhileHidden = true;
      return;
    }
    wantedWhileHidden = false;
    const key = getKey();
    if (inflight) {
      // The same request is already on its way: share it instead of sending it again.
      if (inflight.key === key) return;
      // The view changed: the old answer is no longer wanted.
      inflight.controller.abort();
      inflight = null;
    }
    if (now() < blockedUntil) return;

    const entry = { key, controller: new AbortController() };
    inflight = entry;
    lastStartAt = now();
    arm();
    onStart?.();
    load(entry.controller.signal).then(
      () => {
        if (inflight !== entry) return;
        inflight = null;
        failures = 0;
        blockedUntil = 0;
        onSuccess?.();
      },
      (error: unknown) => {
        // Replaced by a newer request or stopped: this answer is not wanted, not a failure.
        if (inflight !== entry || entry.controller.signal.aborted) return;
        inflight = null;
        const transient = isTransientQuotaFailure(errorStatus(error));
        if (transient) {
          failures += 1;
          blockedUntil = now() + usageBackoffMs(failures, errorRetryAfter(error));
        }
        onError?.(error, transient ? blockedUntil : null);
      }
    );
  };

  function automatic() {
    if (stopped || isHidden()) return;
    if (lastStartAt !== null && now() - lastStartAt < AUTOMATIC_MIN_GAP_MS) return;
    start();
  }

  // On return to the tab: a view changed while hidden is wanted at once; otherwise refresh only
  // when the last request is at least a minute old, so switching tabs never bursts.
  const stopVisibility = subscribeVisibility(() => {
    if (stopped || isHidden()) return;
    if (wantedWhileHidden) start();
    else automatic();
  });
  arm();
  start();

  return {
    refresh: () => start(),
    getRetryAt: () => blockedUntil,
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (timerId !== null) clearTimer(timerId);
      timerId = null;
      stopVisibility();
      inflight?.controller.abort();
      inflight = null;
    },
  };
}
