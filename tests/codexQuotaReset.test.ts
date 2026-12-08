import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { TFunction } from 'i18next';
import { CODEX_CONFIG } from '@/features/quota/providers/codex/data';
import { inspectCodexRouting } from '@/features/quota/providers/codex/routingSync';
import { apiCallApi, apiClient } from '@/services/api';
import * as quotaReconcile from '@/services/api/quotaReconcile';
import { CODEX_RATE_LIMIT_RESET_CREDITS_CONSUME_URL, CODEX_USAGE_URL } from '@/utils/quota';

const t = ((key: string) => key) as TFunction;
const response = (body: unknown, statusCode = 200) => ({
  statusCode,
  body,
  bodyText: JSON.stringify(body),
  header: {},
});
// Routing sync state is kept per credential, so every test uses its own.
let seq = 0;
const newFile = () => {
  seq += 1;
  return { name: `codex-test-${seq}.json`, auth_index: `test-index-${seq}`, type: 'codex' };
};
const mocks: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const mock of mocks.splice(0)) mock.mockRestore();
});

function setup(body: unknown, statusCode = 200) {
  const file = newFile();
  const calls: string[] = [];
  const request = spyOn(apiCallApi, 'request').mockImplementation(async (payload) => {
    if (payload.url === CODEX_RATE_LIMIT_RESET_CREDITS_CONSUME_URL) {
      calls.push('consume');
      return response(body, statusCode);
    }
    calls.push('read');
    return response({ credits: [] });
  });
  const reconcile = spyOn(quotaReconcile, 'reconcileQuota').mockImplementation(async (index) => {
    calls.push('reconcile');
    return {
      status: 'ok',
      outcome: 'reconciled',
      auth_index: index,
      observed_at: '2026-12-01T00:00:00Z',
      models: ['codex-test'],
      persistence: 'ok',
      remaining_quota_blocks: 0,
    } as Awaited<ReturnType<typeof quotaReconcile.reconcileQuota>>;
  });
  mocks.push(request, reconcile);
  const reset = (...creditId: [string?]) =>
    CODEX_CONFIG.resetQuota!(file, t, creditId.length ? creditId[0]! : 'selected-id');
  return { file, calls, request, reconcile, reset };
}

describe('Codex reset gateway reconcile', () => {
  test.each([undefined, '', '  '])('rejects missing credit ID %p before POST', async (id) => {
    const { calls, reset } = setup({ code: 'reset' });
    await expect(reset(id!)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  test.each(['reset', 'already_redeemed'])(
    'reconciles only after confirmed %s, before reads',
    async (code) => {
      const { file, calls, reconcile, request, reset } = setup({ code, windows_reset: 0 });
      expect((await reset()).status).toBe('success');
      const [consume] = request.mock.calls[0]!;
      expect(consume.method).toBe('POST');
      expect(JSON.parse(consume.data!)).toEqual({
        credit_id: 'selected-id',
        redeem_request_id: expect.any(String),
      });
      expect(calls.slice(0, 3)).toEqual(['consume', 'reconcile', 'read']);
      expect(reconcile).toHaveBeenCalledTimes(1);
      expect(reconcile).toHaveBeenCalledWith(file.auth_index);
      expect(inspectCodexRouting(file)).toBe('synced');
    }
  );

  test.each(['no_credit', 'nothing_to_reset', 'unknown'])(
    'does not reconcile for %s',
    async (code) => {
      const { calls, reset } = setup({ code });
      await expect(reset()).rejects.toThrow('codex_quota.reset_not_confirmed');
      expect(calls).toEqual(['consume']);
    }
  );

  test('does not reconcile on HTTP failure', async () => {
    const { calls, reset } = setup({ code: 'reset' }, 503);
    await expect(reset()).rejects.toThrow();
    expect(calls).toEqual(['consume']);
  });

  test('does not reconcile on transport failure', async () => {
    const { request, reconcile, reset } = setup({});
    request.mockRejectedValue(new Error('timeout'));
    await expect(reset()).rejects.toThrow('timeout');
    expect(reconcile).not.toHaveBeenCalled();
  });

  test('a failed reconcile is recorded, never another consume', async () => {
    const { file, request, reconcile, reset } = setup({ code: 'reset' });
    reconcile.mockRejectedValue(new Error('offline'));
    expect((await reset()).status).toBe('success');
    expect(inspectCodexRouting(file)).toBe('failed');
    expect(request.mock.calls.filter(([payload]) => payload.method === 'POST')).toHaveLength(1);
  });

  test.each(['usage', 'credits'])(
    'a %s read failing after redemption is a refresh error, not a failed reset',
    async (failed) => {
      const { request, reset } = setup({});
      request.mockImplementation(async ({ method, url }) => {
        if (method === 'POST') return response({ code: 'already_redeemed' });
        if ((url === CODEX_USAGE_URL) === (failed === 'usage')) return response({}, 503);
        return response({ rate_limit_reset_credits: { available_count: 2 } });
      });
      const outcome = await reset().then(
        (state) => state,
        (error: unknown) => error
      );
      if (outcome instanceof Error) expect(outcome.name).toBe('CodexResetRefreshError');
      else expect((outcome as { status: string }).status).toBe('success');
      expect(request.mock.calls.filter(([payload]) => payload.method === 'POST')).toHaveLength(1);
    }
  );

  test('does not reconcile after connection changes during redemption', async () => {
    const { request, reconcile, reset } = setup({ code: 'reset' });
    let current = 1;
    const revision = spyOn(apiClient, 'getConnectionRevision').mockImplementation(() => current);
    mocks.push(revision);
    request.mockImplementation(async () => {
      // The connection is replaced while the redemption is in flight.
      current = 2;
      return response({ code: 'reset' });
    });
    await expect(reset()).rejects.toThrow('session');
    expect(reconcile).not.toHaveBeenCalled();
  });
});
