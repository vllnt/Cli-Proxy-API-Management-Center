import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TFunction } from 'i18next';
import i18n from '@/i18n';
import { CODEX_CONFIG } from '@/features/quota/providers/codex/data';
import { CodexRoutingSyncNotice } from '@/features/quota/providers/codex/CodexRoutingSyncNotice';
import {
  codexRoutingNotice,
  inspectCodexRouting,
  syncCodexRouting,
} from '@/features/quota/providers/codex/routingSync';
import { useCodexRoutingSync } from '@/features/quota/providers/codex/useCodexRoutingSync';
import { codexFixture, reconciled, stopCodexFixtures } from './helpers/codexReset';

const t = ((key: string) => key) as TFunction;
beforeAll(async () => {
  await i18n.changeLanguage('en');
});
afterEach(stopCodexFixtures);

const fixture = codexFixture;

test('a Codex reset asks the gateway to re-check routing before refreshing the quota', async () => {
  const h = fixture('codex-order');
  await CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
  expect(h.calls).toEqual(['redeem', 'reconcile', 'usage']);
  expect(inspectCodexRouting(h.file)).toBe('synced');
});

describe('every reconcile answer maps to one visible state', () => {
  test.each([
    ['reconciled', { outcome: 'reconciled' }, 200, 'synced'],
    ['unchanged (no hold existed)', { outcome: 'unchanged' }, 200, 'synced'],
    ['blocked', { outcome: 'blocked', remaining_quota_blocks: 1 }, 200, 'pending'],
    ['partly cleared', { remaining_quota_blocks: 2 }, 200, 'pending'],
    [
      'routing restored but not saved',
      { status: 'partial', runtime_applied: true, persistence: 'failed' },
      503,
      'persistence',
    ],
    [
      'not saved and still blocked',
      {
        status: 'partial',
        runtime_applied: true,
        persistence: 'failed',
        outcome: 'blocked',
        remaining_quota_blocks: 1,
      },
      503,
      'pending_persistence',
    ],
    [
      'not saved and partly cleared',
      {
        status: 'partial',
        runtime_applied: true,
        persistence: 'failed',
        remaining_quota_blocks: 2,
      },
      503,
      'pending_persistence',
    ],
    [
      'not saved, nothing to change',
      { status: 'partial', runtime_applied: true, persistence: 'failed', outcome: 'unchanged' },
      503,
      'persistence',
    ],
    ['unsupported credential', { error: 'unsupported' }, 400, 'failed'],
    ['not found', { error: 'not found' }, 404, 'failed'],
    ['stale observation', { status: 'stale', runtime_applied: false }, 409, 'failed'],
    ['provider usage unreadable', { error: 'usage read failed' }, 502, 'failed'],
    ['malformed success', { outcome: 'unknown-outcome' }, 200, 'failed'],
  ] as const)('%s', async (name, patch, status, expected) => {
    const h = fixture(`codex-state-${name.replace(/\W+/g, '-')}`);
    h.respond({ ...reconciled, auth_index: h.file.auth_index, ...patch }, status);
    const data = await CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
    // A sync outcome never hides or undoes the redemption: the quota is still refreshed.
    expect(h.calls).toEqual(['redeem', 'reconcile', 'usage']);
    expect((data as { windows: unknown[] }).windows).toHaveLength(1);
    expect(inspectCodexRouting(h.file)).toBe(expected);
  });

  test('a gateway error without a body is a sync failure, not a failed reset', async () => {
    const h = fixture('codex-state-no-body');
    h.reconcileResponse(async () => new Response(null, { status: 500 }));
    await CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
    expect(inspectCodexRouting(h.file)).toBe('failed');
    expect(h.count('redeem')).toBe(1);
  });
});

