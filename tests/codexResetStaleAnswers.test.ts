/**
 * A reset must never be offered again from a credit count the provider gave before the credit
 * was spent, and a reset begun on one connection must never act on its replacement.
 * The gateway caches credit and usage reads, and a redemption does not clear that cache.
 * Only HTTP is synthetic; the real clients and routing state run.
 */
import { afterEach, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TFunction } from 'i18next';
import { CODEX_CONFIG } from '@/features/quota/providers/codex/data';
import {
  isCodexCreditsStale,
  subscribeCodexRouting,
  syncCodexRouting,
} from '@/features/quota/providers/codex/routingSync';
import { useCodexRoutingSync } from '@/features/quota/providers/codex/useCodexRoutingSync';
import type { AuthFileItem } from '@/types';
import { codexFixture, reconciled, stopCodexFixtures } from './helpers/codexReset';

const t = ((key: string) => key) as TFunction;
afterEach(stopCodexFixtures);

function canReset(file: AuthFileItem) {
  let value!: ReturnType<typeof useCodexRoutingSync>;
  const Probe = () => {
    value = useCodexRoutingSync(file, false, () => undefined);
    return null;
  };
  renderToStaticMarkup(createElement(Probe));
  return value.canReset;
}

test('a credit count the gateway served from its cache cannot vouch for a spent credit', async () => {
  const h = codexFixture('stale-cached-count');
  h.gatewayCache('hit');
  await CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
  expect(isCodexCreditsStale(h.file)).toBe(true);
  expect(canReset(h.file)).toBe(false);

  await CODEX_CONFIG.fetchQuota(h.file, t);
  expect(canReset(h.file)).toBe(false);

  // Only an answer the provider gave after the spend counts it.
  h.gatewayCache('miss');
  await CODEX_CONFIG.fetchQuota(h.file, t);
  expect(canReset(h.file)).toBe(true);
  expect(h.count('redeem')).toBe(1);
});

test('the quota read right after a reset asks the gateway for a fresh answer', async () => {
  const h = codexFixture('stale-fresh-after-reset');
  await CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
  expect(h.calls).toEqual(['redeem', 'reconcile', 'usage']);
  expect(h.readFreshness.length).toBeGreaterThan(0);
  expect(h.readFreshness.every((read) => read === 'fresh')).toBe(true);
});

test('a redemption answered after a connection change is not recorded on the replacement', async () => {
  const h = codexFixture('stale-switch-note');
  const redeem = h.holdRedeem();
  const pending = CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
  await redeem.entered;
  h.switchConnection();
  redeem.release();
  await expect(pending).rejects.toThrow('session');
  expect(isCodexCreditsStale(h.file)).toBe(false);
  expect(canReset(h.file)).toBe(true);
});

test('a post-reset sync waiting behind an old one sends nothing to a replacement connection', async () => {
  const h = codexFixture('stale-switch-queued-sync');
  const held = Promise.withResolvers<Response>();
  let first = true;
  h.reconcileResponse(() => {
    if (!first)
      return Promise.resolve(Response.json({ ...reconciled, auth_index: h.file.auth_index }));
    first = false;
    return held.promise;
  });

  const retry = syncCodexRouting(h.file);
  // The reset notifies once when it records the spend and once when its own sync is queued.
  const queued = Promise.withResolvers<void>();
  let afterSpend = 0;
  const unsubscribe = subscribeCodexRouting(() => {
    if (isCodexCreditsStale(h.file) && ++afterSpend === 2) queued.resolve();
  });
  const reset = CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
  try {
    await queued.promise;
  } finally {
    unsubscribe();
  }
  h.switchConnection();
  held.resolve(Response.json({ ...reconciled, auth_index: h.file.auth_index }));
  // Both settle in the same turn; observe them together so neither rejection goes unhandled.
  const [retryOutcome, resetOutcome] = await Promise.allSettled([retry, reset]);
  expect(retryOutcome.status).toBe('rejected');
  expect(String((retryOutcome as PromiseRejectedResult).reason)).toContain('session');
  expect(resetOutcome.status).toBe('rejected');
  expect(h.count('reconcile')).toBe(1);
  expect(h.calls).toEqual(['reconcile', 'redeem']);
});
