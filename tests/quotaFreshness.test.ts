import { beforeEach, describe, expect, test } from 'bun:test';
import {
  QUOTA_STALE_KEEP_MS,
  isTransientQuotaFailure,
  resolveQuotaDataTimestamp,
  resolveQuotaRetryAt,
  shouldKeepQuotaAfterFailure,
  useQuotaFreshnessStore,
  type QuotaCacheNote,
} from '@/stores/useQuotaFreshnessStore';
import { apiClient, apiCallApi, runWithFreshQuotaReads } from '@/services/api';

const note = (overrides: Partial<QuotaCacheNote> = {}): QuotaCacheNote => ({
  state: 'hit',
  at: 100_000,
  ageMs: 0,
  retryAt: null,
  ...overrides,
});

describe('quota freshness rules', () => {
  test('keeps data only for transient failures, and only for a while', () => {
    const now = 1_000_000;
    expect(isTransientQuotaFailure(429)).toBe(true);
    expect(isTransientQuotaFailure(503)).toBe(true);
    expect(isTransientQuotaFailure(undefined)).toBe(true);
    expect(isTransientQuotaFailure(401)).toBe(false);
    expect(isTransientQuotaFailure(403)).toBe(false);
    expect(isTransientQuotaFailure(404)).toBe(false);
    expect(shouldKeepQuotaAfterFailure(429, now - 60_000, now)).toBe(true);
    expect(shouldKeepQuotaAfterFailure(429, now - QUOTA_STALE_KEEP_MS - 1, now)).toBe(false);
    expect(shouldKeepQuotaAfterFailure(429, undefined, now)).toBe(false);
    expect(shouldKeepQuotaAfterFailure(401, now - 1_000, now)).toBe(false);
  });

  test('dates the data by the oldest answer behind a card', () => {
    expect(resolveQuotaDataTimestamp(undefined, 5_000)).toBe(5_000);
    expect(
      resolveQuotaDataTimestamp(
        {
          usage: note({ at: 100_000, ageMs: 40_000 }),
          profile: note({ at: 100_000, ageMs: 10_000 }),
        },
        200_000
      )
    ).toBe(60_000);
  });

  test('reports the latest back-off, and none for answers that were not limited', () => {
    expect(resolveQuotaRetryAt(undefined)).toBeNull();
    expect(
      resolveQuotaRetryAt({
        usage: note({ state: 'stale', retryAt: 150_000 }),
        profile: note({ state: 'stale', retryAt: 180_000 }),
        other: note({ state: 'hit', retryAt: null }),
      })
    ).toBe(180_000);
    expect(resolveQuotaRetryAt({ usage: note({ state: 'hit' }) })).toBeNull();
  });
});

describe('gateway cache headers', () => {
  const original = apiClient.post;
  let sent: unknown[] = [];

  beforeEach(() => {
    useQuotaFreshnessStore.getState().clear();
    sent = [];
  });

  const mockGateway = (header: Record<string, string[]>) => {
    (apiClient as { post: unknown }).post = async (_url: string, payload: unknown) => {
      sent.push(payload);
      return { status_code: 200, header, body: '{}' };
    };
  };

  test('records a saved answer and its back-off for the account', async () => {
    mockGateway({
      'X-Cliproxy-Cache': ['stale'],
      'X-Cliproxy-Cache-Age': ['95'],
      'Retry-After': ['120'],
    });
    try {
      const before = Date.now();
      await apiCallApi.request({ authIndex: 'abc', method: 'GET', url: 'https://p.example/usage' });
      const saved = useQuotaFreshnessStore.getState().notes.abc?.['https://p.example/usage'];
      expect(saved?.state).toBe('stale');
      expect(saved?.ageMs).toBe(95_000);
      expect(saved?.retryAt).toBeGreaterThanOrEqual(before + 120_000);
    } finally {
      (apiClient as { post: unknown }).post = original;
    }
  });

  test('ignores answers that did not come from the cache', async () => {
    mockGateway({});
    try {
      await apiCallApi.request({ authIndex: 'abc', method: 'GET', url: 'https://p.example/usage' });
      expect(useQuotaFreshnessStore.getState().notes.abc).toBeUndefined();
    } finally {
      (apiClient as { post: unknown }).post = original;
    }
  });

  test('asks for fresh data only inside runWithFreshQuotaReads, and only for GET', async () => {
    mockGateway({});
    try {
      await apiCallApi.request({ authIndex: 'a', method: 'GET', url: 'https://p.example/usage' });
      await runWithFreshQuotaReads(async () => {
        await apiCallApi.request({ authIndex: 'a', method: 'GET', url: 'https://p.example/usage' });
        await apiCallApi.request({ authIndex: 'a', method: 'POST', url: 'https://p.example/x' });
      });
      await apiCallApi.request({ authIndex: 'a', method: 'GET', url: 'https://p.example/usage' });
      const headers = (sent as Array<{ header?: Record<string, string> }>).map(
        (payload) => payload.header?.['Cache-Control']
      );
      expect(headers).toEqual([undefined, 'no-cache', undefined, undefined]);
    } finally {
      (apiClient as { post: unknown }).post = original;
    }
  });
});
