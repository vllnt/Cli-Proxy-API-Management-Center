import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_USAGE_THRESHOLDS,
  USAGE_THRESHOLDS_STORAGE_KEY,
  evaluateUsageFlags,
  loadUsageThresholds,
  sanitizeThresholds,
  saveUsageThresholds,
} from '@/features/dashboard/usage/flags';

const calm = { budget: null, shareTokens: 0.1, last24hTokens: 100, baseline7dDailyAvgTokens: 100 };
const budget = (usedPct: number) => ({ usedPct, window: 'week', limit: 1000, mode: 'enforce' });
const kinds = (row: Parameters<typeof evaluateUsageFlags>[0], rows = 4) =>
  evaluateUsageFlags(row, DEFAULT_USAGE_THRESHOLDS, rows).map((reason) => reason.kind);

describe('over-consumer flag rules', () => {
  test('defaults are 80% of budget, 50% of tokens and 2x the usual day', () => {
    expect(DEFAULT_USAGE_THRESHOLDS).toEqual({ budget: 0.8, share: 0.5, spike: 2 });
    expect(kinds(calm)).toEqual([]);
  });

  test('budget: flagged at the threshold, not below it', () => {
    expect(kinds({ ...calm, budget: budget(0.79) })).toEqual([]);
    expect(kinds({ ...calm, budget: budget(0.8) })).toEqual(['budget']);
    expect(kinds({ ...calm, budget: budget(1.4) })).toEqual(['budget']);
  });

  test('share: flagged at the threshold, not below it', () => {
    expect(kinds({ ...calm, shareTokens: 0.49 })).toEqual([]);
    expect(kinds({ ...calm, shareTokens: 0.5 })).toEqual(['share']);
  });

  test('share says nothing when there is only one key', () => {
    expect(kinds({ ...calm, shareTokens: 1 }, 1)).toEqual([]);
    expect(kinds({ ...calm, shareTokens: 1 }, 2)).toEqual(['share']);
  });

  test('spike: last 24 hours against a multiple of the daily average', () => {
    expect(kinds({ ...calm, last24hTokens: 199 })).toEqual([]);
    expect(kinds({ ...calm, last24hTokens: 200 })).toEqual(['spike']);
    const [reason] = evaluateUsageFlags({ ...calm, last24hTokens: 450 }, DEFAULT_USAGE_THRESHOLDS, 4);
    expect(reason).toEqual({ kind: 'spike', value: 4.5 });
  });

  test('spike needs a baseline: a new key is not a spike', () => {
    expect(kinds({ ...calm, last24hTokens: 900_000, baseline7dDailyAvgTokens: 0 })).toEqual([]);
  });

  test('any rule flags, and every matching reason is reported in rule order', () => {
    const row = { budget: budget(0.95), shareTokens: 0.7, last24hTokens: 1000, baseline7dDailyAvgTokens: 100 };
    expect(kinds(row)).toEqual(['budget', 'share', 'spike']);
    expect(kinds({ ...calm, shareTokens: 0.7, last24hTokens: 1000 })).toEqual(['share', 'spike']);
  });

  test('edited thresholds change the verdict', () => {
    const row = { ...calm, shareTokens: 0.3, budget: budget(0.5), last24hTokens: 150 };
    expect(kinds(row)).toEqual([]);
    const strict = { budget: 0.4, share: 0.25, spike: 1.5 };
    expect(evaluateUsageFlags(row, strict, 4).map((reason) => reason.kind)).toEqual([
      'budget',
      'share',
      'spike',
    ]);
  });
});

describe('thresholds settings', () => {
  test('anything unusable becomes a default, and numbers are clamped to sane bounds', () => {
    expect(sanitizeThresholds(null)).toEqual(DEFAULT_USAGE_THRESHOLDS);
    expect(sanitizeThresholds('x')).toEqual(DEFAULT_USAGE_THRESHOLDS);
    expect(sanitizeThresholds({ budget: 'high', share: NaN, spike: Infinity })).toEqual(DEFAULT_USAGE_THRESHOLDS);
    expect(sanitizeThresholds({ budget: 0, share: 7, spike: 0.2 })).toEqual({ budget: 0.05, share: 1, spike: 1.1 });
    expect(sanitizeThresholds({ budget: 0.6, share: 0.4, spike: 3 })).toEqual({ budget: 0.6, share: 0.4, spike: 3 });
  });

  const memoryStorage = () => {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
    };
  };

  test('saved thresholds come back after a reload', () => {
    const storage = memoryStorage();
    saveUsageThresholds({ budget: 0.6, share: 0.4, spike: 3 }, storage);
    expect(storage.map.has(USAGE_THRESHOLDS_STORAGE_KEY)).toBe(true);
    expect(loadUsageThresholds(storage)).toEqual({ budget: 0.6, share: 0.4, spike: 3 });
  });

  test('corrupt or missing storage gives the defaults', () => {
    const storage = memoryStorage();
    expect(loadUsageThresholds(storage)).toEqual(DEFAULT_USAGE_THRESHOLDS);
    storage.map.set(USAGE_THRESHOLDS_STORAGE_KEY, '{not json');
    expect(loadUsageThresholds(storage)).toEqual(DEFAULT_USAGE_THRESHOLDS);
    expect(loadUsageThresholds(null)).toEqual(DEFAULT_USAGE_THRESHOLDS);
  });

  test('storage that throws never breaks the page', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadUsageThresholds(blocked)).toEqual(DEFAULT_USAGE_THRESHOLDS);
    expect(() => saveUsageThresholds(DEFAULT_USAGE_THRESHOLDS, blocked)).not.toThrow();
  });
});