describe('retrying the sync', () => {
  test.each(['failed', 'pending', 'persistence'] as const)(
    'from %s never redeems again and settles once the gateway agrees',
    async (from) => {
      const h = fixture(`codex-retry-${from}`);
      const answers = {
        failed: [{ error: 'usage read failed' }, 502],
        pending: [{ ...reconciled, outcome: 'blocked', remaining_quota_blocks: 1 }, 200],
        persistence: [
          { ...reconciled, status: 'partial', runtime_applied: true, persistence: 'failed' },
          503,
        ],
      } as const;
      h.respond({ ...answers[from][0], auth_index: h.file.auth_index }, answers[from][1]);
      await CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
      expect(inspectCodexRouting(h.file)).toBe(from);

      // Still failing: the state is kept and nothing else is sent.
      expect(await syncCodexRouting(h.file)).toBe(from);
      h.respond({ ...reconciled, auth_index: h.file.auth_index });
      expect(await syncCodexRouting(h.file)).toBe('synced');
      expect(inspectCodexRouting(h.file)).toBe('synced');
      expect(h.calls).toEqual(['redeem', 'reconcile', 'usage', 'reconcile', 'reconcile']);
    }
  );

  test('a second sync while one is in flight sends no second request', async () => {
    const h = fixture('codex-single-flight');
    const answer = Promise.withResolvers<Response>();
    h.reconcileResponse(() => answer.promise);
    const first = syncCodexRouting(h.file);
    const second = syncCodexRouting(h.file);
    answer.resolve(Response.json({ ...reconciled, auth_index: h.file.auth_index }));
    expect(await first).toBe('synced');
    expect(await second).toBe('synced');
    expect(h.count('reconcile')).toBe(1);
  });

  test('a credential without an auth index cannot be synced', async () => {
    fixture('codex-no-index');
    expect(await syncCodexRouting({ name: 'no-index.json', type: 'codex' })).toBeUndefined();
  });
});

describe('connection changes', () => {
  test('a replaced connection during redemption sends no reconcile and refreshes nothing', async () => {
    const h = fixture('codex-switch-redeem');
    const redeem = h.holdRedeem();
    const pending = CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
    await redeem.entered;
    h.switchConnection();
    redeem.release();
    await expect(pending).rejects.toThrow('session');
    expect(h.calls).toEqual(['redeem']);
  });

  test('an old connection cannot record a sync outcome on its replacement', async () => {
    const h = fixture('codex-switch-sync');
    const entered = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<Response>();
    h.reconcileResponse(() => {
      entered.resolve();
      return answer.promise;
    });
    const pending = syncCodexRouting(h.file);
    await entered.promise;
    h.switchConnection();
    answer.resolve(Response.json({ ...reconciled, auth_index: h.file.auth_index }));
    await expect(pending).rejects.toThrow('session');
    expect(inspectCodexRouting(h.file)).toBeUndefined();
  });

  test('recorded outcomes are dropped when the connection changes', async () => {
    const h = fixture('codex-switch-drop');
    h.respond({ error: 'usage read failed' }, 502);
    await CODEX_CONFIG.resetQuota!(h.file, t, 'credit-1');
    expect(inspectCodexRouting(h.file)).toBe('failed');
    h.switchConnection();
    expect(inspectCodexRouting(h.file)).toBeUndefined();
  });
});

