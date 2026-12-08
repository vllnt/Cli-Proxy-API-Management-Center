import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@/i18n';
import {
  UsageDashboardView,
  type UsageViewProps,
} from '@/features/dashboard/usage/components/UsageDashboardView';
import { DEFAULT_USAGE_FILTERS } from '@/features/dashboard/usage/filters';
import { DEFAULT_USAGE_THRESHOLDS } from '@/features/dashboard/usage/flags';
import { safeKeyId } from '@/features/dashboard/usage/keyNames';
import { isUsageDisabledError, loadUsageSnapshot } from '@/features/dashboard/usage/useUsageStats';
import { assignColorSlots } from '@/features/dashboard/usage/stacking';
import type { UsageSnapshot } from '@/stores/useUsageStatsStore';
import {
  BATCH,
  CI_BOT,
  TEAM_A,
  UNLABELED,
  apiFailure,
  defaultResponder,
  mockUsageApi,
  rawLeaderboard,
  rawTimeseries,
} from './helpers/usageStats';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const translations = i18n.cloneInstance({ lng: 'en' });
const noop = () => {};

const mocks: Array<{ restore(): void }> = [];
afterEach(() => mocks.splice(0).forEach((mock) => mock.restore()));

const loaded = async (
  responder = defaultResponder,
  filters = DEFAULT_USAGE_FILTERS
): Promise<{ snapshot: UsageSnapshot; requests: ReturnType<typeof mockUsageApi>['requests'] }> => {
  const api = mockUsageApi(responder);
  mocks.push(api);
  const snapshot = await loadUsageSnapshot(filters, new AbortController().signal, NOW);
  return { snapshot, requests: api.requests };
};

const props = (snapshot: UsageSnapshot | null, overrides: Partial<UsageViewProps> = {}): UsageViewProps => ({
  filters: DEFAULT_USAGE_FILTERS,
  onFiltersChange: noop,
  snapshot,
  options: snapshot
    ? {
        keys: snapshot.summary.dimensions.keys,
        models: snapshot.summary.dimensions.models,
        providers: snapshot.summary.dimensions.providers,
        efforts: snapshot.summary.dimensions.efforts,
      }
    : { keys: [], models: [], providers: [], efforts: [] },
  loading: false,
  disabled: false,
  failure: null,
  retryAt: null,
  updatedAt: NOW,
  stale: false,
  now: NOW,
  thresholds: DEFAULT_USAGE_THRESHOLDS,
  onThresholdsChange: noop,
  colorSlots: snapshot ? assignColorSlots({}, snapshot.timeseries.series.map((series) => series.id)) : {},
  onRenameKey: async () => {},
  onRefresh: noop,
  onExport: noop,
  ...overrides,
});

const render = (viewProps: UsageViewProps, language = 'en') =>
  renderToStaticMarkup(
    createElement(
      I18nextProvider,
      { i18n: i18n.cloneInstance({ lng: language }) },
      createElement(UsageDashboardView, viewProps)
    )
  );
const text = (markup: string) => markup.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

