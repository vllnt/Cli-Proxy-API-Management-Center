import { afterEach, describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@/i18n';
import { leaderboardToCsv, timeseriesToCsv } from '@/features/dashboard/usage/csv';
import {
  UsageDashboardView,
  type UsageViewProps,
} from '@/features/dashboard/usage/components/UsageDashboardView';
import { DEFAULT_USAGE_FILTERS } from '@/features/dashboard/usage/filters';
import { DEFAULT_USAGE_THRESHOLDS } from '@/features/dashboard/usage/flags';
import { keyDisplayName } from '@/features/dashboard/usage/keyNames';
import { assignColorSlots } from '@/features/dashboard/usage/stacking';
import { loadUsageSnapshot } from '@/features/dashboard/usage/useUsageStats';
import {
  relabelUsageSnapshot,
  useUsageStatsStore,
  type UsageSnapshot,
} from '@/stores/useUsageStatsStore';
import {
  BATCH,
  CI_BOT,
  TEAM_A,
  UNLABELED,
  defaultResponder,
  mockUsageApi,
  rawKeyRows,
  rawLeaderboard,
} from './helpers/usageStats';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const noop = () => {};

const mocks: Array<{ restore(): void }> = [];
afterEach(() => {
  mocks.splice(0).forEach((mock) => mock.restore());
  useUsageStatsStore.getState().reset();
});

const loaded = async (filters = DEFAULT_USAGE_FILTERS, responder = defaultResponder) => {
  const api = mockUsageApi(responder);
  mocks.push(api);
  return loadUsageSnapshot(filters, new AbortController().signal, NOW);
};

const props = (
  snapshot: UsageSnapshot,
  overrides: Partial<UsageViewProps> = {}
): UsageViewProps => ({
  filters: DEFAULT_USAGE_FILTERS,
  onFiltersChange: noop,
  snapshot,
  options: { ...snapshot.summary.dimensions },
  loading: false,
  disabled: false,
  failure: null,
  retryAt: null,
  updatedAt: NOW,
  stale: false,
  now: NOW,
  thresholds: DEFAULT_USAGE_THRESHOLDS,
  onThresholdsChange: noop,
  colorSlots: assignColorSlots({}, snapshot.timeseries.series.map((series) => series.id)),
  onRenameKey: async () => {},
  onRefresh: noop,
  onExport: noop,
  ...overrides,
});

const render = (viewProps: UsageViewProps) =>
  renderToStaticMarkup(
    createElement(
      I18nextProvider,
      { i18n: i18n.cloneInstance({ lng: 'en' }) },
      createElement(UsageDashboardView, viewProps)
    )
  );
const text = (markup: string) => markup.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const board = (markup: string) => markup.slice(markup.indexOf('<table'), markup.indexOf('</table>'));
const rowOf = (markup: string, name: string) =>
  markup.split('<tr').find((row) => row.includes('<th scope="row"') && row.includes(name)) ?? '';

describe('relabelUsageSnapshot', () => {
  test('changes the key everywhere it is shown and leaves the other keys alone', async () => {
    const snapshot = await loaded();
    const next = relabelUsageSnapshot(snapshot, TEAM_A.id, 'build box');

    const labelOf = (rows: { id: string; label: string }[], id: string) =>
      rows.find((row) => row.id === id)?.label;
    expect(labelOf(next.summary.dimensions.keys, TEAM_A.id)).toBe('build box');
    expect(labelOf(next.leaderboard.rows, TEAM_A.id)).toBe('build box');
    expect(labelOf(next.timeseries.series, TEAM_A.id)).toBe('build box');

    for (const other of [CI_BOT, BATCH, UNLABELED]) {
      expect(labelOf(next.summary.dimensions.keys, other.id)).toBe(other.label);
      expect(labelOf(next.leaderboard.rows, other.id)).toBe(other.label);
    }
    expect(labelOf(next.timeseries.series, CI_BOT.id)).toBe(CI_BOT.label);
    expect(labelOf(next.timeseries.series, 'other')).toBe('other');
    // Numbers and untouched rows are the very same objects.
    const before = snapshot.leaderboard.rows.find((row) => row.id === CI_BOT.id);
    expect(next.leaderboard.rows.find((row) => row.id === CI_BOT.id)).toBe(before);
    expect(next.leaderboard.rows.find((row) => row.id === TEAM_A.id)?.totalTokens).toBe(2_600_000);
    expect(next.timeseries.series.find((series) => series.id === TEAM_A.id)?.values).toEqual([
      100, 200, 300, 400,
    ]);
  });

  test('does not change the snapshot it was given', async () => {
    const snapshot = await loaded();
    relabelUsageSnapshot(snapshot, TEAM_A.id, 'build box');
    expect(snapshot.leaderboard.rows.find((row) => row.id === TEAM_A.id)?.label).toBe('team-a');
    expect(snapshot.summary.dimensions.keys.find((key) => key.id === TEAM_A.id)?.label).toBe(
      'team-a'
    );
  });

  test('clearing sets an empty label, which displays as the id', async () => {
    const snapshot = await loaded();
    const next = relabelUsageSnapshot(snapshot, TEAM_A.id, '');
    const row = next.leaderboard.rows.find((entry) => entry.id === TEAM_A.id);
    expect(row?.label).toBe('');
    expect(keyDisplayName(TEAM_A.id, row?.label ?? 'missing')).toBe(TEAM_A.id);
  });

  test('an id that is not in the snapshot changes nothing', async () => {
    const snapshot = await loaded();
    const next = relabelUsageSnapshot(snapshot, 'key-ffffffff', 'ghost');
    expect(next.leaderboard.rows.map((row) => row.label)).toEqual(
      snapshot.leaderboard.rows.map((row) => row.label)
    );
    expect(next.summary.dimensions.keys).toEqual(snapshot.summary.dimensions.keys);
  });

  test('the open key breakdown (models and efforts) is carried over unchanged', async () => {
    const snapshot = await loaded({ ...DEFAULT_USAGE_FILTERS, focus: TEAM_A.id });
    const next = relabelUsageSnapshot(snapshot, TEAM_A.id, 'build box');
    expect(next.drill).toEqual(snapshot.drill);
    expect(next.drill?.key).toBe(TEAM_A.id);
  });
});

describe('usage store relabelKey', () => {
  test('relabels the snapshot and the filter options, and keeps the options sorted by name', async () => {
    const snapshot = await loaded();
    const store = useUsageStatsStore.getState();
    store.apply(snapshot, 'request-key', NOW);
    // Options are ordered by what the picker shows: the label, else the id.
    const shown = () =>
      useUsageStatsStore.getState().options.keys.map((key) => key.label || key.id);
    expect(shown()).toEqual(['batch-jobs', 'ci-bot', UNLABELED.id, 'team-a']);

    useUsageStatsStore.getState().relabelKey(TEAM_A.id, 'a build box');
    const state = useUsageStatsStore.getState();
    expect(state.options.keys.find((key) => key.id === TEAM_A.id)?.label).toBe('a build box');
    expect(state.snapshot?.leaderboard.rows.find((row) => row.id === TEAM_A.id)?.label).toBe(
      'a build box'
    );
    expect(state.snapshot?.timeseries.series.find((series) => series.id === TEAM_A.id)?.label).toBe(
      'a build box'
    );
    expect(shown()).toEqual(['a build box', 'batch-jobs', 'ci-bot', UNLABELED.id]);
    // It is not a refresh: nothing else about the load changes.
    expect(state.snapshotKey).toBe('request-key');
    expect(state.updatedAt).toBe(NOW);
    expect(state.loading).toBe(false);
  });

  test('relabels an option that a narrowed filter has dropped from the snapshot', async () => {
    const snapshot = await loaded();
    useUsageStatsStore.getState().apply(snapshot, 'wide', NOW);
    const narrow = {
      ...snapshot,
      summary: {
        ...snapshot.summary,
        dimensions: { ...snapshot.summary.dimensions, keys: [CI_BOT] },
      },
    };
    useUsageStatsStore.getState().apply(narrow, 'narrow', NOW + 1);
    expect(useUsageStatsStore.getState().options.keys).toHaveLength(4);

    useUsageStatsStore.getState().relabelKey(TEAM_A.id, 'build box');
    expect(
      useUsageStatsStore.getState().options.keys.find((key) => key.id === TEAM_A.id)?.label
    ).toBe('build box');
  });

  test('does not add an option for an id that was never offered, and needs no snapshot', async () => {
    useUsageStatsStore.getState().relabelKey(TEAM_A.id, 'build box');
    expect(useUsageStatsStore.getState().snapshot).toBeNull();
    expect(useUsageStatsStore.getState().options.keys).toEqual([]);

    useUsageStatsStore.getState().apply(await loaded(), 'k', NOW);
    useUsageStatsStore.getState().relabelKey('key-ffffffff', 'ghost');
    expect(useUsageStatsStore.getState().options.keys.map((key) => key.id)).not.toContain(
      'key-ffffffff'
    );
  });
});

describe('leaderboard rename control', () => {
  test('is offered on rows with a key id, named after the key, and does not replace the row button', async () => {
    const snapshot = await loaded();
    const markup = render(props(snapshot));
    const rows = board(markup);
    for (const name of ['team-a', 'ci-bot', 'batch-jobs', UNLABELED.id]) {
      expect(rows).toContain(`aria-label="Rename ${name}"`);
      // The open-breakdown button is still there, as a separate control.
      expect(rows).toContain(`aria-label="Show model and effort breakdown for ${name}"`);
    }
    expect(rows.match(/aria-label="Rename /g)).toHaveLength(4);
    // A labeled key still does not print its id.
    expect(rows).not.toContain(TEAM_A.id);
  });

  test('is not offered for no-key, unknown or other rows', async () => {
    const api = mockUsageApi(({ path, params }) => {
      if (path.endsWith('/leaderboard') && params.group_by === 'key') {
        const [first] = rawKeyRows();
        return rawLeaderboard([
          first,
          { ...first, id: 'no-key', label: '' },
          { ...first, id: 'unknown-0a1b2c', label: '' },
          { ...first, id: 'other', label: 'other' },
          { ...first, id: 'unknown', label: '' },
        ]);
      }
      return defaultResponder({ path, params });
    });
    mocks.push(api);
    const snapshot = await loadUsageSnapshot(
      DEFAULT_USAGE_FILTERS,
      new AbortController().signal,
      NOW
    );
    const rows = board(render(props(snapshot)));
    expect(rows.match(/aria-label="Rename /g)).toHaveLength(1);
    expect(rowOf(rows, 'team-a')).toContain('aria-label="Rename team-a"');
    for (const name of ['no-key', 'unknown-0a1b2c', 'other']) {
      expect(rowOf(rows, name)).toContain('<button');
      expect(rowOf(rows, name)).not.toContain('aria-label="Rename ');
    }
  });

  test('every control has a visible way to tell what it does (title and accessible name)', async () => {
    const markup = board(render(props(await loaded())));
    expect(markup).toContain('title="Rename team-a"');
    expect(markup).not.toContain('Rename team-a</');
  });
});

describe('a renamed key shows its name wherever per-key data appears', () => {
  test('leaderboard, drilldown title, chart legend and CSV use the new name; clearing falls back to the id', async () => {
    const filters = { ...DEFAULT_USAGE_FILTERS, focus: TEAM_A.id };
    const snapshot = await loaded(filters);
    const renamed = relabelUsageSnapshot(snapshot, TEAM_A.id, 'build box');
    const markup = render(props(renamed, { filters }));

    expect(board(markup)).toContain('build box');
    expect(board(markup)).not.toContain('team-a');
    expect(text(markup)).toContain('build box: model and effort');
    expect(text(markup)).not.toContain('team-a');
    expect(leaderboardToCsv(renamed.leaderboard, DEFAULT_USAGE_THRESHOLDS)).toContain(
      `${TEAM_A.id},build box,`
    );
    expect(timeseriesToCsv(renamed.timeseries).split('\r\n')[0]).toContain('build box');
    expect(timeseriesToCsv(renamed.timeseries)).not.toContain('team-a');

    const cleared = relabelUsageSnapshot(renamed, TEAM_A.id, '');
    const clearedMarkup = render(props(cleared, { filters }));
    expect(board(clearedMarkup)).toContain(TEAM_A.id);
    expect(text(clearedMarkup)).toContain(`${TEAM_A.id}: model and effort`);
  });

  test('the drilldown title follows the filter options when the key is not on the board', async () => {
    const filters = { ...DEFAULT_USAGE_FILTERS, focus: TEAM_A.id };
    const snapshot = await loaded(filters);
    useUsageStatsStore.getState().apply(snapshot, 'k', NOW);
    useUsageStatsStore.getState().relabelKey(TEAM_A.id, 'build box');
    const state = useUsageStatsStore.getState();
    const markup = render(props(state.snapshot as UsageSnapshot, { filters, options: state.options }));
    expect(text(markup)).toContain('build box: model and effort');
  });

  test('a name that looks like a formula is neutralised in the CSV', async () => {
    const snapshot = relabelUsageSnapshot(await loaded(), TEAM_A.id, '=SUM(A1)');
    expect(leaderboardToCsv(snapshot.leaderboard, DEFAULT_USAGE_THRESHOLDS)).toContain(
      `${TEAM_A.id},'=SUM(A1),`
    );
  });
});
