/**
 * Usage dashboard data: the last complete snapshot, whether a refresh is running, and how the
 * last refresh failed. A failed refresh keeps the previous snapshot so the page never swaps
 * good numbers for an error banner (same rule as the quota cards).
 */

import { create } from 'zustand';
import type { UsageKeyOption, UsageLeaderboard, UsageSummary, UsageTimeseries } from '@/services/api';

export interface UsageSnapshot {
  summary: UsageSummary;
  /** Per-key leaderboard. */
  leaderboard: UsageLeaderboard;
  timeseries: UsageTimeseries;
  /** Breakdown of one key; null when no key is opened. */
  drill: { key: string; models: UsageLeaderboard; efforts: UsageLeaderboard } | null;
}

export interface UsageFailure {
  status?: number;
  message: string;
}

/** Every filter value seen so far, so an option stays pickable after a filter narrows the data. */
export interface UsageOptions {
  keys: UsageKeyOption[];
  models: string[];
  providers: string[];
  efforts: string[];
}

const EMPTY_OPTIONS: UsageOptions = { keys: [], models: [], providers: [], efforts: [] };

const mergeStrings = (known: string[], seen: string[]): string[] =>
  [...new Set([...known, ...seen])].sort((a, b) => a.localeCompare(b));

const mergeKeys = (known: UsageKeyOption[], seen: UsageKeyOption[]): UsageKeyOption[] => {
  const byId = new Map(known.map((option) => [option.id, option]));
  seen.forEach((option) => byId.set(option.id, option));
  return [...byId.values()].sort((a, b) => (a.label || a.id).localeCompare(b.label || b.id));
};

interface UsageStatsState {
  snapshot: UsageSnapshot | null;
  /** Request key of the filters the snapshot was loaded for. */
  snapshotKey: string | null;
  updatedAt: number | null;
  loading: boolean;
  /** The gateway answered 503: usage stats are turned off. */
  disabled: boolean;
  failure: UsageFailure | null;
  /** When the next attempt is allowed after a transient failure. */
  retryAt: number | null;
  options: UsageOptions;
  begin: () => void;
  apply: (snapshot: UsageSnapshot, key: string, at: number) => void;
  fail: (failure: UsageFailure, retryAt: number | null) => void;
  markDisabled: (retryAt: number | null) => void;
  reset: () => void;
}

const INITIAL = {
  snapshot: null,
  snapshotKey: null,
  updatedAt: null,
  loading: false,
  disabled: false,
  failure: null,
  retryAt: null,
  options: EMPTY_OPTIONS,
};

export const useUsageStatsStore = create<UsageStatsState>((set) => ({
  ...INITIAL,
  begin: () => set({ loading: true }),
  apply: (snapshot, key, at) =>
    set((state) => {
      const { dimensions } = snapshot.summary;
      return {
        snapshot,
        snapshotKey: key,
        updatedAt: at,
        loading: false,
        disabled: false,
        failure: null,
        retryAt: null,
        options: {
          keys: mergeKeys(state.options.keys, dimensions.keys),
          models: mergeStrings(state.options.models, dimensions.models),
          providers: mergeStrings(state.options.providers, dimensions.providers),
          efforts: mergeStrings(state.options.efforts, dimensions.efforts),
        },
      };
    }),
  fail: (failure, retryAt) => set({ loading: false, failure, retryAt }),
  markDisabled: (retryAt) =>
    set({ loading: false, disabled: true, snapshot: null, snapshotKey: null, failure: null, retryAt }),
  reset: () => set({ ...INITIAL }),
}));
