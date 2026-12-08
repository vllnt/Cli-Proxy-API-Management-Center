import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { apiClient, captureApiCallApi } from '@/services/api';
import { useQuotaStore } from '@/stores/useQuotaStore';
import { applyCodexCreditOverage } from '@/features/quota/providers/codex/creditOverage';
import type { AuthFileItem } from '@/types';

const file: AuthFileItem = {
  name: 'transport-fixture.json',
  type: 'codex',
  auth_index: 'fixture-index',
  email: 'fixture@example.invalid',
  chatgpt_account_id: 'fixture-account',
};
const feature = 'can_consume_personal_credits_chatpass';
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const restores: Array<{ mockRestore(): void }> = [];
let events: string[];

type FetchInit = RequestInit;

// A real fetch is never reachable: every test installs its own, so a transport regression
// cannot make a real request.
const installFetch = (impl: (url: string, init: FetchInit) => Promise<Response>) => {
  const spy = spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
    impl(String(input), init ?? {})
  );
  restores.push(spy);
  return spy;
};

const apiCallResponse = (headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ status_code: 200, body: JSON.stringify({ [feature]: true }) }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const unauthorized = () =>
  new Response('{}', { status: 401, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  events = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      dispatchEvent: (event: Event) => {
        events.push(event.type);
        return true;
      },
    },
  });
  useQuotaStore.getState().clearQuotaCache();
  useQuotaStore.getState().clearCodexCreditOverageOperations();
  apiClient.setConfig({ apiBase: 'https://original.invalid', managementKey: 'original-fixture' });
});

afterEach(() => {
  restores.splice(0).forEach((spy) => spy.mockRestore());
  apiClient.setConfig({ apiBase: '', managementKey: '' });
  useQuotaStore.getState().clearQuotaCache();
  useQuotaStore.getState().clearCodexCreditOverageOperations();
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

describe('Codex credit overage connection isolation', () => {
  test('pins the destination, management key and credential before asynchronous dispatch', async () => {
    const sent: Array<{ url: string; key: string | null; authIndex: unknown }> = [];
    installFetch(async (url, init) => {
      sent.push({
        url,
        key: new Headers(init.headers).get('Authorization'),
        authIndex: JSON.parse(init.body as string).authIndex,
      });
      return apiCallResponse({ 'x-cpa-version': 'old', 'x-cpa-support-plugin': 'true' });
    });
    const pending = applyCodexCreditOverage(file, true);
    apiClient.setConfig({ apiBase: 'https://replacement.invalid', managementKey: 'new-fixture' });
    expect(await pending).toEqual({ kind: 'stale' });
    expect(sent).toEqual([
      {
        url: 'https://original.invalid/v8/management/requests/api-call',
        key: 'Bearer original-fixture',
        authIndex: 'fixture-index',
      },
    ]);
    expect(events).toEqual([]);
  });

  test.each(['connection', 'session', 'ABA'])(
    'does not emit logout for a 401 after %s replacement',
    async (replacement) => {
      let started: () => void = () => {};
      const dispatched = new Promise<void>((resolve) => {
        started = resolve;
      });
      let refuse: () => void = () => {};
      installFetch(
        () =>
          new Promise<Response>((resolve) => {
            refuse = () => resolve(unauthorized());
            started();
          })
      );
      const pending = applyCodexCreditOverage(file, true);
      await dispatched;
      if (replacement === 'session') {
        useQuotaStore.getState().clearQuotaCache();
      } else {
        apiClient.setConfig({
          apiBase: 'https://replacement.invalid',
          managementKey: 'new-fixture',
        });
        if (replacement === 'ABA') {
          apiClient.setConfig({
            apiBase: 'https://original.invalid',
            managementKey: 'original-fixture',
          });
        }
      }
      refuse();
      expect(await pending).toEqual({ kind: 'stale' });
      expect(events).toEqual([]);
      expect(useQuotaStore.getState().codexCreditOverage).toEqual({});
    }
  );

  test('still emits logout for a current management 401', async () => {
    installFetch(async () => unauthorized());
    const outcome = await applyCodexCreditOverage(file, true);
    expect(outcome.kind).toBe('failed');
    expect(events).toEqual(['unauthorized']);
  });

  test('retains current version/plugin events and configured timeout in a captured client', async () => {
    apiClient.setConfig({
      apiBase: 'https://original.invalid',
      managementKey: 'original-fixture',
      timeout: 45000,
    });
    const timeout = spyOn(AbortSignal, 'timeout');
    restores.push(timeout);
    installFetch(async () =>
      apiCallResponse({ 'x-cpa-version': 'fixture-version', 'x-cpa-support-plugin': 'true' })
    );
    const result = await captureApiCallApi().request({
      method: 'PATCH',
      url: 'https://chatgpt.com/fixture',
    });
    expect(timeout).toHaveBeenCalledWith(45000);
    expect(result.body).toEqual({ [feature]: true });
    expect(events).toEqual(['server-version-update', 'server-plugin-support-update']);
  });
});