describe('what the user is told', () => {
  test('success is only reported when the gateway is in sync', () => {
    expect(codexRoutingNotice('synced', 'a', t, 'codex_quota.reset_success')).toEqual({
      message: 'codex_quota.reset_success',
      type: 'success',
    });
    expect(codexRoutingNotice('synced', 'a', t, 'codex_quota.sync_success').message).toBe(
      'codex_quota.sync_success'
    );
    expect(
      (['pending', 'persistence', 'failed'] as const).map(
        (state) => codexRoutingNotice(state, 'a', t, 'codex_quota.reset_success').message
      )
    ).toEqual([
      'codex_quota.routing_pending',
      'codex_quota.routing_persistence',
      'codex_quota.routing_failed',
    ]);
    expect(codexRoutingNotice('failed', 'a', t, 'codex_quota.sync_success').type).toBe('warning');
  });

  test.each([
    ['pending', 'still blocks this credential'],
    ['persistence', 'could not be saved'],
    ['pending_persistence', 'still blocks this credential'],
    ['failed', 'could not re-check routing'],
  ] as const)('the card explains the %s state and says no credit is spent', (state, phrase) => {
    const html = renderToStaticMarkup(
      createElement(CodexRoutingSyncNotice, { state, name: 'codex-a.json', className: 'notice' })
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('codex-a.json');
    expect(html).toContain(phrase);
    expect(html).toContain('no reset credit is spent');
  });

  test('a partial answer that is still blocked says so and never claims routing was restored', () => {
    const html = (state: 'persistence' | 'pending_persistence') =>
      renderToStaticMarkup(
        createElement(CodexRoutingSyncNotice, { state, name: 'a', className: 'notice' })
      );
    expect(html('pending_persistence')).toContain('could not be saved');
    expect(html('pending_persistence')).not.toMatch(/routing restored/i);
    expect(html('persistence')).toMatch(/routing restored/i);
  });

  test('nothing is shown when synced or when no reset happened', () => {
    for (const state of ['synced', undefined] as const) {
      expect(
        renderToStaticMarkup(
          createElement(CodexRoutingSyncNotice, { state, name: 'a', className: 'notice' })
        )
      ).toBe('');
    }
  });

  test.each([
    ['pending', true],
    ['persistence', true],
    ['failed', true],
    ['synced', false],
  ] as const)('the retry action is offered for %s: %s', async (state, offered) => {
    const h = fixture(`codex-offer-${state}`);
    const answers = {
      pending: [{ outcome: 'blocked', remaining_quota_blocks: 1 }, 200],
      persistence: [{ status: 'partial', runtime_applied: true, persistence: 'failed' }, 503],
      failed: [{ error: 'unavailable' }, 502],
      synced: [{}, 200],
    } as const;
    h.respond(
      { ...reconciled, auth_index: h.file.auth_index, ...answers[state][0] },
      answers[state][1]
    );
    await syncCodexRouting(h.file);
    const Probe = () => {
      const sync = useCodexRoutingSync(h.file, false, () => undefined);
      return createElement(
        'div',
        null,
        sync.canRetry ? createElement('button', null, i18n.t('codex_quota.sync_retry')) : null
      );
    };
    expect(renderToStaticMarkup(createElement(Probe)).includes('<button>Retry sync')).toBe(offered);
    expect(h.count('redeem')).toBe(0);
  });
});

describe('page wiring and locales', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

  test('both reset surfaces show the sync state, offer the retry and report through the notice', () => {
    for (const path of [
      'src/features/quota/components/QuotaCard.tsx',
      'src/features/authFiles/components/AuthFileQuotaSection.tsx',
    ]) {
      const source = read(path);
      expect(source).toContain('useCodexRoutingSync(');
      expect(source).toContain('<CodexRoutingSyncNotice');
      expect(source).toContain('codex_quota.sync_retry');
    }
    // Both surfaces reset through the shared hook, which reports the routing outcome.
    expect(read('src/features/quota/hooks/useQuotaActions.ts')).toContain('codexRoutingNotice(');
    const authFile = read('src/features/authFiles/components/AuthFileQuotaSection.tsx');
    expect(authFile).toContain('useQuotaActions(');
    expect(authFile).toContain('resetQuota(file, adapter)');
  });

  test('both surfaces withhold Reset while credits are stale or a sync runs, and say why', () => {
    for (const path of [
      'src/features/quota/components/QuotaCard.tsx',
      'src/features/authFiles/components/AuthFileQuotaSection.tsx',
    ]) {
      const source = read(path);
      expect(source).toContain('codexSync.canReset');
      expect(source).toContain('codexSync.busy');
      expect(source).toContain('creditsStale={codexSync.creditsStale}');
    }
  });

  test('a reset that failed after the credit was spent is reported as a warning, not a failure', () => {
    // The auth-file card resets through the same hook (asserted above).
    const source = read('src/features/quota/hooks/useQuotaActions.ts');
    expect(source).toContain('codexResetFailureNotice(');
    expect(source).not.toContain("t('codex_quota.reset_failed'");
  });

  test('the Codex retry refreshes the quota once instead of the wider routing reload', () => {
    const source = read('src/features/quota/components/QuotaCard.tsx');
    expect(source).toMatch(/useCodexRoutingSync\(file, [^)]*, onRefresh\)/);
  });

  test('the retry hook can only sync; it has no path to redemption', () => {
    const source = read('src/features/quota/providers/codex/useCodexRoutingSync.ts');
    expect(source).toContain('syncCodexRouting(');
    expect(source).not.toMatch(/resetQuota|consume|CODEX_CONFIG/);
  });

  test.each(['en', 'zh-CN', 'zh-TW', 'ru'])('%s defines every routing string', (locale) => {
    const codex = JSON.parse(read(`src/i18n/locales/${locale}.json`)).codex_quota;
    for (const key of [
      'routing_pending',
      'routing_persistence',
      'routing_pending_persistence',
      'routing_failed',
      'sync_success',
      'reset_refresh_failed',
      'credits_stale',
    ]) {
      expect(codex[key]).toContain('{{name}}');
    }
    expect(codex.reset_refresh_failed).toContain('{{message}}');
    for (const key of ['sync_retry', 'sync_hint']) expect(codex[key].length).toBeGreaterThan(0);
  });
});
