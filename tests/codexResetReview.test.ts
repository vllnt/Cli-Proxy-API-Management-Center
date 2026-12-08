/**
 * Review follow-ups for the Codex reset: a spent credit is never reported as a failed reset,
 * resets and retries are serialized, and a retry sends nothing but the reconcile request.
 * The real hooks run (rendered once so their actions can be captured); only HTTP is synthetic.
 */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TFunction } from 'i18next';
import i18n from '@/i18n';
import { QUOTA_ADAPTERS } from '@/features/quota/providers';
import { CODEX_CONFIG } from '@/features/quota/providers/codex/data';
import {
  inspectCodexRouting,
  syncCodexRouting,
} from '@/features/quota/providers/codex/routingSync';
import { useCodexRoutingSync } from '@/features/quota/providers/codex/useCodexRoutingSync';
import { useQuotaActions } from '@/features/quota/hooks/useQuotaActions';
import { useNotificationStore, useQuotaStore } from '@/stores';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import type { AuthFileItem } from '@/types';
import { codexFixture, reconciled, stopCodexFixtures } from './helpers/codexReset';

const t = ((key: string) => key) as TFunction;
beforeAll(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => {
  stopCodexFixtures();
  useNotificationStore.setState({ notifications: [] });
});

/** Renders the hook once and hands back what it returned; actions keep working afterwards. */
function renderSync(file: AuthFileItem, onSynced: () => void = () => undefined) {
  let value!: ReturnType<typeof useCodexRoutingSync>;
  const Probe = () => {
    value = useCodexRoutingSync(file, false, onSynced);
    return null;
  };
  renderToStaticMarkup(createElement(Probe));
  return value;
}

async function confirmReset(file: AuthFileItem) {
  let actions!: ReturnType<typeof useQuotaActions>;
  const Probe = () => {
    actions = useQuotaActions(false);
    return null;
  };
  renderToStaticMarkup(createElement(Probe));
  // The Reset picker offers the credits on screen; give it one to choose.
  useQuotaStore.setState({
    codexQuota: {
      [getQuotaCacheKey(file)]: {
        status: 'success',
        windows: [],
        rateLimitResetCreditsAvailableCount: 1,
        rateLimitResetCredits: [
          { id: 'credit-1', status: 'available', grantedAt: '', expiresAt: '2099-01-01T00:00:00Z' },
        ],
      },
    },
  });
  actions.resetQuota(file, QUOTA_ADAPTERS.codex);
  await useNotificationStore.getState().confirmation.options!.onConfirm();
  return useNotificationStore.getState().notifications;
}

const unavailable = { error: 'usage read failed' };

