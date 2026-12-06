import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import {
  buildUsageStatsParams,
  normalizeUsageLeaderboard,
  normalizeUsageSummary,
  normalizeUsageTimeseries,
  normalizeUsageTotals,
  usageStatsApi,
} from '@/services/api';
import { apiClient } from '@/services/api/client';
import { HttpError, httpRequest, parseRetryAfterMs } from '@/services/api/http';
import { useUsageStatsStore, type UsageSnapshot } from '@/stores/useUsageStatsStore';
import {
  BATCH,
  CI_BOT,
  TEAM_A,
  UNLABELED,
  mockUsageApi,
  rawKeyRows,
  rawLeaderboard,
  rawSummary,
  rawTimeseries,
} from './helpers/usageStats';

const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  restores.splice(0).forEach((spy) => spy.mockRestore());
  apiClient.setConfig({ apiBase: '', managementKey: '' });
  useUsageStatsStore.getState().reset();
});

describe('usage stats normalization', () => {
  test('missing or malformed counters read as zero and lists as empty', () => {
    const totals = normalizeUsageTotals({ requests: '12', total_tokens: Number.NaN, unpriced_models: [1, 'model-x'] });
    expect(totals.requests).toBe(0);
    expect(totals.totalTokens).toBe(0);
    expect(totals.estCostUsd).toBe(0);
    expect(totals.unpricedModels).toEqual(['model-x']);
    expect(normalizeUsageTotals(null).requests).toBe(0);
    const empty = normalizeUsageSummary(undefined);
    expect(empty.dimensions).toEqual({ keys: [], models: [], providers: [], efforts: [] });
    expect(empty.windows.d7.totalTokens).toBe(0);
  });

  test('the summary reads the three windows and the filter options', () => {
    const summary = normalizeUsageSummary(rawSummary());
    expect(summary.estimate).toBe(true);
    expect(summary.windows.today.totalTokens).toBe(640_000);
    expect(summary.windows.d7.estCostUsd).toBe(31.5);
    expect(summary.windows.d7.unpricedModels).toEqual(['model-x']);
    expect(summary.windows.d30.requests).toBe(4800);
    expect(summary.dimensions.keys.map((key) => key.label)).toEqual(['team-a', 'ci-bot', 'batch-jobs', '']);
    expect(summary.dimensions.models).toEqual(['model-large', 'model-small']);
    expect(summary.coverage.liveSince).toBe('2026-11-01T00:00:00Z');
  });

  test('cost is an estimate unless the gateway says otherwise', () => {
    expect(normalizeUsageSummary({}).estimate).toBe(true);
    expect(normalizeUsageSummary({ estimate: false }).estimate).toBe(false);
  });

  test('leaderboard rows keep ids and labels, and treat a missing change as "no previous usage"', () => {
    const board = normalizeUsageLeaderboard(rawLeaderboard());
    expect(board.rows.map((row) => row.id)).toEqual([TEAM_A.id, CI_BOT.id, BATCH.id, UNLABELED.id]);
    expect(board.rows.map((row) => row.label)).toEqual(['team-a', 'ci-bot', 'batch-jobs', '']);
    const [teamA, , batch] = board.rows;
    expect(teamA.shareTokens).toBe(0.62);
    expect(teamA.changePct).toBe(0.25);
    expect(teamA.budget).toEqual({ usedPct: 0.91, window: 'week', limit: 3_000_000, mode: 'enforce' });
    expect(teamA.last24hTokens).toBe(300_000);
    expect(teamA.baseline7dDailyAvgTokens).toBe(350_000);
    expect(batch.changePct).toBeNull();
    expect(batch.budget).toBeNull();
  });

  test('rows without an id are dropped, so nothing renders without an identity', () => {
    const board = normalizeUsageLeaderboard(rawLeaderboard([{ ...rawKeyRows()[0], id: '' }, 'junk', null, rawKeyRows()[1]]));
    expect(board.rows.map((row) => row.id)).toEqual([CI_BOT.id]);
  });

  test('every series lines up with the buckets, whatever the payload says', () => {
    const data = normalizeUsageTimeseries({
      ...rawTimeseries(),
      series: [
        { ...TEAM_A, values: [1, 2], total: 0 },
        { ...CI_BOT, values: [1, 2, 3, 4, 5, 6], total: 21 },
      ],
    });
    expect(data.series[0].values).toEqual([1, 2, 0, 0]);
    expect(data.series[0].total).toBe(3);
    expect(data.series[1].values).toEqual([1, 2, 3, 4]);
    expect(data.series[1].total).toBe(21);
    expect(data.metric).toBe('total_tokens');
    expect(normalizeUsageTimeseries({ ...rawTimeseries(), metric: 'bogus' }).metric).toBe('total_tokens');
  });
});

