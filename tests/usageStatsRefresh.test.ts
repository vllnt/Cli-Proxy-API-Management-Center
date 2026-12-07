import { afterEach, describe, expect, test } from 'bun:test';
import {
  USAGE_BACKOFF_MAX_MS,
  USAGE_REFRESH_INTERVAL_MS,
  createUsageRefresher,
  usageBackoffMs,
  type UsageRefresher,
} from '@/features/dashboard/usage/refresh';
import { DEFAULT_USAGE_FILTERS } from '@/features/dashboard/usage/filters';
import { loadUsageSnapshot } from '@/features/dashboard/usage/useUsageStats';
import { apiFailure, defaultResponder, mockUsageApi } from './helpers/usageStats';

const MINUTE = 60_000;

/** Drain every pending promise callback: a zero-delay macrotask runs after all microtasks. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

interface Pending {
  signal: AbortSignal;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/**
 * A refresher on a fake clock and a fake interval. `elapse` moves time forward and fires the
 * interval at every full period on the way, exactly as a browser timer would.
 */
function harness(
  loader: (signal: AbortSignal, pending: Pending[]) => Promise<void> = () => Promise.resolve(),
  /** Fire the first timer tick this late, as a busy browser can. */
  firstTickLateMs = 0
) {
  let lateMs = firstTickLateMs;
  const startTimes: number[] = [];
  let clock = 1_000_000;
  let hidden = false;
  let tick: (() => void) | null = null;
  let nextTick = 0;
  let period = 0;
  const visibilityListeners = new Set<() => void>();
  const pending: Pending[] = [];
  const log = { starts: 0, successes: 0, errors: [] as Array<{ error: unknown; retryAt: number | null }> };
  let key = 'view-1';
  let loads = 0;
  const loadedKeys: string[] = [];

  const refresher: UsageRefresher = createUsageRefresher({
    now: () => clock,
    getKey: () => key,
    onStart: () => {
      log.starts += 1;
      startTimes.push(clock);
    },
    onSuccess: () => {
      log.successes += 1;
    },
    onError: (error, retryAt) => {
      log.errors.push({ error, retryAt });
    },
    load: (signal) => {
      loads += 1;
      loadedKeys.push(key);
      return loader(signal, pending);
    },
    scheduler: {
      isHidden: () => hidden,
      setInterval: (callback, delay) => {
        tick = callback;
        period = delay;
        nextTick = clock + delay;
        return 'usage-timer';
      },
      clearInterval: () => {
        tick = null;
      },
      subscribeVisibility: (listener) => {
        visibilityListeners.add(listener);
        return () => {
          visibilityListeners.delete(listener);
        };
      },
    },
  });

  return {
    refresher,
    log,
    pending,
    get loads() {
      return loads;
    },
    loadedKeys,
    startTimes,
    get period() {
      return period;
    },
    get clock() {
      return clock;
    },
    get timerActive() {
      return tick !== null;
    },
    setKey: (next: string) => {
      key = next;
    },
    setHidden: (value: boolean) => {
      hidden = value;
    },
    get visibilityListeners() {
      return visibilityListeners.size;
    },
    visibilityChanged: () => [...visibilityListeners].forEach((listener) => listener()),
    async elapse(ms: number) {
      // Let the request started at creation (or by the last call) finish, as it would in
      // the milliseconds a real answer takes.
      await settle();
      const end = clock + ms;
      while (tick && nextTick + lateMs <= end) {
        clock = nextTick + lateMs;
        lateMs = 0;
        nextTick += period;
        tick();
        await settle();
      }
      clock = end;
      await settle();
    },
  };
}

const refreshers: UsageRefresher[] = [];
const track = <T extends { refresher: UsageRefresher }>(value: T): T => {
  refreshers.push(value.refresher);
  return value;
};
afterEach(() => refreshers.splice(0).forEach((refresher) => refresher.stop()));

