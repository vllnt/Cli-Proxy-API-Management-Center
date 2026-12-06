import { formatCompactNumber, formatPercent } from '@/utils/format';
import type { UsageMetricChoice } from './filters';

export const formatUsd = (value: number, locale?: string): string => {
  if (!Number.isFinite(value) || value <= 0) return '$0.00';
  if (value < 0.01) return '<$0.01';
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    notation: value >= 10_000 ? 'compact' : 'standard',
    maximumFractionDigits: 2,
  }).format(value);
};

export const formatMetricValue = (
  metric: UsageMetricChoice,
  value: number,
  locale?: string
): string => (metric === 'cost' ? formatUsd(value, locale) : formatCompactNumber(value));

/** A 0..1 fraction as a percentage ("0.42" becomes "42%"). */
export const formatFraction = (fraction: number): string => formatPercent(fraction * 100, 0);

const bucketFormatter = (locale: string | undefined, granularity: string) =>
  new Intl.DateTimeFormat(
    locale,
    granularity === '1d'
      ? { timeZone: 'UTC', month: 'short', day: 'numeric' }
      : { timeZone: 'UTC', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
  );

/** Bucket start in UTC, the zone the gateway aligns buckets to. */
export const formatBucket = (iso: string, granularity: string, locale?: string): string => {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? iso : bucketFormatter(locale, granularity).format(at);
};

export const formatClock = (at: number, locale?: string): string =>
  new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(at);

/** A calendar day in UTC, the zone the gateway counts days in. */
export const formatDay = (iso: string, locale?: string): string => {
  const at = Date.parse(iso);
  return Number.isNaN(at)
    ? ''
    : new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'medium' }).format(at);
};
