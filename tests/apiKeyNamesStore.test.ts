import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { apiClient } from '../src/services/api/client';
import { useApiKeyNamesStore } from '../src/stores/useApiKeyNamesStore';

const ID = 'key-0a1b2c3d';
const OTHER = 'key-1b2c3d4e';

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  spies.splice(0).forEach((spy) => spy.mockRestore());
  apiClient.setConfig({ apiBase: '', managementKey: '' });
  useApiKeyNamesStore.getState().reset();
});

const mock = (method: 'get' | 'patch' | 'delete', value: unknown = {}) => {
  const spy = spyOn(apiClient, method).mockResolvedValue(value as never);
  spies.push(spy);
  return spy;
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

const connect = (apiBase: string) =>
  apiClient.setConfig({ apiBase, managementKey: 'fixture-management-key' });

describe('API key names store', () => {
  test('load keeps what the server holds', async () => {
    mock('get', { [ID]: 'build box' });
    await useApiKeyNamesStore.getState().load();
    expect(useApiKeyNamesStore.getState().names).toEqual({ [ID]: 'build box' });
  });

  test('rename saves the trimmed name, returns it and keeps the other names', async () => {
    mock('get', { [OTHER]: 'ci' });
    const patch = mock('patch');
    await useApiKeyNamesStore.getState().load();
    const stored = await useApiKeyNamesStore.getState().rename(ID, '  build box ');
    expect(stored).toBe('build box');
    expect(patch).toHaveBeenCalledWith('/config/access/api-key-names', { [ID]: 'build box' });
    expect(useApiKeyNamesStore.getState().names).toEqual({ [ID]: 'build box', [OTHER]: 'ci' });
  });

  test('an empty name clears the key on the server and in the store', async () => {
    mock('get', { [ID]: 'build box', [OTHER]: 'ci' });
    const patch = mock('patch');
    const del = mock('delete');
    await useApiKeyNamesStore.getState().load();
    expect(await useApiKeyNamesStore.getState().rename(ID, '   ')).toBe('');
    expect(del).toHaveBeenCalledWith(`/config/access/api-key-names/${ID}`);
    expect(patch).not.toHaveBeenCalled();
    expect(useApiKeyNamesStore.getState().names).toEqual({ [OTHER]: 'ci' });
  });

  test('a failed write leaves the names as they were', async () => {
    mock('get', { [ID]: 'build box' });
    mock('patch').mockRejectedValue(Object.assign(new Error('rejected'), { status: 422 }));
    await useApiKeyNamesStore.getState().load();
    await expect(useApiKeyNamesStore.getState().rename(ID, 'new')).rejects.toThrow('rejected');
    expect(useApiKeyNamesStore.getState().names).toEqual({ [ID]: 'build box' });
  });

  test('an invalid name is rejected without a request', async () => {
    const patch = mock('patch');
    await expect(useApiKeyNamesStore.getState().rename(ID, 'a'.repeat(65))).rejects.toBeInstanceOf(
      RangeError
    );
    await expect(
      useApiKeyNamesStore.getState().rename('fixture-key-alpha', 'name')
    ).rejects.toBeInstanceOf(RangeError);
    expect(patch).not.toHaveBeenCalled();
  });

  test('a read answered after the connection changed is dropped', async () => {
    connect('https://first.invalid');
    const answer = deferred<unknown>();
    mock('get').mockReturnValue(answer.promise as never);
    const pending = useApiKeyNamesStore.getState().load();
    connect('https://second.invalid');
    answer.resolve({ [ID]: 'first server name' });
    await pending;
    expect(useApiKeyNamesStore.getState().names).toEqual({});
  });

  test('a read answered after reset (login or logout) is dropped', async () => {
    const answer = deferred<unknown>();
    mock('get').mockReturnValue(answer.promise as never);
    const pending = useApiKeyNamesStore.getState().load();
    useApiKeyNamesStore.getState().reset();
    answer.resolve({ [ID]: 'old session' });
    await pending;
    expect(useApiKeyNamesStore.getState().names).toEqual({});
  });

  test('a write answered after the connection changed is not applied and says so', async () => {
    connect('https://first.invalid');
    const answer = deferred<unknown>();
    mock('patch').mockReturnValue(answer.promise as never);
    const pending = useApiKeyNamesStore.getState().rename(ID, 'build box');
    connect('https://second.invalid');
    answer.resolve({});
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(useApiKeyNamesStore.getState().names).toEqual({});
  });

  test('a read that started before a write does not bring back the old name', async () => {
    const stale = deferred<unknown>();
    const get = mock('get');
    get.mockReturnValueOnce(stale.promise as never);
    get.mockResolvedValueOnce({ [ID]: 'build box' } as never);
    mock('patch');

    const pending = useApiKeyNamesStore.getState().load();
    await useApiKeyNamesStore.getState().rename(ID, 'build box');
    // The slow read answers with the state from before the write.
    stale.resolve({});
    await pending;

    expect(get).toHaveBeenCalledTimes(2);
    expect(useApiKeyNamesStore.getState().names).toEqual({ [ID]: 'build box' });
  });

  test('only the newest read lands', async () => {
    const slow = deferred<unknown>();
    const get = mock('get');
    get.mockReturnValueOnce(slow.promise as never);
    get.mockResolvedValueOnce({ [ID]: 'newer' } as never);

    const first = useApiKeyNamesStore.getState().load();
    await useApiKeyNamesStore.getState().load();
    slow.resolve({ [ID]: 'older' });
    await first;
    expect(useApiKeyNamesStore.getState().names).toEqual({ [ID]: 'newer' });
  });
});