describe('usage dashboard with data', () => {
  test('asks for the summary, the key board, the key series, and nothing about a key that is not open', async () => {
    const { requests } = await loaded();
    expect(requests.map((request) => `${request.path.split('/').pop()}:${request.params.group_by ?? ''}`)).toEqual([
      'summary:',
      'leaderboard:key',
      'timeseries:key',
    ]);
    // The same range goes to all three, so the numbers describe one moment.
    const ranges = new Set(requests.map((request) => `${request.params.from}-${request.params.to}`));
    expect(ranges.size).toBe(1);
  });

  test('KPI cards show today, 7 days and 30 days, with the cost labelled as an estimate', async () => {
    const { snapshot } = await loaded();
    const markup = render(props(snapshot));
    const visible = text(markup);
    expect(visible).toContain('Today (UTC)');
    expect(visible).toContain('Last 7 days');
    expect(visible).toContain('Last 30 days');
    // Tokens per window.
    expect(visible).toContain('640K');
    expect(visible).toContain('4.2M');
    expect(visible).toContain('15.8M');
    // Cost per window, each with an "est." badge, plus the explanation.
    expect(visible).toContain('$4.80');
    expect(visible).toContain('$31.50');
    expect(visible).toContain('$118.25');
    expect(markup.match(/>est\.</g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(visible).toContain('Cost is an estimate computed from the gateway');
    // The 7-day window has unpriced tokens and says so.
    expect(visible).toContain('1,200 tokens have no price');
  });

  test('the leaderboard names keys by label, else by id, and never shows a raw key', async () => {
    const { snapshot } = await loaded();
    const markup = render(props(snapshot));
    const board = markup.slice(markup.indexOf('<table'), markup.indexOf('</table>'));
    for (const name of ['team-a', 'ci-bot', 'batch-jobs', UNLABELED.id]) expect(board).toContain(name);
    // A labeled key does not also print its id.
    expect(board).not.toContain(TEAM_A.id);
    expect(board).not.toContain(CI_BOT.id);
    expect(board).not.toContain(BATCH.id);
    expect(board).toContain('2,600');
    expect(board).toContain('$19.50');
    expect(board).toContain('62%');
  });

  test('over-consumers are flagged with their reasons, and calm keys are not', async () => {
    const { snapshot } = await loaded();
    const markup = render(props(snapshot));
    const rows = markup.split('<tr').filter((row) => row.includes('<th scope="row"'));
    const rowFor = (name: string) => rows.find((row) => row.includes(name)) ?? '';
    const teamA = text(rowFor('team-a'));
    expect(teamA).toContain('Over-consumer');
    expect(teamA).toContain('Budget 91%');
    expect(teamA).toContain('Share 62%');
    expect(teamA).not.toContain('Spike');
    const ciBot = text(rowFor('ci-bot'));
    expect(ciBot).toContain('Over-consumer');
    expect(ciBot).toContain('Spike 6.0×');
    expect(text(rowFor('batch-jobs'))).toContain('Normal');
    expect(text(rowFor(UNLABELED.id))).toContain('Normal');
  });

  test('trend shows the direction in words as well as an arrow', async () => {
    const { snapshot } = await loaded();
    const markup = render(props(snapshot));
    expect(markup).toContain('Up 25%');
    expect(markup).toContain('Down 10%');
    expect(markup).toContain('Up 25% compared with the previous range');
    expect(markup).toContain('No usage in the previous range');
    expect(markup).toContain('No change compared with the previous range');
  });

  test('the chart has an accessible name, a legend with every series and a metric switch', async () => {
    const { snapshot } = await loaded();
    const markup = render(props(snapshot));
    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="Stacked chart of Tokens per key, 4 series, 4 intervals"');
    const legend = markup.slice(markup.indexOf('aria-label="Series"'));
    for (const name of ['team-a', 'ci-bot', 'batch-jobs', 'Other']) expect(legend).toContain(name);
    expect(markup).toContain('aria-pressed="true">Tokens<');
    for (const metric of ['Est. cost', 'Requests', 'Weighted']) expect(markup).toContain(`>${metric}<`);
    // One stacked area per series, drawn inside the chart's own svg.
    const chart = markup.slice(markup.indexOf('role="img"'));
    expect(chart.slice(0, chart.indexOf('</svg>')).match(/<path /g)?.length).toBe(4);
  });

  test('both exports are offered', async () => {
    const { snapshot } = await loaded();
    const visible = text(render(props(snapshot)));
    expect(visible).toContain('Export leaderboard CSV');
    expect(visible).toContain('Export time series CSV');
  });

  test('every filter is on the page, and the date inputs appear only for a custom range', async () => {
    const { snapshot } = await loaded();
    const visible = text(render(props(snapshot)));
    for (const label of ['24h', '7d', '30d', 'Custom', 'Keys', 'Models', 'Providers', 'Effort', 'Granularity']) {
      expect(visible).toContain(label);
    }
    expect(render(props(snapshot))).not.toContain('type="date"');
    const custom = render(
      props(snapshot, {
        filters: { ...DEFAULT_USAGE_FILTERS, range: 'custom', customFrom: '2026-11-01', customTo: '2026-11-03' },
      })
    );
    expect(custom).toContain('type="date"');
    expect(custom).toContain('value="2026-11-01"');
    expect(custom).toContain('value="2026-11-03"');
  });

  test('filters from the URL show as selected', async () => {
    const { snapshot } = await loaded();
    const markup = render(
      props(snapshot, { filters: { ...DEFAULT_USAGE_FILTERS, range: '30d', keys: [TEAM_A.id, CI_BOT.id] } })
    );
    expect(markup).toMatch(/aria-pressed="true"[^>]*>30d</);
    expect(text(markup)).toContain('Keys 2 selected');
    // One selection is shown by name.
    const single = render(props(snapshot, { filters: { ...DEFAULT_USAGE_FILTERS, keys: [TEAM_A.id] } }));
    expect(text(single)).toContain('Keys team-a');
  });
});

describe('usage dashboard drill-down', () => {
  test('opening a key adds its model and effort breakdown, filtered to that key', async () => {
    const filters = { ...DEFAULT_USAGE_FILTERS, focus: TEAM_A.id };
    const { snapshot, requests } = await loaded(defaultResponder, filters);
    const drillRequests = requests.filter((request) => request.params.group_by === 'model' || request.params.group_by === 'effort');
    expect(drillRequests.map((request) => request.params.group_by)).toEqual(['model', 'effort']);
    for (const request of drillRequests) expect(request.params.keys).toBe(TEAM_A.id);
    // The main board and chart still cover every key.
    expect(requests.filter((request) => request.params.group_by === 'key').every((request) => request.params.keys === undefined)).toBe(true);

    expect(snapshot.drill?.key).toBe(TEAM_A.id);
    const visible = text(render(props(snapshot, { filters })));
    expect(visible).toContain('team-a: model and effort');
    expect(visible).toContain('By model');
    expect(visible).toContain('By effort');
    for (const name of ['model-large', 'model-small', 'high', 'low']) expect(visible).toContain(name);
    expect(visible).toContain('Close breakdown');
  });

  test('a lone key filter opens the breakdown too, and the page offers no second close button', async () => {
    const filters = { ...DEFAULT_USAGE_FILTERS, keys: [CI_BOT.id] };
    const { snapshot } = await loaded(defaultResponder, filters);
    expect(snapshot.drill?.key).toBe(CI_BOT.id);
    const visible = text(render(props(snapshot, { filters })));
    expect(visible).toContain('ci-bot: model and effort');
    expect(visible).not.toContain('Close breakdown');
  });

  test('the opened key is marked on the board', async () => {
    const filters = { ...DEFAULT_USAGE_FILTERS, focus: TEAM_A.id };
    const { snapshot } = await loaded(defaultResponder, filters);
    const markup = render(props(snapshot, { filters }));
    expect(markup).toContain('aria-pressed="true" aria-label="Show model and effort breakdown for team-a"');
  });
});

describe('usage dashboard states', () => {
  test('before the first answer: a loading skeleton and no numbers', () => {
    const markup = render(props(null, { loading: true }));
    expect(markup).toContain('aria-label="Loading usage"');
    expect(markup).not.toContain('<table');
    expect(text(markup)).not.toContain('tokens have no price');
  });

  test('usage stats turned off: a clear message, no retry loop, no refresh button', () => {
    const markup = render(props(null, { disabled: true }));
    expect(text(markup)).toContain('Usage stats are turned off');
    expect(text(markup)).toContain('usage-stats');
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Refresh</);
    expect(markup).not.toContain('>Retry<');
  });

  test('a failed first load: the reason and a retry button', () => {
    const markup = render(props(null, { failure: { status: 500, message: 'Request failed' } }));
    expect(text(markup)).toContain('Could not load usage');
    expect(text(markup)).toContain('Request failed');
    expect(markup).toContain('>Retry<');
  });

  test('rate limited: the retry button waits, and says for how long', () => {
    const markup = render(
      props(null, { failure: { status: 429, message: 'Too many requests' }, retryAt: NOW + 4 * 60_000 })
    );
    expect(text(markup)).toContain('The gateway is limiting requests.');
    expect(text(markup)).toContain('Retry in 4 min');
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Retry in 4 min</);
  });

  test('a busy gateway (503 with a wait) is shown as rate limiting, not as "turned off"', () => {
    const markup = render(
      props(null, { failure: { status: 503, message: 'busy' }, retryAt: NOW + 30_000 })
    );
    expect(text(markup)).toContain('The gateway is limiting requests.');
    expect(text(markup)).not.toContain('turned off');
  });

  test('a failed refresh keeps the numbers on screen with a note', async () => {
    const { snapshot } = await loaded();
    const markup = render(props(snapshot, { failure: { status: 500, message: 'Request failed' } }));
    expect(markup).toContain('<table');
    expect(text(markup)).toContain('The last refresh failed (Request failed)');
    const limited = render(
      props(snapshot, { failure: { status: 429, message: 'x' }, retryAt: NOW + 2 * 60_000 })
    );
    expect(text(limited)).toContain('The gateway is limiting requests; next attempt in 2 min');
  });

  test('new filters over old numbers: the old numbers stay, dimmed, with a note', async () => {
    const { snapshot } = await loaded();
    const markup = render(props(snapshot, { stale: true, loading: true }));
    expect(markup).toContain('<table');
    expect(markup).toContain('aria-busy="true"');
    expect(text(markup)).toContain('Updating for the new filters');
  });

  test('a range with no usage: an empty state, KPI cards at zero and no chart', async () => {
    const { snapshot } = await loaded(({ path, params }) => {
      if (path.endsWith('/leaderboard')) return rawLeaderboard([]);
      if (path.endsWith('/timeseries')) return { ...rawTimeseries(), buckets: [], series: [] };
      return defaultResponder({ path, params });
    });
    const markup = render(props(snapshot));
    expect(text(markup)).toContain('No usage in this range');
    expect(markup).not.toContain('<table');
    expect(markup).not.toContain('role="img"');
  });

  test('503 without a wait means "turned off"; with a wait it is only busy', () => {
    expect(isUsageDisabledError(apiFailure(503))).toBe(true);
    expect(isUsageDisabledError(apiFailure(503, 'busy', 5_000))).toBe(false);
    expect(isUsageDisabledError(apiFailure(429, 'slow', 5_000))).toBe(false);
    expect(isUsageDisabledError(apiFailure(500))).toBe(false);
    expect(isUsageDisabledError(undefined)).toBe(false);
  });

  test('one request failing fails the whole refresh, and the most telling failure is reported', async () => {
    const api = mockUsageApi(({ path, params }) => {
      if (path.endsWith('/timeseries')) throw apiFailure(500);
      if (path.endsWith('/leaderboard')) throw apiFailure(503);
      return defaultResponder({ path, params });
    });
    mocks.push(api);
    const error = await loadUsageSnapshot(DEFAULT_USAGE_FILTERS, new AbortController().signal, NOW).catch(
      (reason: unknown) => reason
    );
    expect(isUsageDisabledError(error)).toBe(true);
  });
});

