import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_USAGE_FILTERS,
  hasActiveUsageFilters,
  parseUsageFilters,
  resolveDrillKey,
  resolveUsageRange,
  toUsageQuery,
  usageGranularitiesFor,
  usageMetricChoiceOf,
  usageRequestKey,
  writeUsageFilters,
  type UsageFilters,
} from '@/features/dashboard/usage/filters';

const NOW = Date.parse('2026-12-05T10:30:00Z');
const NOW_S = NOW / 1000;
const parse = (query: string) => parseUsageFilters(new URLSearchParams(query));

const everything: UsageFilters = {
  range: 'custom',
  customFrom: '2026-11-01',
  customTo: '2026-11-15',
  keys: ['key-0a1b2c3d', 'key-1b2c3d4e'],
  models: ['model-large'],
  providers: ['provider-a', 'provider-b'],
  efforts: ['high'],
  granularity: '1h',
  metric: 'cost',
  focus: 'key-0a1b2c3d',
};

describe('usage filters in the URL', () => {
  test('an empty query is the default view and writes nothing back', () => {
    expect(parse('')).toEqual(DEFAULT_USAGE_FILTERS);
    expect(writeUsageFilters(new URLSearchParams(), DEFAULT_USAGE_FILTERS).toString()).toBe('');
  });

  test('every filter survives a write then a parse', () => {
    const written = writeUsageFilters(new URLSearchParams(), everything);
    expect(parseUsageFilters(new URLSearchParams(written.toString()))).toEqual(everything);
  });

  test('presets round-trip and drop stale custom dates', () => {
    for (const range of ['24h', '30d'] as const) {
      const filters = { ...DEFAULT_USAGE_FILTERS, range, customFrom: '2026-01-01', customTo: '2026-01-02' };
      const written = writeUsageFilters(new URLSearchParams(), filters);
      expect(written.has('from')).toBe(false);
      expect(parseUsageFilters(written)).toEqual({ ...filters, customFrom: '', customTo: '' });
    }
  });

  test('list filters repeat the parameter, so ids keep their commas and order', () => {
    const written = writeUsageFilters(new URLSearchParams(), {
      ...DEFAULT_USAGE_FILTERS,
      keys: ['key-0a1b2c3d', 'key-1b2c3d4e'],
    });
    expect(written.toString()).toBe('key=key-0a1b2c3d&key=key-1b2c3d4e');
    expect(parse('key=a%2Cb').keys).toEqual(['a,b']);
  });

  test('parameters of other pages and features are preserved', () => {
    const base = new URLSearchParams('tab=logs&range=30d&key=old');
    const next = writeUsageFilters(base, { ...DEFAULT_USAGE_FILTERS, models: ['model-small'] });
    expect(next.get('tab')).toBe('logs');
    expect(next.has('range')).toBe(false);
    expect(next.has('key')).toBe(false);
    expect(next.getAll('model')).toEqual(['model-small']);
    // The input is never mutated.
    expect(base.toString()).toBe('tab=logs&range=30d&key=old');
  });

  test('unknown or malformed values fall back to the defaults', () => {
    const filters = parse('range=forever&gran=2h&metric=vibes&focus=&key=&key=%20&model=%20m%20');
    expect(filters.range).toBe('7d');
    expect(filters.granularity).toBe('auto');
    expect(filters.metric).toBe('tokens');
    expect(filters.focus).toBeNull();
    expect(filters.keys).toEqual([]);
    expect(filters.models).toEqual(['m']);
  });

  test('a custom range needs two real dates, and reversed dates are swapped', () => {
    expect(parse('range=custom').range).toBe('7d');
    expect(parse('range=custom&from=2026-11-01').range).toBe('7d');
    expect(parse('range=custom&from=2026-02-31&to=2026-03-02').range).toBe('7d');
    expect(parse('range=custom&from=yesterday&to=today').range).toBe('7d');
    const swapped = parse('range=custom&from=2026-11-20&to=2026-11-10');
    expect([swapped.customFrom, swapped.customTo]).toEqual(['2026-11-10', '2026-11-20']);
  });

  test('lists are deduplicated and bounded', () => {
    const many = Array.from({ length: 80 }, (_, index) => `key=k${index}`).join('&');
    expect(parse(many).keys).toHaveLength(50);
    expect(parse('key=a&key=a&key=b').keys).toEqual(['a', 'b']);
    expect(parse(`key=${'x'.repeat(129)}`).keys).toEqual([]);
  });

  test('hasActiveUsageFilters ignores the metric and the opened key', () => {
    expect(hasActiveUsageFilters(DEFAULT_USAGE_FILTERS)).toBe(false);
    expect(hasActiveUsageFilters({ ...DEFAULT_USAGE_FILTERS, metric: 'cost', focus: 'key-0a1b2c3d' })).toBe(false);
    expect(hasActiveUsageFilters({ ...DEFAULT_USAGE_FILTERS, range: '24h' })).toBe(true);
    expect(hasActiveUsageFilters({ ...DEFAULT_USAGE_FILTERS, efforts: ['low'] })).toBe(true);
    expect(hasActiveUsageFilters({ ...DEFAULT_USAGE_FILTERS, granularity: '1d' })).toBe(true);
  });

  test('the drill key is the opened key, else a lone key filter', () => {
    expect(resolveDrillKey(DEFAULT_USAGE_FILTERS)).toBeNull();
    expect(resolveDrillKey({ ...DEFAULT_USAGE_FILTERS, keys: ['a'] })).toBe('a');
    expect(resolveDrillKey({ ...DEFAULT_USAGE_FILTERS, keys: ['a', 'b'] })).toBeNull();
    expect(resolveDrillKey({ ...DEFAULT_USAGE_FILTERS, keys: ['a'], focus: 'b' })).toBe('b');
  });

  test('the request key changes with the view but not with time', () => {
    expect(usageRequestKey(DEFAULT_USAGE_FILTERS)).toBe(usageRequestKey({ ...DEFAULT_USAGE_FILTERS }));
    expect(usageRequestKey(DEFAULT_USAGE_FILTERS)).not.toBe(
      usageRequestKey({ ...DEFAULT_USAGE_FILTERS, metric: 'cost' })
    );
  });
});

