import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import {
  apiKeyId,
  apiKeyNamesApi,
  isApiKeyId,
  isValidApiKeyName,
} from '../src/services/api/apiKeyNames';
import { apiClient } from '../src/services/api/client';

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));

const mock = (method: 'get' | 'patch' | 'delete', value: unknown = {}) => {
  const spy = spyOn(apiClient, method).mockResolvedValue(value as never);
  spies.push(spy);
  return spy;
};

const rejection = (status: number, apiCode?: string) =>
  Object.assign(new Error(`HTTP ${status}`), { status, apiCode });

// printf '%s' 'fixture-key-alpha' | sha256sum  -> cc71af0c8927d10d...
// printf '%s' 'fixture-key-beta'  | sha256sum  -> 519f17fe41d5ea5f...
// printf '%s' 'é key'             | sha256sum  -> 0f3ea53ce521f2cb...
describe('apiKeyId', () => {
  test('is key- plus the first 8 hex digits of the key sha256', () => {
    expect(apiKeyId('fixture-key-alpha')).toBe('key-cc71af0c');
    expect(apiKeyId('fixture-key-beta')).toBe('key-519f17fe');
  });

  test('hashes the UTF-8 bytes of the trimmed key', () => {
    expect(apiKeyId('é key')).toBe('key-0f3ea53c');
    expect(apiKeyId('  fixture-key-alpha\n')).toBe(apiKeyId('fixture-key-alpha'));
  });

  test('does not need Web Crypto or a secure context', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    try {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
      expect(apiKeyId('fixture-key-alpha')).toBe('key-cc71af0c');
    } finally {
      if (original) Object.defineProperty(globalThis, 'crypto', original);
      else Reflect.deleteProperty(globalThis, 'crypto');
    }
  });

  test('always yields an id the server accepts', () => {
    expect(isApiKeyId(apiKeyId('fixture-key-alpha'))).toBe(true);
    expect(isApiKeyId(apiKeyId(''))).toBe(true);
  });
});

describe('key id and name validation', () => {
  test('an id is key- plus exactly 8 lowercase hex digits', () => {
    for (const id of ['key-0a1b2c3d', 'key-00000000']) expect(isApiKeyId(id)).toBe(true);
    for (const id of [
      '',
      'no-key',
      'unknown-0a1b',
      'key-0A1B2C3D',
      'key-0a1b2c3',
      'key-0a1b2c3d4',
      ' key-0a1b2c3d',
      'key-0a1b2c3d\n',
      'fixture-key-alpha',
    ]) {
      expect(isApiKeyId(id)).toBe(false);
    }
  });

  test('a name is 1 to 64 characters, trimmed, without control characters', () => {
    expect(isValidApiKeyName('build box')).toBe(true);
    expect(isValidApiKeyName('a'.repeat(64))).toBe(true);
    // Characters, not UTF-16 units: 64 astral characters are 128 units.
    expect(isValidApiKeyName('😀'.repeat(64))).toBe(true);
    expect(isValidApiKeyName('😀'.repeat(65))).toBe(false);
    expect(isValidApiKeyName('a'.repeat(65))).toBe(false);
    expect(isValidApiKeyName('')).toBe(false);
    expect(isValidApiKeyName(' padded ')).toBe(false);
    expect(isValidApiKeyName('two\nlines')).toBe(false);
    expect(isValidApiKeyName('tab\there')).toBe(false);
    expect(isValidApiKeyName('bell\u0007')).toBe(false);
    expect(isValidApiKeyName('del\u007f')).toBe(false);
  });
});