describe('a redeemed credit is never reported as a failed reset (double-spend guard)', () => {
  test('reconcile and refresh both failing leaves the spend recorded and Reset withheld', async () => {
    const h = codexFixture('review-spent');
    h.respond(unavailable, 502);
    h.refreshStatus(502);

    const notices = await confirmReset(h.file);

    expect(h.count('redeem')).toBe(1);
    expect(notices).toHaveLength(1);
    expect(notices[0].type).toBe('warning');
    expect(notices[0].message).not.toMatch(/failed to reset/i);
    expect(notices[0].message).toContain('could not be refreshed');
    // The card still shows the old credit count, so Reset must stay hidden until a new read.
    const view = renderSync(h.file);
    expect(view.canReset).toBe(false);
    expect(view.creditsStale).toBe(true);
    expect(inspectCodexRouting(h.file)).toBe('failed');
  });

  test('a refused redemption is still reported as a failed reset and spends nothing', async () => {
    const h = codexFixture('review-not-spent');
    h.redeemStatus(429);
    const notices = await confirmReset(h.file);
    expect(notices).toHaveLength(1);
    expect(notices[0].type).toBe('error');
    expect(notices[0].message).toMatch(/failed to reset/i);
    expect(h.count('reconcile')).toBe(0);
    expect(renderSync(h.file).canReset).toBe(true);
  });

  test('Reset returns once a fresh credit count has been read', async () => {
    const h = codexFixture('review-fresh');
    h.respond(unavailable, 502);
    h.refreshStatus(502);
    await confirmReset(h.file);
    expect(renderSync(h.file).canReset).toBe(false);

    h.refreshStatus(200);
    await CODEX_CONFIG.fetchQuota(h.file, t);
    const view = renderSync(h.file);
    expect(view.canReset).toBe(true);
    expect(view.creditsStale).toBe(false);
    expect(h.count('redeem')).toBe(1);
  });

  test('a read that began before the credit was spent cannot vouch for the new count', async () => {
    const h = codexFixture('review-old-read');
    const releaseOld = h.holdUsage();
    const oldRead = CODEX_CONFIG.fetchQuota(h.file, t);
    await h.usageEntered;
    h.respond(unavailable, 502);
    h.refreshStatus(502);
    await expect(CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1')).rejects.toThrow();
    h.refreshStatus(200);
    releaseOld();
    await oldRead;
    expect(renderSync(h.file).canReset).toBe(false);
  });
});

describe('Reset and Retry sync are serialized per credential', () => {
  test('a redemption during an in-flight retry still gets a reconcile of its own', async () => {
    const h = codexFixture('review-serialize');
    const held = Promise.withResolvers<Response>();
    let first = true;
    h.reconcileResponse(() => {
      if (!first)
        return Promise.resolve(Response.json({ ...reconciled, auth_index: h.file.auth_index }));
      first = false;
      return held.promise;
    });

    const retry = syncCodexRouting(h.file);
    const reset = CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
    try {
      await h.redeemEntered;
    } finally {
      // The old request cannot vouch for a credit spent after it was sent.
      held.resolve(Response.json(unavailable, { status: 502 }));
    }
    expect(await retry).toBe('failed');
    await reset;

    expect(h.count('reconcile')).toBe(2);
    expect(h.calls.lastIndexOf('reconcile')).toBeGreaterThan(h.calls.indexOf('redeem'));
    expect(inspectCodexRouting(h.file)).toBe('synced');
  });

  test('Reset is unavailable while a sync is in flight', async () => {
    const h = codexFixture('review-busy');
    const held = Promise.withResolvers<Response>();
    h.reconcileResponse(() => held.promise);
    expect(renderSync(h.file).busy).toBe(false);
    const sync = syncCodexRouting(h.file);
    try {
      expect(renderSync(h.file).busy).toBe(true);
    } finally {
      // Never leave the request pending: a dangling sync would leak into the next test.
      held.resolve(Response.json({ ...reconciled, auth_index: h.file.auth_index }));
      await sync;
    }
    expect(renderSync(h.file).busy).toBe(false);
  });
});

describe('Retry sync only calls reconcile', () => {
  const retryAfterReset = async (id: string, answer: [unknown, number]) => {
    const h = codexFixture(id);
    h.respond(unavailable, 502);
    await CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
    expect(inspectCodexRouting(h.file)).toBe('failed');
    const before = h.requests.length;
    h.respond({ ...(answer[0] as object), auth_index: h.file.auth_index }, answer[1]);
    let refreshes = 0;
    await renderSync(h.file, () => (refreshes += 1)).retry();
    return { h, refreshes, sent: h.requests.slice(before) };
  };

  test('a failed retry makes no other request and refreshes nothing', async () => {
    const { refreshes, sent } = await retryAfterReset('review-retry-failed', [unavailable, 502]);
    expect(sent).toEqual(['reconcile']);
    expect(refreshes).toBe(0);
  });

  test('a retry the gateway still blocks refreshes nothing', async () => {
    const { refreshes, sent } = await retryAfterReset('review-retry-blocked', [
      { ...reconciled, outcome: 'blocked', remaining_quota_blocks: 1 },
      200,
    ]);
    expect(sent).toEqual(['reconcile']);
    expect(refreshes).toBe(0);
  });

  test('a confirmed sync refreshes the quota display exactly once, and never redeems', async () => {
    const { h, refreshes, sent } = await retryAfterReset('review-retry-synced', [reconciled, 200]);
    expect(sent).toEqual(['reconcile']);
    expect(refreshes).toBe(1);
    expect(h.count('redeem')).toBe(1);
  });
});
