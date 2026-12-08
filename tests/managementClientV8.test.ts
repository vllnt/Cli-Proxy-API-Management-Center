import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { apiClient } from '../src/services/api/client';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
afterEach(() => {
  apiClient.setConfig({ apiBase: '', managementKey: '' });
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

test('captured mutation transport also suppresses events when its session expires on the same connection', async () => {
  const events: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      dispatchEvent: (event: Event) => {
        events.push(event.type);
        return true;
      },
    },
  });
  apiClient.setConfig({ apiBase: 'https://proxy.invalid', managementKey: 'fixture-only' });
  let current = true;
  const captured = apiClient.captureConnection(() => current);
  current = false;
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response('{}', {
        status: 200,
        headers: { 'x-cpa-version': 'stale', 'x-cpa-support-plugin': 'true' },
      })
  );
  try {
    await captured.post('/requests/api-call', {});
    fetchSpy.mockImplementation(async () => new Response('{}', { status: 401 }));
    await expect(captured.post('/requests/api-call', {})).rejects.toThrow();
  } finally {
    fetchSpy.mockRestore();
  }
  expect(events).toEqual([]);
});

test('captured mutation transport preserves the configured timeout', async () => {
  apiClient.setConfig({
    apiBase: 'https://proxy.invalid',
    managementKey: 'fixture-only',
    timeout: 45000,
  });
  const captured = apiClient.captureConnection();
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    async () => new Response('{}', { status: 200 })
  );
  const timeout = spyOn(AbortSignal, 'timeout');
  try {
    await captured.post('/requests/api-call', {});
    expect(timeout).toHaveBeenCalledWith(45000);
  } finally {
    timeout.mockRestore();
    fetchSpy.mockRestore();
  }
});

describe('v8 management transport', () => {
  test('uses the v8 prefix, bearer authentication and bare JSON scalar writes', async () => {
    apiClient.setConfig({
      apiBase: 'https://proxy.invalid/gateway/v8/management',
      managementKey: 'fixture-only',
    });
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response('{"status":"ok"}', { status: 200 })
    );
    try {
      await apiClient.put('/config/observability/logs/debug', false);
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      const headers = new Headers(init.headers);
      expect(url).toBe('https://proxy.invalid/gateway/v8/management/config/observability/logs/debug');
      expect(init.method).toBe('PUT');
      expect(headers.get('Authorization')).toBe('Bearer fixture-only');
      expect(headers.get('Content-Type')).toBe('application/json');
      expect(init.body).toBe('false');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test('retains backend version and plugin support events', async () => {
    const events: Event[] = [];
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        dispatchEvent: (event: Event) => {
          events.push(event);
          return true;
        },
      },
    });
    apiClient.setConfig({ apiBase: 'http://proxy.invalid', managementKey: 'fixture-only' });
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response('{}', {
          status: 200,
          headers: { 'x-cpa-version': 'v8.0.3', 'x-cpa-support-plugin': 'true' },
        })
    );
    try {
      await apiClient.get('/config');
    } finally {
      fetchSpy.mockRestore();
    }
    expect(events.map((event) => event.type)).toEqual([
      'server-version-update',
      'server-plugin-support-update',
    ]);
    expect((events[0] as CustomEvent).detail.version).toBe('v8.0.3');
    expect((events[1] as CustomEvent).detail.supportsPlugin).toBe(true);
  });
});

test('captured SIWC transport keeps original credentials and suppresses stale events, including ABA', async () => {
  const events: Event[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      dispatchEvent: (event: Event) => {
        events.push(event);
        return true;
      },
    },
  });
  apiClient.setConfig({ apiBase: 'https://original.invalid', managementKey: 'original-fixture' });
  const captured = apiClient.captureConnection();
  apiClient.setConfig({ apiBase: 'https://new.invalid', managementKey: 'new-fixture' });
  const staleHeaders = { 'x-cpa-version': 'old', 'x-cpa-support-plugin': 'true' };
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    async () => new Response('{}', { status: 200, headers: staleHeaders })
  );
  try {
    await captured.delete('/oauth/session', { params: { state: 'original-session' } });
    apiClient.setConfig({ apiBase: 'https://original.invalid', managementKey: 'original-fixture' });
    await captured.delete('/oauth/session', { params: { state: 'original-session' } });
    expect(events).toEqual([]);
    for (const [url, init] of fetchSpy.mock.calls as [string, RequestInit][]) {
      expect(url).toBe('https://original.invalid/v8/management/oauth/session?state=original-session');
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer original-fixture');
    }
    fetchSpy.mockImplementation(async () => new Response('{}', { status: 401 }));
    await expect(captured.delete('/oauth/session')).rejects.toThrow();
  } finally {
    fetchSpy.mockRestore();
  }
  expect(events).toEqual([]);
});

test('late default-client responses keep their result but emit no events after ABA', async () => {
  const events: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { dispatchEvent: (event: Event) => events.push(event.type) },
  });
  const original = { apiBase: 'https://original.invalid', managementKey: 'fixture' };
  apiClient.setConfig(original);
  const release = Promise.withResolvers<void>();
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    await release.promise;
    if (String(url).endsWith('/unauthorized')) return new Response('{}', { status: 401 });
    return new Response('original', {
      status: 200,
      headers: { 'x-cpa-version': 'old', 'x-cpa-support-plugin': 'true' },
    });
  });
  try {
    const success = apiClient.get('/config');
    const failure = apiClient.get('/unauthorized');
    apiClient.setConfig({ ...original, managementKey: 'other' });
    apiClient.setConfig(original);
    release.resolve();
    expect(await success).toBe('original');
    await expect(failure).rejects.toMatchObject({ status: 401 });
  } finally {
    fetchSpy.mockRestore();
  }
  expect(events).toEqual([]);
});