describe('usage dashboard while a changed view loads', () => {
  const chartOf = (markup: string) => {
    const start = markup.indexOf('aria-labelledby="usage-chart-title"');
    return markup.slice(start, markup.indexOf('</section>', start));
  };

  test('tokens kept on screen after switching to cost stay in token units, not dollars', async () => {
    const { snapshot } = await loaded();
    const chart = chartOf(
      render(props(snapshot, { filters: { ...DEFAULT_USAGE_FILTERS, metric: 'cost' }, loading: true }))
    );
    expect(chart).toContain('Stacked chart of Tokens');
    expect(chart).not.toContain('$');
    expect(text(chart)).toContain('1K');
    // The switch itself still shows the new choice as selected.
    expect(chart).toMatch(/aria-pressed="true"[^>]*>Est\. cost</);
  });

  test('cost kept on screen after switching to tokens stays in dollars', async () => {
    const { snapshot } = await loaded(defaultResponder, { ...DEFAULT_USAGE_FILTERS, metric: 'cost' });
    const chart = chartOf(
      render(props(snapshot, { filters: { ...DEFAULT_USAGE_FILTERS, metric: 'tokens' }, loading: true }))
    );
    expect(chart).toContain('Stacked chart of Est. cost');
    expect(text(chart)).toContain('$1,000.00');
  });
});

