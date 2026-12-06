/**
 * Freshness of quota data: when each card was last confirmed, whether the gateway is
 * serving a saved answer because the provider is rate limiting, and the last refresh
 * failure that was hidden behind kept data.
 */

import { create } from 'zustand';

export type QuotaCacheState = 'miss' | 'hit' | 'stale' | 'negative';

export interface QuotaCacheNote {
  state: QuotaCacheState;
  /** When the gateway answered, in ms. */
  at: number;
  /** How old the answer was when the gateway handed it over, in ms. */
  ageMs: number;
  /** Earliest time the gateway will ask the provider again, when it is backing off. */
  retryAt: number | null;
}

export interface QuotaRefreshFailure {
  status?: number;
  at: number;
}

/** Kept data from a transient failure stops being shown after this long. */
export const QUOTA_STALE_KEEP_MS = 30 * 60_000;

interface QuotaFreshnessState {
  notes: Record<string, Record<string, QuotaCacheNote>>;
  updatedAt: Record<string, number>;
  failures: Record<string, QuotaRefreshFailure>;
  recordNote: (authIndex: string, url: string, note: QuotaCacheNote) => void;
  markUpdated: (cacheKey: string, authIndex: string | null, now?: number) => void;
  markFailure: (cacheKey: string, failure: QuotaRefreshFailure) => void;
  clear: () => void;
}

/** Time the data on a card was actually fetched from the provider. */
export const resolveQuotaDataTimestamp = (
  notes: Record<string, QuotaCacheNote> | undefined,
  now: number
): number => {
  const values = Object.values(notes ?? {});
  if (values.length === 0) return now;
  return Math.min(...values.map((note) => note.at - note.ageMs));
};

/**
 * Latest retry time among the gateway's back-offs for one account. Every refresh replaces
 * the note of the call it repeats, so a note left behind by a recovered call never lingers.
 */
export const resolveQuotaRetryAt = (
  notes: Record<string, QuotaCacheNote> | undefined
): number | null => {
  const times = Object.values(notes ?? {})
    .filter((note) => note.retryAt !== null)
    .map((note) => note.retryAt as number);
  return times.length > 0 ? Math.max(...times) : null;
};

/** Errors worth hiding behind the last good data: the provider limiting or being unreachable. */
export const isTransientQuotaFailure = (status: number | undefined): boolean =>
  status === undefined || status === 0 || status === 429 || status >= 500;

export const shouldKeepQuotaAfterFailure = (
  status: number | undefined,
  updatedAt: number | undefined,
  now: number
): boolean =>
  isTransientQuotaFailure(status) && updatedAt !== undefined && now - updatedAt <= QUOTA_STALE_KEEP_MS;

export const useQuotaFreshnessStore = create<QuotaFreshnessState>((set) => ({
  notes: {},
  updatedAt: {},
  failures: {},
  recordNote: (authIndex, url, note) =>
    set((state) => ({
      notes: { ...state.notes, [authIndex]: { ...state.notes[authIndex], [url]: note } },
    })),
  markUpdated: (cacheKey, authIndex, now = Date.now()) =>
    set((state) => {
      const failures = { ...state.failures };
      delete failures[cacheKey];
      const dataAt = authIndex ? resolveQuotaDataTimestamp(state.notes[authIndex], now) : now;
      return { updatedAt: { ...state.updatedAt, [cacheKey]: dataAt }, failures };
    }),
  markFailure: (cacheKey, failure) =>
    set((state) => ({ failures: { ...state.failures, [cacheKey]: failure } })),
  clear: () => set({ notes: {}, updatedAt: {}, failures: {} }),
}));