describe('usage stats requests', () => {
  test('empty filters are left out and lists are comma separated', () => {
    expect(buildUsageStatsParams({})).toEqual({});
    expect(
      buildUsageStatsParams({
        from: 1_700_000_000.9,
        to: 1_700_086_400,
        keys: ['key-0a1b2c3d', 'key-1b2c3d4e'],
        models: [],
        providers: ['provider-a'],
        efforts: ['high'],
        granularity: 'auto',
      })
    ).toEqual({
      from: 1_700_000_000,
      to: 1_700_086_400,
      keys: 'key-0a1b2c3d,key-1b2c3d4e',
      providers: 'provider-a',
      efforts: 'high',
      granularity: 'auto',
    });
  });

  test('each endpoint is called on its path with the grouping, metric and a cancel signal', async () => {
    const api = mockUsageApi();
    try {
      const controller = new AbortController();
      const query = { from: 100, to: 200, keys: [TEAM_A.id] };
      await usageStatsApi.summary(query, { signal: controller.signal });
      await usageStatsApi.timeseries({ ...query, groupBy: 'key', metric: 'est_cost_usd', top: 8 });
      await usageStatsApi.leaderboard({ ...query, groupBy: 'model', sort: 'total_tokens', limit: 20 });
      expect(api.requests.map((request) => request.path)).toEqual([
        '/observability/usage/stats/summary',
        '/observability/usage/stats/timeseries',
        '/observability/usage/stats/leaderboard',
      ]);
      expect(api.requests[0].params).toEqual({ from: 100, to: 200, keys: TEAM_A.id });
      expect(api.requests[1].params).toMatchObject({ group_by: 'key', metric: 'est_cost_usd', top: 8 });
      expect(api.requests[2].params).toMatchObject({ group_by: 'model', sort: 'total_tokens', limit: 20 });
    } finally {
      api.restore();
    }
  });
});

describe('Retry-After', () => {
  test('seconds and dates become a wait in milliseconds; anything else is ignored', () => {
    const now = Date.parse('2026-12-05T10:00:00Z');
    expect(parseRetryAfterMs('30', now)).toBe(30_000);
    expect(parseRetryAfterMs(' 0 ', now)).toBe(0);
    expect(parseRetryAfterMs('Sat, 05 Dec 2026 10:02:00 GMT', now)).toBe(120_000);
    expect(parseRetryAfterMs('Sat, 05 Dec 2026 09:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfterMs(null, now)).toBeUndefined();
    expect(parseRetryAfterMs('', now)).toBeUndefined();
    expect(parseRetryAfterMs('soon', now)).toBeUndefined();
    expect(parseRetryAfterMs('-5', now)).toBeUndefined();
  });

  test('a 429 and a 503 carry the wait through the client; a 500 without the header does not', async () => {
    const answers = [
      new Response('{"error":"slow down"}', { status: 429, headers: { 'Retry-After': '45' } }),
      new Response('{"error":"busy"}', { status: 503, headers: { 'Retry-After': '7' } }),
      new Response('{"error":"off"}', { status: 503 }),
    ];
    const spy = spyOn(globalThis, 'fetch').mockImplementation(async () => answers.shift() as Response);
    restores.push(spy);

    const failures: Array<{ status?: number; retryAfterMs?: number }> = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await apiClient.get('/observability/usage/stats/summary').catch((error: unknown) => {
        failures.push(error as { status?: number; retryAfterMs?: number });
      });
    }
    expect(failures.map((failure) => failure.status)).toEqual([429, 503, 503]);
    expect(failures.map((failure) => failure.retryAfterMs)).toEqual([45_000, 7_000, undefined]);
  });

  test('the transport error exposes the wait too', async () => {
    const spy = spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response('{}', { status: 429, headers: { 'Retry-After': '3' } })
    );
    restores.push(spy);
    const error = await httpRequest('GET', '/x').catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).retryAfterMs).toBe(3_000);
  });
});

describe('usage stats store', () => {
  const snapshotFor = (keys: Array<{ id: string; label: string }>, models: string[]): UsageSnapshot => ({
    summary: normalizeUsageSummary({
      ...rawSummary(),
      dimensions: { keys, models, providers: [], efforts: [] },
    }),
    leaderboard: normalizeUsageLeaderboard(rawLeaderboard()),
    timeseries: normalizeUsageTimeseries(rawTimeseries()),
    drill: null,
  });

  test('a snapshot clears earlier failures, and filter options pile up across views', () => {
    const store = useUsageStatsStore.getState();
    store.fail({ status: 429, message: 'slow down' }, 123);
    store.apply(snapshotFor([TEAM_A, CI_BOT], ['model-small']), 'view-1', 10);
    let state = useUsageStatsStore.getState();
    expect(state.failure).toBeNull();
    expect(state.retryAt).toBeNull();
    expect(state.updatedAt).toBe(10);

    // A narrower view lists fewer keys, but the others stay selectable.
    state.apply(snapshotFor([TEAM_A], ['model-large']), 'view-2', 20);
    state = useUsageStatsStore.getState();
    expect(state.snapshotKey).toBe('view-2');
    expect(state.options.keys.map((key) => key.label)).toEqual(['ci-bot', 'team-a']);
    expect(state.options.models).toEqual(['model-large', 'model-small']);
  });

  test('a failed refresh keeps the last snapshot, and "disabled" drops it', () => {
    const store = useUsageStatsStore.getState();
    store.begin();
    expect(useUsageStatsStore.getState().loading).toBe(true);
    store.apply(snapshotFor([TEAM_A], []), 'view-1', 10);
    store.fail({ status: 500, message: 'boom' }, 99);
    let state = useUsageStatsStore.getState();
    expect(state.snapshot).not.toBeNull();
    expect(state.loading).toBe(false);
    expect(state.failure).toEqual({ status: 500, message: 'boom' });
    expect(state.retryAt).toBe(99);

    state.markDisabled(null);
    state = useUsageStatsStore.getState();
    expect(state.disabled).toBe(true);
    expect(state.snapshot).toBeNull();
    expect(state.failure).toBeNull();

    state.reset();
    expect(useUsageStatsStore.getState().disabled).toBe(false);
    expect(useUsageStatsStore.getState().options.keys).toEqual([]);
  });
});