describe('usage dashboard hygiene', () => {
  test('a key pasted into the URL stays the filter but is shown masked, label and accessible name alike', async () => {
    const { snapshot } = await loaded();
    const pasted = ['pasted', 'secret', 'value', '0123456789abcdef'].join('-');
    const markup = render(props(snapshot, { filters: { ...DEFAULT_USAGE_FILTERS, keys: [pasted] } }));
    expect(markup).not.toContain(pasted);
    expect(markup).toContain(`aria-label="Keys: ${safeKeyId(pasted)}"`);
    expect(safeKeyId(pasted)).not.toBe(pasted);
  });

  test('a key-like id is masked even if the gateway were to send one', async () => {
    const unexpected = ['unexpected', 'identifier', '0123456789abcdef'].join('-');
    const { snapshot } = await loaded(({ path, params }) =>
      path.endsWith('/leaderboard') && params.group_by === 'key'
        ? rawLeaderboard([{ ...defaultResponderRow(), id: unexpected, label: '' }])
        : defaultResponder({ path, params })
    );
    const markup = render(props(snapshot));
    expect(markup).not.toContain(unexpected);
  });

  test('fixtures are synthetic: no hosts, addresses, emails or key-like strings', () => {
    const fixtures = readFileSync(new URL('./helpers/usageStats.ts', import.meta.url), 'utf8');
    expect(fixtures).not.toMatch(/https?:\/\//);
    expect(fixtures).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    expect(fixtures).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(fixtures).not.toMatch(/\bsk-[A-Za-z0-9_-]{8,}/);
  });

  test('the dashboard section is mounted on the homepage', () => {
    const page = readFileSync(new URL('../src/features/dashboard/DashboardPage.tsx', import.meta.url), 'utf8');
    expect(page).toContain("import { UsageSection } from './usage/UsageSection'");
    expect(page).toContain('<UsageSection />');
  });
});

describe('usage dashboard granularity for long ranges', () => {
  test('a range too long for the stored granularity shows the coarser one that will be requested', async () => {
    const { snapshot } = await loaded();
    const filters = {
      ...DEFAULT_USAGE_FILTERS,
      range: 'custom' as const,
      customFrom: '2026-09-12',
      customTo: '2026-12-05',
      granularity: '1h' as const,
    };
    const later = Date.parse('2026-12-07T09:00:00Z');
    const bar = text(render(props(snapshot, { filters, now: later })));
    expect(bar).toMatch(/Granularity\s+1 day/);
    // A short range keeps the stored choice.
    const week = text(
      render(props(snapshot, { filters: { ...DEFAULT_USAGE_FILTERS, granularity: '1h' }, now: later }))
    );
    expect(week).toMatch(/Granularity\s+1 hour/);
  });
});

describe('usage dashboard locales', () => {
  const read = (code: string) =>
    JSON.parse(readFileSync(new URL(`../src/i18n/locales/${code}.json`, import.meta.url), 'utf8')) as {
      usage_stats: Record<string, string>;
    };
  const english = read('en').usage_stats;
  const placeholders = (value: string) => [...value.matchAll(/{{\s*(\w+)\s*}}/g)].map((match) => match[1]).sort();

  test.each(['zh-CN', 'zh-TW', 'ru'])('%s has the same keys and placeholders as English', (code) => {
    const other = read(code).usage_stats;
    expect(Object.keys(other).sort()).toEqual(Object.keys(english).sort());
    for (const [key, value] of Object.entries(english)) {
      expect(typeof other[key]).toBe('string');
      expect(other[key].trim()).not.toBe('');
      expect(placeholders(other[key])).toEqual(placeholders(value));
    }
  });

  test('every key the section uses is in English', () => {
    const used = new Set<string>();
    const walk = (directory: string) => {
      for (const name of readdirSync(directory)) {
        const path = join(directory, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name)) {
          for (const match of readFileSync(path, 'utf8').matchAll(/usage_stats\.([a-z0-9_]+)/g)) used.add(match[1]);
        }
      }
    };
    walk(new URL('../src/features/dashboard/usage', import.meta.url).pathname);
    // A name ending in "_" is a prefix built at run time (`range_${range}`): it needs matches.
    const known = (key: string) =>
      key.endsWith('_')
        ? Object.keys(english).some((name) => name.startsWith(key))
        : key in english;
    expect([...used].filter((key) => !known(key))).toEqual([]);
  });

  test('the view renders in every language without falling back to key names', async () => {
    const { snapshot } = await loaded();
    for (const code of ['en', 'zh-CN', 'zh-TW', 'ru']) {
      const markup = render(props(snapshot), code);
      expect(markup).not.toContain('usage_stats.');
    }
    expect(translations.t('usage_stats.title')).toBe('Per-key usage');
  });
});

function defaultResponderRow() {
  const board = defaultResponder({ path: '/observability/usage/stats/leaderboard', params: { group_by: 'key' } }) as {
    rows: Array<Record<string, unknown>>;
  };
  return board.rows[0];
}