describe('usage backoff', () => {
  test('doubles from two minutes and stops growing at fifteen', () => {
    expect([1, 2, 3, 4, 5, 9].map((failures) => usageBackoffMs(failures))).toEqual([
      2 * MINUTE,
      4 * MINUTE,
      8 * MINUTE,
      USAGE_BACKOFF_MAX_MS,
      USAGE_BACKOFF_MAX_MS,
      USAGE_BACKOFF_MAX_MS,
    ]);
  });

  test('a longer Retry-After wins, up to an hour; a shorter one never shortens the wait', () => {
    expect(usageBackoffMs(1, 10 * MINUTE)).toBe(10 * MINUTE);
    expect(usageBackoffMs(1, 30_000)).toBe(2 * MINUTE);
    expect(usageBackoffMs(1, 5 * 60 * MINUTE)).toBe(60 * MINUTE);
    expect(usageBackoffMs(1, -5)).toBe(2 * MINUTE);
  });
});

describe('usage refresher schedule', () => {
  test('loads at once, then no more than once a minute', async () => {
    const h = track(harness());
    expect(h.loads).toBe(1);
    expect(h.period).toBeGreaterThanOrEqual(MINUTE);
    expect(h.period).toBe(USAGE_REFRESH_INTERVAL_MS);
    await h.elapse(59_000);
    expect(h.loads).toBe(1);
    await h.elapse(1_000);
    expect(h.loads).toBe(2);
  });

  test('half an hour idle with the tab visible is one refresh a minute (three requests)', async () => {
    const api = mockUsageApi();
    try {
      const controller = new AbortController();
      const h = track(
        harness(async () => {
          await loadUsageSnapshot(DEFAULT_USAGE_FILTERS, controller.signal);
        })
      );
      await h.elapse(30 * MINUTE);
      // The first refresh at once plus one per minute.
      expect(h.loads).toBe(31);
      expect(api.requests).toHaveLength(31 * 3);
      // Never more than three requests in any minute window.
      const perMinute = api.requests.length / 30;
      expect(perMinute).toBeLessThan(3.2);
      expect(h.log.errors).toEqual([]);
    } finally {
      api.restore();
    }
  });

  test('a hidden tab sends nothing, however long it stays hidden', async () => {
    const h = track(harness());
    expect(h.loads).toBe(1);
    h.setHidden(true);
    await h.elapse(20 * MINUTE);
    expect(h.loads).toBe(1);
    // A visibility event that still says hidden does nothing either.
    h.visibilityChanged();
    expect(h.loads).toBe(1);
  });

  test('returning to the tab refreshes once if the data is old, and not at all if it is fresh', async () => {
    const h = track(harness());
    h.setHidden(true);
    await h.elapse(10 * MINUTE);
    h.setHidden(false);
    h.visibilityChanged();
    await settle();
    expect(h.loads).toBe(2);

    // Flipping tabs again right away must not refresh again.
    h.setHidden(true);
    h.visibilityChanged();
    h.setHidden(false);
    h.visibilityChanged();
    await settle();
    expect(h.loads).toBe(2);
  });

  test('a refresh on return to the tab is not followed by the timer a second later', async () => {
    const h = track(harness());
    expect(h.loads).toBe(1);
    h.setHidden(true);
    await h.elapse(119_000);
    expect(h.loads).toBe(1);

    h.setHidden(false);
    h.visibilityChanged();
    await settle();
    expect(h.loads).toBe(2);

    // The timer's tick at 120 s is one second after that refresh: skipped.
    await h.elapse(1_000);
    expect(h.loads).toBe(2);
    // The next tick is a full minute after the refresh on return.
    await h.elapse(60_000);
    expect(h.loads).toBe(3);
  });

  test('a manual refresh moves the next automatic one a minute out, so requests never bunch up', async () => {
    const h = track(harness());
    await h.elapse(30_000);
    h.refresher.refresh();
    expect(h.loads).toBe(2);
    // The tick at 60 s is only 30 s after the manual refresh.
    await h.elapse(30_000);
    expect(h.loads).toBe(2);
    await h.elapse(60_000);
    expect(h.loads).toBe(3);
  });

  test('every automatic request comes a full minute or more after the previous request, a manual one included', async () => {
    const h = track(harness());
    const manual = new Set<number>();
    for (const at of [30_000, 61_000, 200_000, 259_000]) {
      await h.elapse(at - (h.clock - 1_000_000));
      h.refresher.refresh();
      manual.add(h.clock);
    }
    await h.elapse(10 * MINUTE);
    const gaps = h.startTimes
      .map((at, i) => ({ at, gap: i === 0 ? Infinity : at - h.startTimes[i - 1] }))
      .filter(({ at }) => !manual.has(at));
    expect(gaps.length).toBeGreaterThan(8);
    for (const { gap } of gaps) expect(gap).toBeGreaterThanOrEqual(MINUTE);
  });

  test('a manual refresh delays the next automatic one by exactly a minute, never by two', async () => {
    const h = track(harness());
    await h.elapse(30_000);
    h.refresher.refresh();
    await h.elapse(60_000);
    expect(h.startTimes.map((at) => at - 1_000_000)).toEqual([0, 30_000, 90_000]);
  });

  test('a tick that fires late still refreshes, and the next one follows a minute after it', async () => {
    const h = track(harness(undefined, 2_000));
    await h.elapse(3 * MINUTE);
    expect(h.startTimes.map((at) => at - 1_000_000)).toEqual([0, 62_000, 122_000]);
  });

  test('a view changed while the tab is hidden sends nothing, and is fetched once the tab is back', async () => {
    const h = track(harness());
    await settle();
    expect(h.loadedKeys).toEqual(['view-1']);

    // The filter debounce fires after the person switched tabs.
    h.setKey('view-2');
    h.setHidden(true);
    h.refresher.refresh();
    h.refresher.refresh();
    expect(h.loads).toBe(1);
    expect(h.log.starts).toBe(1);

    // Back after seconds, well inside the scheduler's one-minute wait: the new view loads now.
    h.setHidden(false);
    h.visibilityChanged();
    await settle();
    expect(h.loadedKeys).toEqual(['view-1', 'view-2']);
    expect(h.log.starts).toBe(2);

    // Nothing was left over: the next visibility event sends no more.
    h.visibilityChanged();
    await settle();
    expect(h.loads).toBe(2);
  });

  test('stop clears the timer, aborts the request in flight and ignores late answers', async () => {
    const h = track(harness((signal, pending) => new Promise((resolve, reject) => pending.push({ signal, resolve, reject }))));
    expect(h.pending).toHaveLength(1);
    expect(h.visibilityListeners).toBeGreaterThan(0);
    h.refresher.stop();
    expect(h.timerActive).toBe(false);
    expect(h.visibilityListeners).toBe(0);
    expect(h.pending[0].signal.aborted).toBe(true);
    h.pending[0].reject(new DOMException('aborted', 'AbortError'));
    await settle();
    expect(h.log.errors).toEqual([]);
    expect(h.log.successes).toBe(0);
    await h.elapse(5 * MINUTE);
    expect(h.loads).toBe(1);
    h.refresher.refresh();
    expect(h.loads).toBe(1);
    expect(() => h.refresher.stop()).not.toThrow();
  });
});

