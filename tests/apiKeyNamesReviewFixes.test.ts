import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { apiKeyId } from '@/services/api/apiKeyNames';
import { obfuscateData } from '@/utils/encryption';
import {
  legacyApiKeyNameFingerprint,
  migrateLegacyApiKeyNames,
} from '@/features/config/legacyApiKeyNames';
import { useUsageStatsStore, type UsageSnapshot } from '@/stores/useUsageStatsStore';
import { dialogBaseName, planNameEdit } from '@/utils/nameDraft';

const BASE = 'https://gateway.test';
const KEY_A = 'fixture-key-alpha';
const KEY_B = 'fixture-key-bravo';
const KEY_C = 'fixture-key-charlie';
const STORAGE = `api-key-names:v1:${BASE}`;

/** Seeds what an earlier panel version left in this browser (synthetic fixtures). */
const seedLegacy = (names: Record<string, string>) =>
  values.set(STORAGE, obfuscateData(JSON.stringify(names)));

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
let values: Map<string, string>;
beforeEach(() => {
  values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
});
afterEach(() => {
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
  useUsageStatsStore.getState().reset();
});

describe('browser-only names move to the server', () => {
  test('moves unnamed keys, drops superseded ones, keeps failures and unknown keys', async () => {
    const gone = legacyApiKeyNameFingerprint(BASE, 'fixture-key-removed');
    seedLegacy({
      [legacyApiKeyNameFingerprint(BASE, KEY_A)]: 'Build box',
      [legacyApiKeyNameFingerprint(BASE, KEY_B)]: 'Old name',
      [legacyApiKeyNameFingerprint(BASE, KEY_C)]: 'Will fail',
      [gone]: 'Removed key',
    });
    const calls: Array<[string, string]> = [];
    const moved = await migrateLegacyApiKeyNames(
      BASE,
      [KEY_A, ` ${KEY_B} `, KEY_C],
      { [apiKeyId(KEY_B)]: 'Server name' },
      async (id, name) => {
        if (id === apiKeyId(KEY_C)) throw new Error('500');
        calls.push([id, name]);
      }
    );
    expect(moved).toBe(1);
    expect(calls).toEqual([[apiKeyId(KEY_A), 'Build box']]);
    // A failure and an unknown key are left, so the entry is kept as it was (never rewritten).
    expect(values.has(STORAGE)).toBe(true);
    // A later visit skips the names the server now has and retries only the failed one.
    const retried: string[] = [];
    await migrateLegacyApiKeyNames(
      BASE,
      [KEY_A, KEY_B, KEY_C],
      { [apiKeyId(KEY_A)]: 'Build box', [apiKeyId(KEY_B)]: 'Server name' },
      async (id) => {
        retried.push(id);
      }
    );
    expect(retried).toEqual([apiKeyId(KEY_C)]);
  });

  test('removes the browser entry once everything moved, and is a no-op without one', async () => {
    seedLegacy({ [legacyApiKeyNameFingerprint(BASE, KEY_A)]: 'Build box' });
    expect(await migrateLegacyApiKeyNames(BASE, [KEY_A], {}, async () => {})).toBe(1);
    expect(values.has(STORAGE)).toBe(false);
    expect(
      await migrateLegacyApiKeyNames(BASE, [KEY_A], {}, async () => {
        throw new Error('must not be called');
      })
    ).toBe(0);
  });
});

describe('dialog never clears a name it did not show', () => {
  const valid = () => true;
  test('add dialog with an empty field keeps a retained server name', () => {
    const id = apiKeyId(KEY_A);
    const base = dialogBaseName(id, { id: null, name: '' }, '', { [id]: 'Retained' });
    expect(planNameEdit('', base, valid)).toEqual({ kind: 'unchanged' });
  });
  test('edit opened before names loaded keeps the loaded name when left empty', () => {
    const id = apiKeyId(KEY_A);
    const base = dialogBaseName(id, { id, name: '' }, '', { [id]: 'Loaded later' });
    expect(planNameEdit('', base, valid)).toEqual({ kind: 'unchanged' });
  });
  test('clearing a shown name still clears it, and an edited key value takes the typed name', () => {
    const id = apiKeyId(KEY_A);
    expect(planNameEdit('', dialogBaseName(id, { id, name: 'Shown' }, '', {}), valid)).toEqual({
      kind: 'save',
      name: '',
    });
    const newId = apiKeyId(KEY_B);
    expect(
      planNameEdit('Shown', dialogBaseName(newId, { id, name: 'Shown' }, 'Shown', {}), valid)
    ).toEqual({
      kind: 'save',
      name: 'Shown',
    });
  });
});

const snapshotWith = (label: string): UsageSnapshot =>
  ({
    summary: {
      dimensions: { keys: [{ id: 'key-0a1b2c3d', label }], models: [], providers: [], efforts: [] },
    },
    leaderboard: { rows: [{ id: 'key-0a1b2c3d', label }] },
    timeseries: { series: [{ id: 'key-0a1b2c3d', label }] },
    drill: null,
  }) as unknown as UsageSnapshot;

describe('a refresh that started before a rename does not undo it', () => {
  test('older load keeps the rename, a load started after it takes the server label', () => {
    const store = useUsageStatsStore.getState();
    store.apply(snapshotWith('old'), 'k', 1);
    const startedBefore = useUsageStatsStore.getState().renameSeq;
    useUsageStatsStore.getState().relabelKey('key-0a1b2c3d', 'new');
    useUsageStatsStore.getState().apply(snapshotWith('old'), 'k', 2, startedBefore);
    let state = useUsageStatsStore.getState();
    expect(state.snapshot?.leaderboard.rows[0].label).toBe('new');
    expect(state.snapshot?.timeseries.series[0].label).toBe('new');
    expect(state.options.keys[0].label).toBe('new');
    const startedAfter = state.renameSeq;
    useUsageStatsStore.getState().apply(snapshotWith('server'), 'k', 3, startedAfter);
    state = useUsageStatsStore.getState();
    expect(state.snapshot?.leaderboard.rows[0].label).toBe('server');
    expect(state.renames).toEqual({});
  });
});

test('inline rename ignores the WebKit Enter that ends an IME composition', () => {
  const source = readFileSync('src/components/ui/InlineRename.tsx', 'utf8');
  expect(source).toContain('event.keyCode === 229');
});
