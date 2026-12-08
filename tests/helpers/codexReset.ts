import { expect } from 'bun:test';
import { apiClient } from '@/services/api/client';
import type { AuthFileItem } from '@/types';
import {
  CODEX_RATE_LIMIT_RESET_CREDITS_CONSUME_URL,
  CODEX_RATE_LIMIT_RESET_CREDITS_URL,
  CODEX_USAGE_URL,
} from '@/utils/quota';

export const reconciled = {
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

const servers: ReturnType<typeof Bun.serve>[] = [];

export function stopCodexFixtures() {
  servers.splice(0).forEach((server) => server.stop(true));
  apiClient.setConfig({ apiBase: '', managementKey: '' });
}

/**
 * Only the management/provider HTTP boundary is synthetic; the real clients run.
 * `calls` keeps redeem / reconcile / usage in arrival order; `requests` also lists credit reads.
 */
export function codexFixture(authIndex: string) {
  const calls: string[] = [];
  const requests: string[] = [];
  let reconcileResponse = async () => Response.json({ ...reconciled, auth_index: authIndex });
  let redeemGate: Promise<unknown> = Promise.resolve();
  let usageGate: Promise<unknown> | null = null;
  let refreshStatus = 200;
  let redeemStatus = 200;
  let readCacheHeader: Record<string, string[]> = {};
  const readFreshness: string[] = [];
  const redeemEntered = Promise.withResolvers<void>();
  const usageEntered = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = (await request.json()) as Record<string, unknown>;
      if (path === '/v8/management/routing/quota/reconcile') {
        calls.push('reconcile');
        requests.push('reconcile');
        expect(body).toEqual({ auth_index: authIndex });
        return reconcileResponse();
      }
      expect(path).toBe('/v8/management/requests/api-call');
      expect(body.authIndex).toBe(authIndex);
      if (body.url === CODEX_RATE_LIMIT_RESET_CREDITS_CONSUME_URL) {
        calls.push('redeem');
        requests.push('redeem');
        redeemEntered.resolve();
        await redeemGate;
        return Response.json({
          status_code: redeemStatus,
          body: redeemStatus === 200 ? { code: 'reset' } : { error: 'no credit' },
          header: {},
        });
      }
      const isUsage = body.url === CODEX_USAGE_URL;
      if (!isUsage && body.url !== CODEX_RATE_LIMIT_RESET_CREDITS_URL) {
        throw new Error('unexpected url');
      }
      requests.push(isUsage ? 'usage' : 'credits');
      const sent = (body.header ?? {}) as Record<string, string>;
      readFreshness.push(sent['Cache-Control'] === 'no-cache' ? 'fresh' : 'any');
      if (isUsage) {
        calls.push('usage');
        usageEntered.resolve();
        const gate = usageGate;
        usageGate = null;
        await gate;
      }
      return Response.json({
        status_code: refreshStatus,
        body:
          refreshStatus === 200
            ? isUsage
              ? usage
              : { available_count: 0, credits: [] }
            : { error: 'unavailable' },
        header: readCacheHeader,
      });
    },
  });
  servers.push(server);
  apiClient.setConfig({ apiBase: server.url.origin, managementKey: 'synthetic-only' });
  const file: AuthFileItem = { name: `${authIndex}.json`, type: 'codex', auth_index: authIndex };
  return {
    file,
    calls,
    requests,
    /** Per usage/credit read: 'fresh' when it asked the gateway to skip its cache. */
    readFreshness,
    redeemEntered: redeemEntered.promise,
    usageEntered: usageEntered.promise,
    count: (name: string) => calls.filter((call) => call === name).length,
    respond: (body: unknown, status = 200) => {
      reconcileResponse = async () => Response.json(body, { status });
    },
    reconcileResponse: (response: () => Promise<Response>) => {
      reconcileResponse = response;
    },
    /** The upstream answer to the redemption itself (200 spends a credit). */
    redeemStatus: (status: number) => {
      redeemStatus = status;
    },
    /** Usage and credit reads answer with this upstream status (200 restores them). */
    refreshStatus: (status: number) => {
      refreshStatus = status;
    },
    holdRedeem: () => {
      const gate = Promise.withResolvers<void>();
      redeemGate = gate.promise;
      return { entered: redeemEntered.promise, release: gate.resolve };
    },
    /** Usage and credit reads say the gateway answered from its cache (hit/stale) or not (miss). */
    gatewayCache: (state: 'miss' | 'hit' | 'stale', ageSeconds = 5) => {
      readCacheHeader = {
        'X-Cliproxy-Cache': [state],
        'X-Cliproxy-Cache-Age': [String(state === 'miss' ? 0 : ageSeconds)],
      };
    },
    /** Holds only the next usage read. */
    holdUsage: () => {
      const gate = Promise.withResolvers<void>();
      usageGate = gate.promise;
      return gate.resolve;
    },
    switchConnection: () =>
      apiClient.setConfig({ apiBase: server.url.origin, managementKey: 'replacement-only' }),
  };
}