describe('usage filters as a gateway query', () => {
  test('presets end now and reach back 24 hours, 7 days or 30 days', () => {
    expect(resolveUsageRange({ ...DEFAULT_USAGE_FILTERS, range: '24h' }, NOW)).toEqual({
      from: NOW_S - 86_400,
      to: NOW_S,
    });
    expect(resolveUsageRange(DEFAULT_USAGE_FILTERS, NOW)).toEqual({
      from: NOW_S - 7 * 86_400,
      to: NOW_S,
    });
    expect(resolveUsageRange({ ...DEFAULT_USAGE_FILTERS, range: '30d' }, NOW)).toEqual({
      from: NOW_S - 30 * 86_400,
      to: NOW_S,
    });
  });

  test('a custom range covers whole UTC days; `to` is the exclusive start of the next day', () => {
    const range = resolveUsageRange(
      { ...DEFAULT_USAGE_FILTERS, range: 'custom', customFrom: '2026-11-01', customTo: '2026-11-03' },
      NOW
    );
    expect(range.from).toBe(Date.parse('2026-11-01T00:00:00Z') / 1000);
    expect(range.to).toBe(Date.parse('2026-11-04T00:00:00Z') / 1000);
  });

  test('a custom range that ends today stops at now, and is never longer than 400 days', () => {
    const today = resolveUsageRange(
      { ...DEFAULT_USAGE_FILTERS, range: 'custom', customFrom: '2026-12-05', customTo: '2026-12-05' },
      NOW
    );
    expect(today).toEqual({ from: Date.parse('2026-12-05T00:00:00Z') / 1000, to: NOW_S });
    const long = resolveUsageRange(
      { ...DEFAULT_USAGE_FILTERS, range: 'custom', customFrom: '2020-01-01', customTo: '2026-12-05' },
      NOW
    );
    expect(long.to - long.from).toBe(400 * 86_400);
  });

  test('a custom range entirely in the future still asks for a valid window', () => {
    const range = resolveUsageRange(
      { ...DEFAULT_USAGE_FILTERS, range: 'custom', customFrom: '2027-01-01', customTo: '2027-01-02' },
      NOW
    );
    expect(range.to).toBeGreaterThan(range.from);
  });

  test('the query carries the lists and the granularity', () => {
    const query = toUsageQuery(everything, NOW);
    expect(query.keys).toEqual(['key-0a1b2c3d', 'key-1b2c3d4e']);
    expect(query.models).toEqual(['model-large']);
    expect(query.providers).toEqual(['provider-a', 'provider-b']);
    expect(query.efforts).toEqual(['high']);
    expect(query.granularity).toBe('1h');
  });
});

