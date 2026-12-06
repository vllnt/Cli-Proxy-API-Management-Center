import { describe, expect, test } from 'bun:test';
import {
  LEADERBOARD_CSV_HEADER,
  csvEscape,
  leaderboardToCsv,
  timeseriesToCsv,
  toCsv,
} from '@/features/dashboard/usage/csv';
import { DEFAULT_USAGE_THRESHOLDS } from '@/features/dashboard/usage/flags';
import {
  normalizeUsageLeaderboard,
  normalizeUsageTimeseries,
  type UsageLeaderboard,
} from '@/services/api';
import { maskApiKey } from '@/utils/format';
import { BATCH, CI_BOT, TEAM_A, UNLABELED, rawKeyRows, rawLeaderboard, rawTimeseries } from './helpers/usageStats';

const lines = (csv: string) => csv.split('\r\n').filter((line) => line !== '');
const board = () => normalizeUsageLeaderboard(rawLeaderboard());

describe('csvEscape', () => {
  test('plain text and empty cells are written as they are', () => {
    expect(csvEscape('team-a')).toBe('team-a');
    expect(csvEscape('')).toBe('');
    expect(csvEscape(null)).toBe('');
    expect(csvEscape(undefined)).toBe('');
  });

  test('commas, quotes and line breaks are quoted, and quotes are doubled', () => {
    expect(csvEscape('a,b')).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape('line\nbreak')).toBe('"line\nbreak"');
    expect(csvEscape('line\r\nbreak')).toBe('"line\r\nbreak"');
  });

  test('numbers and booleans are written plainly; non-finite numbers are blank', () => {
    expect(csvEscape(12.5)).toBe('12.5');
    expect(csvEscape(-3)).toBe('-3');
    expect(csvEscape(0)).toBe('0');
    expect(csvEscape(true)).toBe('true');
    expect(csvEscape(false)).toBe('false');
    expect(csvEscape(Number.NaN)).toBe('');
    expect(csvEscape(Number.POSITIVE_INFINITY)).toBe('');
  });

  test('text a spreadsheet would run as a formula is defused with a leading apostrophe', () => {
    expect(csvEscape('=SUM(A1:A9)')).toBe("'=SUM(A1:A9)");
    expect(csvEscape('+1')).toBe("'+1");
    expect(csvEscape('-1')).toBe("'-1");
    expect(csvEscape('@cmd')).toBe("'@cmd");
    expect(csvEscape('\tcell')).toBe("'\tcell");
    // The guard and the quoting combine.
    expect(csvEscape('=A1,B1')).toBe('"\'=A1,B1"');
    // Only a leading character is dangerous.
    expect(csvEscape('a=b')).toBe('a=b');
  });

  test('rows end with CRLF, as RFC 4180 asks', () => {
    expect(toCsv([['a', 1], ['b,c', 2]])).toBe('a,1\r\n"b,c",2\r\n');
  });
});