describe('apiKeyNamesApi', () => {
  test('list reads the names map and defaults to empty when the server has none', async () => {
    const get = mock('get', { 'key-0a1b2c3d': 'build box' });
    expect(await apiKeyNamesApi.list()).toEqual({ 'key-0a1b2c3d': 'build box' });
    expect(get).toHaveBeenCalledWith('/config/access/api-key-names');

    get.mockRejectedValue(rejection(404, 'not_found'));
    expect(await apiKeyNamesApi.list()).toEqual({});
  });

  test('list does not hide a missing route or other failures', async () => {
    const get = mock('get');
    get.mockRejectedValue(rejection(404));
    await expect(apiKeyNamesApi.list()).rejects.toMatchObject({ status: 404 });
    get.mockRejectedValue(rejection(500, 'internal'));
    await expect(apiKeyNamesApi.list()).rejects.toMatchObject({ status: 500 });
  });

  test('list keeps only well-formed entries', async () => {
    mock('get', {
      'key-0a1b2c3d': 'kept',
      'key-1b2c3d4e': '   ',
      'key-2c3d4e5f': 7,
      'fixture-key-alpha': 'raw key as id',
    });
    expect(await apiKeyNamesApi.list()).toEqual({ 'key-0a1b2c3d': 'kept' });
    mock('get', ['key-0a1b2c3d']);
    expect(await apiKeyNamesApi.list()).toEqual({});
    mock('get', null);
    expect(await apiKeyNamesApi.list()).toEqual({});
  });

  test('set patches one id with the trimmed name', async () => {
    const patch = mock('patch');
    await apiKeyNamesApi.set('key-0a1b2c3d', '  build box ');
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith('/config/access/api-key-names', {
      'key-0a1b2c3d': 'build box',
    });
  });

  test('set rejects an invalid id or name before any request', async () => {
    const patch = mock('patch');
    await expect(apiKeyNamesApi.set('fixture-key-alpha', 'name')).rejects.toBeInstanceOf(
      RangeError
    );
    await expect(apiKeyNamesApi.set('key-0A1B2C3D', 'name')).rejects.toBeInstanceOf(RangeError);
    await expect(apiKeyNamesApi.set('key-0a1b2c3d', '   ')).rejects.toBeInstanceOf(RangeError);
    await expect(apiKeyNamesApi.set('key-0a1b2c3d', 'a'.repeat(65))).rejects.toBeInstanceOf(
      RangeError
    );
    await expect(apiKeyNamesApi.set('key-0a1b2c3d', 'bad\nname')).rejects.toBeInstanceOf(
      RangeError
    );
    expect(patch).not.toHaveBeenCalled();
  });

  test('set passes a server rejection on', async () => {
    mock('patch').mockRejectedValue(rejection(422, 'invalid_config'));
    await expect(apiKeyNamesApi.set('key-0a1b2c3d', 'name')).rejects.toMatchObject({
      status: 422,
    });
  });

  test('clear deletes one id', async () => {
    const del = mock('delete');
    await apiKeyNamesApi.clear('key-0a1b2c3d');
    expect(del).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledWith('/config/access/api-key-names/key-0a1b2c3d');
  });

  test('clear treats an already absent name as cleared, but not other failures', async () => {
    const del = mock('delete');
    del.mockRejectedValue(rejection(404, 'not_found'));
    await apiKeyNamesApi.clear('key-0a1b2c3d');
    del.mockRejectedValue(rejection(404));
    await expect(apiKeyNamesApi.clear('key-0a1b2c3d')).rejects.toMatchObject({ status: 404 });
    del.mockRejectedValue(rejection(500, 'internal'));
    await expect(apiKeyNamesApi.clear('key-0a1b2c3d')).rejects.toMatchObject({ status: 500 });
  });

  test('clear rejects an invalid id before any request, so a path cannot be injected', async () => {
    const del = mock('delete');
    await expect(apiKeyNamesApi.clear('fixture-key-alpha')).rejects.toBeInstanceOf(RangeError);
    await expect(apiKeyNamesApi.clear('key-0a1b2c3d/../api-keys')).rejects.toBeInstanceOf(
      RangeError
    );
    await expect(apiKeyNamesApi.clear('')).rejects.toBeInstanceOf(RangeError);
    expect(del).not.toHaveBeenCalled();
  });
});
