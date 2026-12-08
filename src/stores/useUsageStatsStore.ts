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

const relabelRows = <T extends { id: string; label: string }>(
  rows: T[],
  id: string,
  label: string
): T[] => rows.map((row) => (row.id === id ? { ...row, label } : row));

/**
 * The snapshot with one key shown under a new label ('' falls back to the id): the filter
 * options, the leaderboard and the chart series. The open key's breakdown lists models and
 * efforts, not keys, and takes its title from the leaderboard, so it has nothing to relabel.
 */
export const relabelUsageSnapshot = (
  snapshot: UsageSnapshot,
  id: string,
  label: string
): UsageSnapshot => ({
  ...snapshot,
  summary: {
    ...snapshot.summary,
    dimensions: {
      ...snapshot.summary.dimensions,
      keys: relabelRows(snapshot.summary.dimensions.keys, id, label),
    },
  },
  leaderboard: { ...snapshot.leaderboard, rows: relabelRows(snapshot.leaderboard.rows, id, label) },
  timeseries: {
    ...snapshot.timeseries,
    series: relabelRows(snapshot.timeseries.series, id, label),
  },
});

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
  /**
   * Renames made in this panel, newest first by sequence. A snapshot whose load started before a
   * rename may still carry the old label, so the rename is applied on top of it.
   */
  renames: Record<string, { label: string; seq: number }>;
  renameSeq: number;
  /** `loadStartSeq` is `renameSeq` when the load started; omitted means "after every rename". */
  apply: (snapshot: UsageSnapshot, key: string, at: number, loadStartSeq?: number) => void;
  fail: (failure: UsageFailure, retryAt: number | null) => void;
  markDisabled: (retryAt: number | null) => void;
  /** Shows a key under a new label right away, without asking the gateway again. */
  relabelKey: (id: string, label: string) => void;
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
  renames: {},
  renameSeq: 0,
};

export const useUsageStatsStore = create<UsageStatsState>((set) => ({
  ...INITIAL,
  begin: () => set({ loading: true }),
  apply: (loaded, key, at, loadStartSeq) =>
    set((state) => {
      const since = loadStartSeq ?? state.renameSeq;
      // Renames newer than the load are not in its answer yet; older ones are, so forget them.
      const renames = Object.fromEntries(
        Object.entries(state.renames).filter(([, rename]) => rename.seq > since)
      );
      const snapshot = Object.entries(renames).reduce(
        (current, [id, rename]) => relabelUsageSnapshot(current, id, rename.label),
        loaded
      );
      const { dimensions } = snapshot.summary;
      return {
        snapshot,
        renames,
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
  relabelKey: (id, label) =>
    set((state) => ({
      renameSeq: state.renameSeq + 1,
      renames: { ...state.renames, [id]: { label, seq: state.renameSeq + 1 } },
      snapshot: state.snapshot && relabelUsageSnapshot(state.snapshot, id, label),
      options: state.options.keys.some((option) => option.id === id)
        ? { ...state.options, keys: mergeKeys(state.options.keys, [{ id, label }]) }
        : state.options,
    })),
  reset: () => set({ ...INITIAL }),
}));