describe('usage refresher coalescing', () => {
  const hang = (signal: AbortSignal, pending: Pending[]) =>
    new Promise<void>((resolve, reject) => pending.push({ signal, resolve, reject }));

  test('the same view is never requested twice at once', async () => {
    const h = track(harness(hang));
    expect(h.loads).toBe(1);
    h.refresher.refresh();
    h.refresher.refresh();
    h.refresher.refresh();
    await h.elapse(5 * MINUTE);
    expect(h.loads).toBe(1);
    expect(h.log.starts).toBe(1);

    h.pending[0].resolve();
    await settle();
    expect(h.log.successes).toBe(1);
    h.refresher.refresh();
    expect(h.loads).toBe(2);
  });

  test('a changed view replaces the old request, and the old answer is dropped', async () => {
    const h = track(harness(hang));
    h.setKey('view-2');
    h.refresher.refresh();
    expect(h.loads).toBe(2);
    expect(h.pending[0].signal.aborted).toBe(true);
    expect(h.pending[1].signal.aborted).toBe(false);

    // The old request answers late: neither a success nor an error.
    h.pending[0].resolve();
    await settle();
    expect(h.log.successes).toBe(0);

    h.pending[1].resolve();
    await settle();
    expect(h.log.successes).toBe(1);
    expect(h.log.errors).toEqual([]);
  });

  test('an aborted request that rejects is not a failure and does not back off', async () => {
    const h = track(harness(hang));
    h.setKey('view-2');
    h.refresher.refresh();
    h.pending[0].reject(apiFailure(429));
    await settle();
    expect(h.log.errors).toEqual([]);
    expect(h.refresher.getRetryAt()).toBe(0);
  });
});

