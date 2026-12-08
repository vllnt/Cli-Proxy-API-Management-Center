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
import { apiClient } from '@/services/api/client';
import type { AuthFileItem } from '@/types';
import {
  CODEX_RATE_LIMIT_RESET_CREDITS_CONSUME_URL,
  CODEX_RATE_LIMIT_RESET_CREDITS_URL,
  CODEX_USAGE_URL,
} from '@/utils/quota';

const t = ((key: string) => key) as TFunction;
const servers: ReturnType<typeof Bun.serve>[] = [];
beforeAll(async () => {
  await i18n.changeLanguage('en');
});
afterEach(() => {
  servers.splice(0).forEach((server) => server.stop(true));
  apiClient.setConfig({ apiBase: '', managementKey: '' });
});

const reconciled = {
  status: 'ok',
  outcome: 'reconciled',
  observed_at: '2026-12-01T00:00:00Z',
  models: ['codex-test'],
  persistence: 'ok',
  remaining_quota_blocks: 0,
};

const usage = {
  plan_type: 'plus',
  rate_limit: {
    allowed: true,
    limit_reached: false,
    primary_window: { used_percent: 0, limit_window_seconds: 18000, reset_after_seconds: 100 },
  },
};

/** Only the management/provider HTTP boundary is synthetic; the real clients run. */
function fixture(authIndex: string) {
  const calls: string[] = [];
  let reconcileResponse = async () => Response.json({ ...reconciled, auth_index: authIndex });
  let redeemGate: Promise<unknown> = Promise.resolve();
  const redeemEntered = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = (await request.json()) as Record<string, unknown>;
      if (path === '/v8/management/routing/quota/reconcile') {
        calls.push('reconcile');
        expect(body).toEqual({ auth_index: authIndex });
        return reconcileResponse();
      }
      expect(path).toBe('/v8/management/requests/api-call');
      expect(body.authIndex).toBe(authIndex);
      if (body.url === CODEX_RATE_LIMIT_RESET_CREDITS_CONSUME_URL) {
        calls.push('redeem');
        redeemEntered.resolve();
        await redeemGate;
      } else if (body.url === CODEX_USAGE_URL) calls.push('usage');
      else if (body.url !== CODEX_RATE_LIMIT_RESET_CREDITS_URL) throw new Error('unexpected url');
      const providerBody =
        body.url === CODEX_USAGE_URL ? usage : { available_count: 0, credits: [] };
      return Response.json({ status_code: 200, body: providerBody, header: {} });
    },
  });
  servers.push(server);
  apiClient.setConfig({ apiBase: server.url.origin, managementKey: 'synthetic-only' });
  const file: AuthFileItem = { name: `${authIndex}.json`, type: 'codex', auth_index: authIndex };
  return {
    file,
    calls,
    count: (name: string) => calls.filter((call) => call === name).length,
    respond: (body: unknown, status = 200) => {
      reconcileResponse = async () => Response.json(body, { status });
    },
    reconcileResponse: (response: () => Promise<Response>) => {
      reconcileResponse = response;
    },
    holdRedeem: () => {
      const gate = Promise.withResolvers<void>();
      redeemGate = gate.promise;
      return { entered: redeemEntered.promise, release: gate.resolve };
    },
    switchConnection: () =>
      apiClient.setConfig({ apiBase: server.url.origin, managementKey: 'replacement-only' }),
  };
}

test('a Codex reset asks the gateway to re-check routing before refreshing the quota', async () => {
  const h = fixture('codex-order');
  await CODEX_CONFIG.resetQuota!(h.file, t);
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
    ['unsupported credential', { error: 'unsupported' }, 400, 'failed'],
    ['not found', { error: 'not found' }, 404, 'failed'],
    ['stale observation', { status: 'stale', runtime_applied: false }, 409, 'failed'],
    ['provider usage unreadable', { error: 'usage read failed' }, 502, 'failed'],
    ['malformed success', { outcome: 'unknown-outcome' }, 200, 'failed'],
  ] as const)('%s', async (name, patch, status, expected) => {
    const h = fixture(`codex-state-${name.replace(/\W+/g, '-')}`);
    h.respond({ ...reconciled, auth_index: h.file.auth_index, ...patch }, status);
    const data = await CODEX_CONFIG.resetQuota!(h.file, t);
    // A sync outcome never hides or undoes the redemption: the quota is still refreshed.
    expect(h.calls).toEqual(['redeem', 'reconcile', 'usage']);
    expect((data as { windows: unknown[] }).windows).toHaveLength(1);
    expect(inspectCodexRouting(h.file)).toBe(expected);
  });

  test('a gateway error without a body is a sync failure, not a failed reset', async () => {
    const h = fixture('codex-state-no-body');
    h.reconcileResponse(async () => new Response(null, { status: 500 }));
    await CODEX_CONFIG.resetQuota!(h.file, t);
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
      await CODEX_CONFIG.resetQuota!(h.file, t);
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
    expect(await second).toBeUndefined();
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
    const pending = CODEX_CONFIG.resetQuota!(h.file, t);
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
    await CODEX_CONFIG.resetQuota!(h.file, t);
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
    for (const path of [
      'src/features/quota/hooks/useQuotaActions.ts',
      'src/features/authFiles/components/AuthFileQuotaSection.tsx',
    ]) {
      expect(read(path)).toContain('codexRoutingNotice(');
    }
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
      'routing_failed',
      'sync_success',
    ]) {
      expect(codex[key]).toContain('{{name}}');
    }
    for (const key of ['sync_retry', 'sync_hint']) expect(codex[key].length).toBeGreaterThan(0);
  });
});