describe('leaderboard CSV', () => {
  test('has one header row and one row per key, with the estimate named in the cost column', () => {
    const rows = lines(leaderboardToCsv(board(), DEFAULT_USAGE_THRESHOLDS));
    expect(rows).toHaveLength(1 + 4);
    expect(rows[0]).toBe(LEADERBOARD_CSV_HEADER.join(','));
    expect(rows[0]).toContain('est_cost_usd (estimate)');
  });

  test('identifies a key by id and label only, with the verdict of the flag rules', () => {
    const rows = lines(leaderboardToCsv(board(), DEFAULT_USAGE_THRESHOLDS));
    const header = rows[0].split(',');
    const cell = (row: string, name: string) => row.split(',')[header.indexOf(name)];

    const teamA = rows.find((row) => row.startsWith(TEAM_A.id)) ?? '';
    expect(cell(teamA, 'label')).toBe('team-a');
    expect(cell(teamA, 'total_tokens')).toBe('2600000');
    expect(cell(teamA, 'budget_used_pct')).toBe('0.91');
    expect(cell(teamA, 'flagged')).toBe('true');
    expect(teamA.endsWith('budget share')).toBe(true);

    const ciBot = rows.find((row) => row.startsWith(CI_BOT.id)) ?? '';
    expect(cell(ciBot, 'flagged')).toBe('true');
    expect(ciBot.endsWith('spike')).toBe(true);

    const batch = rows.find((row) => row.startsWith(BATCH.id)) ?? '';
    expect(cell(batch, 'budget_used_pct')).toBe('');
    expect(cell(batch, 'change_pct')).toBe('');
    expect(cell(batch, 'flagged')).toBe('false');

    const unlabeled = rows.find((row) => row.startsWith(UNLABELED.id)) ?? '';
    expect(cell(unlabeled, 'label')).toBe('');
  });

  test('the thresholds in use decide the flag column', () => {
    const lenient = { budget: 1, share: 1, spike: 50 };
    const rows = lines(leaderboardToCsv(board(), lenient)).slice(1);
    expect(rows.every((row) => row.split(',').slice(-2)[0] === 'false')).toBe(true);
  });

  test('a label is quoted and defused, never trusted', () => {
    const tricky: UsageLeaderboard = normalizeUsageLeaderboard(
      rawLeaderboard([{ ...rawKeyRows()[0], label: '=HYPERLINK("x","y"),z' }])
    );
    const text = leaderboardToCsv(tricky, DEFAULT_USAGE_THRESHOLDS);
    expect(text).toContain('"\'=HYPERLINK(""x"",""y""),z"');
  });

  test('an id that is not a gateway id is masked instead of exported', () => {
    const unexpected = ['unexpected', 'identifier', '0123456789abcdef'].join('-');
    const odd = normalizeUsageLeaderboard(rawLeaderboard([{ ...rawKeyRows()[0], id: unexpected, label: '' }]));
    const text = leaderboardToCsv(odd, DEFAULT_USAGE_THRESHOLDS);
    expect(text).not.toContain(unexpected);
    expect(text).toContain(maskApiKey(unexpected));
  });

  test('non-key breakdowns (model, effort) keep their names and are not flagged', () => {
    const models = normalizeUsageLeaderboard(
      rawLeaderboard([{ ...rawKeyRows()[0], id: 'model-large', label: '' }])
    );
    const text = lines(leaderboardToCsv(models, DEFAULT_USAGE_THRESHOLDS, 'other'));
    expect(text[1].startsWith('model-large,')).toBe(true);
    expect(text[1].split(',').slice(-2)).toEqual(['false', '']);
  });
});

describe('time series CSV', () => {
  const series = () => normalizeUsageTimeseries(rawTimeseries());

  test('one row per bucket and one column per series, named by label else id', () => {
    const rows = lines(timeseriesToCsv(series()));
    expect(rows[0]).toBe('bucket (total_tokens),team-a,ci-bot,batch-jobs,other');
    expect(rows).toHaveLength(1 + 4);
    expect(rows[1]).toBe('2026-12-05T08:00:00Z,100,50,10,5');
    expect(rows[4]).toBe('2026-12-05T11:00:00Z,400,100,30,5');
  });

  test('an unlabeled key is named by its id', () => {
    const data = normalizeUsageTimeseries({
      ...rawTimeseries(),
      series: [{ ...UNLABELED, values: [1, 2, 3, 4], total: 10 }],
    });
    expect(lines(timeseriesToCsv(data))[0]).toBe(`bucket (total_tokens),${UNLABELED.id}`);
  });

  test('a cost series says it is an estimate', () => {
    const data = normalizeUsageTimeseries(rawTimeseries('est_cost_usd'));
    expect(lines(timeseriesToCsv(data))[0].startsWith('bucket (est_cost_usd (estimate))')).toBe(true);
  });

  test('two series with the same label stay distinguishable by id', () => {
    const data = normalizeUsageTimeseries({
      ...rawTimeseries(),
      series: [
        { id: 'key-0a1b2c3d', label: 'shared', values: [1, 1, 1, 1], total: 4 },
        { id: 'key-1b2c3d4e', label: 'shared', values: [2, 2, 2, 2], total: 8 },
      ],
    });
    expect(lines(timeseriesToCsv(data))[0]).toBe(
      'bucket (total_tokens),shared (key-0a1b2c3d),shared (key-1b2c3d4e)'
    );
  });

  test('a series shorter than the buckets is padded with zeros', () => {
    const data = normalizeUsageTimeseries({
      ...rawTimeseries(),
      series: [{ ...TEAM_A, values: [7], total: 7 }],
    });
    expect(lines(timeseriesToCsv(data)).slice(1).map((row) => row.split(',')[1])).toEqual(['7', '0', '0', '0']);
  });
});