describe('usage refresher failures', () => {
  test('429 waits two minutes, then four, and a success resets the wait', async () => {
    let mode: 'fail' | 'ok' = 'fail';
    const h = track(harness(() => (mode === 'fail' ? Promise.reject(apiFailure(429)) : Promise.resolve())));
    await settle();
    expect(h.loads).toBe(1);
    expect(h.log.errors).toHaveLength(1);
    expect(h.log.errors[0].retryAt).toBe(h.clock + 2 * MINUTE);
    expect(h.refresher.getRetryAt()).toBe(h.clock + 2 * MINUTE);

    // The minute ticks inside the wait send nothing, and a manual refresh is held back too.
    await h.elapse(MINUTE);
    h.refresher.refresh();
    expect(h.loads).toBe(1);

    await h.elapse(MINUTE);
    expect(h.loads).toBe(2);
    expect(h.log.errors).toHaveLength(2);
    expect(h.log.errors[1].retryAt).toBe(h.clock + 4 * MINUTE);

    mode = 'ok';
    await h.elapse(4 * MINUTE);
    expect(h.loads).toBe(3);
    expect(h.log.successes).toBe(1);
    expect(h.refresher.getRetryAt()).toBe(0);

    // The next failure starts again at two minutes.
    mode = 'fail';
    await h.elapse(MINUTE);
    expect(h.loads).toBe(4);
    expect(h.log.errors[2].retryAt).toBe(h.clock + 2 * MINUTE);
  });

  test('Retry-After on a 429 or a 503 is honored when it is longer than the backoff', async () => {
    const tooMany = track(harness(() => Promise.reject(apiFailure(429, 'slow down', 10 * MINUTE))));
    await settle();
    expect(tooMany.log.errors[0].retryAt).toBe(tooMany.clock + 10 * MINUTE);
    await tooMany.elapse(9 * MINUTE);
    expect(tooMany.loads).toBe(1);
    await tooMany.elapse(MINUTE);
    expect(tooMany.loads).toBe(2);

    const busy = track(harness(() => Promise.reject(apiFailure(503, 'busy', 5 * MINUTE))));
    await settle();
    expect(busy.log.errors[0].retryAt).toBe(busy.clock + 5 * MINUTE);
  });

  test('when several requests fail, the longest Retry-After sets the wait, whichever failure is reported', async () => {
    const api = mockUsageApi(({ path, params }) => {
      if (path.endsWith('/leaderboard')) throw apiFailure(429, 'slow down', 2_000);
      if (path.endsWith('/timeseries')) throw apiFailure(503, 'busy', 10 * MINUTE);
      return defaultResponder({ path, params });
    });
    try {
      const controller = new AbortController();
      const h = track(
        harness(async () => {
          await loadUsageSnapshot(DEFAULT_USAGE_FILTERS, controller.signal);
        })
      );
      await settle();
      expect(h.log.errors).toHaveLength(1);
      expect(h.log.errors[0].retryAt).toBe(h.clock + 10 * MINUTE);
      await h.elapse(9 * MINUTE);
      expect(h.loads).toBe(1);
      await h.elapse(MINUTE);
      expect(h.loads).toBe(2);
    } finally {
      api.restore();
    }
  });

  test('a long outage never makes more than one attempt per backoff step', async () => {
    const h = track(harness(() => Promise.reject(apiFailure(503))));
    await h.elapse(60 * MINUTE);
    // 2, 4, 8, then 15-minute steps: attempts at 0, 2, 6, 14, 29, 44, 59 minutes.
    expect(h.loads).toBe(7);
  });

  test('a network error counts as transient', async () => {
    const h = track(harness(() => Promise.reject(new Error('network down'))));
    await settle();
    expect(h.log.errors[0].retryAt).toBe(h.clock + 2 * MINUTE);
  });

  test('a rejected request (400) reports no wait and keeps the normal minute schedule', async () => {
    const h = track(harness(() => Promise.reject(apiFailure(400, 'bad request'))));
    await settle();
    expect(h.log.errors).toHaveLength(1);
    expect(h.log.errors[0].retryAt).toBeNull();
    expect(h.refresher.getRetryAt()).toBe(0);
    await h.elapse(MINUTE);
    expect(h.loads).toBe(2);
  });
});
