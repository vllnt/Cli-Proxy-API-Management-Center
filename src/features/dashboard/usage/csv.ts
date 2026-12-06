/**
 * CSV export of the leaderboard and the time series (client side, key labels and ids only).
 * Cells follow RFC 4180 quoting. Text that a spreadsheet would run as a formula is prefixed
 * with an apostrophe, because key labels are free text chosen by whoever edits the config.
 */

import type { UsageLeaderboard, UsageTimeseries } from '@/services/api';
import { evaluateUsageFlags, type UsageThresholds } from './flags';
import { keyDisplayName, safeKeyId } from './keyNames';

export type CsvCell = string | number | boolean | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;

export const csvEscape = (cell: CsvCell): string => {
  if (cell === null || cell === undefined) return '';
  if (typeof cell === 'number') return Number.isFinite(cell) ? String(cell) : '';
  if (typeof cell === 'boolean') return cell ? 'true' : 'false';
  const text = FORMULA_START.test(cell) ? `'${cell}` : cell;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const toCsv = (rows: readonly (readonly CsvCell[])[]): string =>
  rows.map((row) => row.map(csvEscape).join(',')).join('\r\n') + '\r\n';

export const LEADERBOARD_CSV_HEADER = [
  'id',
  'label',
  'requests',
  'failed',
  'input_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
  'output_tokens',
  'reasoning_tokens',
  'total_tokens',
  'weighted_tokens',
  'est_cost_usd (estimate)',
  'share_tokens',
  'change_pct',
  'budget_used_pct',
  'flagged',
  'flag_reasons',
] as const;

/** What the rows are grouped by: only keys can be secrets, so only keys are masked and flagged. */
type BoardKind = 'key' | 'other';

/** Leaderboard rows as shown, including the flag verdict under the given thresholds. */
export const leaderboardToCsv = (
  board: UsageLeaderboard,
  thresholds: UsageThresholds,
  kind: BoardKind = 'key'
): string => {
  const rows = board.rows.map((row) => {
    const reasons = kind === 'key' ? evaluateUsageFlags(row, thresholds, board.rows.length) : [];
    return [
      kind === 'key' ? safeKeyId(row.id) : row.id,
      row.label,
      row.requests,
      row.failed,
      row.inputTokens,
      row.cacheReadTokens,
      row.cacheWriteTokens,
      row.outputTokens,
      row.reasoningTokens,
      row.totalTokens,
      row.weightedTokens,
      row.estCostUsd,
      row.shareTokens,
      row.changePct,
      row.budget?.usedPct ?? null,
      reasons.length > 0,
      reasons.map((reason) => reason.kind).join(' '),
    ];
  });
  return toCsv([[...LEADERBOARD_CSV_HEADER], ...rows]);
};

/** One column per series (label, else id) and one row per bucket. */
export const timeseriesToCsv = (data: UsageTimeseries, kind: BoardKind = 'key'): string => {
  const idOf = (series: UsageTimeseries['series'][number]) =>
    kind === 'key' ? safeKeyId(series.id) : series.id;
  const nameOf = (series: UsageTimeseries['series'][number]) =>
    kind === 'key' ? keyDisplayName(series.id, series.label) : series.label || series.id;
  const names = data.series.map(nameOf);
  // Two series could share a name; keep every column distinguishable by its id.
  const header = data.series.map((series, index) =>
    names.indexOf(names[index]) === names.lastIndexOf(names[index])
      ? names[index]
      : `${names[index]} (${idOf(series)})`
  );
  const unit = data.metric === 'est_cost_usd' ? ' (estimate)' : '';
  const rows = data.buckets.map((bucket, index) => [
    bucket,
    ...data.series.map((series) => series.values[index] ?? 0),
  ]);
  return toCsv([[`bucket (${data.metric}${unit})`, ...header], ...rows]);
};