describe('usage granularity against the gateway bucket cap', () => {
  const custom = (customFrom: string, customTo: string, granularity: UsageFilters['granularity']) => ({
    ...DEFAULT_USAGE_FILTERS,
    range: 'custom' as const,
    customFrom,
    customTo,
    granularity,
  });
  const LATER = Date.parse('2026-12-07T09:00:00Z');

  test('85 whole days at 1 hour is 2040 buckets: the request goes out at 1 day instead', () => {
    const filters = custom('2026-09-12', '2026-12-05', '1h');
    const range = resolveUsageRange(filters, LATER);
    expect((range.to - range.from) / 3600).toBe(2040);
    expect(toUsageQuery(filters, LATER).granularity).toBe('1d');
    // Ending today it stops at now, and is still over the cap.
    expect(toUsageQuery(filters, NOW).granularity).toBe('1d');
    expect(toUsageQuery(custom('2026-09-12', '2026-12-05', '5m'), LATER).granularity).toBe('1d');
  });

  test('a week at 5 minutes is over the cap and goes out hourly; a day at 5 minutes fits', () => {
    expect(toUsageQuery({ ...DEFAULT_USAGE_FILTERS, granularity: '5m' }, NOW).granularity).toBe('1h');
    expect(toUsageQuery({ ...DEFAULT_USAGE_FILTERS, range: '24h', granularity: '5m' }, NOW).granularity).toBe(
      '5m'
    );
  });

  test('a choice that fits is kept, and auto is always left to the gateway', () => {
    expect(toUsageQuery({ ...DEFAULT_USAGE_FILTERS, granularity: '1h' }, NOW).granularity).toBe('1h');
    expect(toUsageQuery({ ...DEFAULT_USAGE_FILTERS, granularity: '1d' }, NOW).granularity).toBe('1d');
    expect(toUsageQuery(custom('2025-01-01', '2026-12-05', 'auto'), NOW).granularity).toBe('auto');
  });

  test('a day always fits, even for the longest range', () => {
    const longest = resolveUsageRange(custom('2020-01-01', '2026-12-05', '1d'), NOW);
    expect(usageGranularitiesFor(longest)).toEqual(['1d']);
    expect(toUsageQuery(custom('2020-01-01', '2026-12-05', '5m'), NOW).granularity).toBe('1d');
  });

  test('only the granularities that fit the range are offered', () => {
    const day = resolveUsageRange({ ...DEFAULT_USAGE_FILTERS, range: '24h' }, NOW);
    const week = resolveUsageRange(DEFAULT_USAGE_FILTERS, NOW);
    const quarter = resolveUsageRange(custom('2026-09-01', '2026-11-30', 'auto'), NOW);
    expect(usageGranularitiesFor(day)).toEqual(['5m', '1h', '1d']);
    expect(usageGranularitiesFor(week)).toEqual(['1h', '1d']);
    expect(usageGranularitiesFor(quarter)).toEqual(['1d']);
  });
});

describe('usage metric names', () => {
  test('a metric the gateway reports maps back to the panel choice, and an unknown one to tokens', () => {
    expect(usageMetricChoiceOf('est_cost_usd')).toBe('cost');
    expect(usageMetricChoiceOf('total_tokens')).toBe('tokens');
    expect(usageMetricChoiceOf('requests')).toBe('requests');
    expect(usageMetricChoiceOf('weighted_tokens')).toBe('weighted');
    expect(usageMetricChoiceOf('something_new' as never)).toBe('tokens');
  });
});
