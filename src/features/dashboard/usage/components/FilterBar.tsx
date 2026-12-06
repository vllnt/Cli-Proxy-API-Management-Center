import { useTranslation } from 'react-i18next';
import { Select } from '@/components/ui/Select';
import type { UsageOptions } from '@/stores/useUsageStatsStore';
import {
  DEFAULT_USAGE_FILTERS,
  USAGE_GRANULARITIES,
  USAGE_RANGES,
  effectiveUsageGranularity,
  hasActiveUsageFilters,
  resolveUsageRange,
  usageGranularitiesFor,
  type UsageFilters,
} from '../filters';
import { keyDisplayName, safeKeyId } from '../keyNames';
import { MultiSelect } from './MultiSelect';
import styles from '../UsageDashboard.module.scss';

interface FilterBarProps {
  filters: UsageFilters;
  options: UsageOptions;
  onChange: (next: UsageFilters) => void;
  /** Current time in ms, owned by the container so render stays pure. */
  now: number;
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const asOptions = (values: readonly string[]) => values.map((value) => ({ value, label: value }));

export function FilterBar({ filters, options, onChange, now }: FilterBarProps) {
  const { t } = useTranslation();
  const patch = (changes: Partial<UsageFilters>) => onChange({ ...filters, ...changes });

  const pickRange = (range: UsageFilters['range']) => {
    if (range !== 'custom') return patch({ range, customFrom: '', customTo: '' });
    // Start the custom range from what was on screen: the last 7 days.
    patch({ range, customFrom: isoDay(now - 6 * 86_400_000), customTo: isoDay(now) });
  };

  // Only granularities the gateway accepts for this range are offered; a stored choice that no
  // longer fits shows (and requests) the next coarser one, and returns if the range shrinks.
  const range = resolveUsageRange(filters, now);
  const fitting = usageGranularitiesFor(range);
  const granularityChoices = USAGE_GRANULARITIES.filter(
    (value) => value === 'auto' || fitting.includes(value)
  );

  const keyOptions = options.keys.map((option) => ({
    value: option.id,
    label: keyDisplayName(option.id, option.label),
  }));

  return (
    <div className={styles.filters} role="group" aria-label={t('usage_stats.filters_aria')}>
      <div className={styles.filterField}>
        <span className={styles.filterLabel} id="usage-range-label">
          {t('usage_stats.range_label')}
        </span>
        <div className={styles.segmented} role="group" aria-labelledby="usage-range-label">
          {USAGE_RANGES.map((range) => (
            <button
              key={range}
              type="button"
              className={`${styles.segment} ${filters.range === range ? styles.segmentActive : ''}`}
              aria-pressed={filters.range === range}
              onClick={() => pickRange(range)}
            >
              {t(`usage_stats.range_${range}`)}
            </button>
          ))}
        </div>
      </div>

      {filters.range === 'custom' && (
        <div className={styles.filterField}>
          <span className={styles.filterLabel}>{t('usage_stats.range_max')}</span>
          <div className={styles.dateRow}>
            <label className={styles.dateField}>
              <span>{t('usage_stats.range_from')}</span>
              <input
                type="date"
                value={filters.customFrom}
                max={filters.customTo || undefined}
                onChange={(event) => event.target.value && patch({ customFrom: event.target.value })}
              />
            </label>
            <label className={styles.dateField}>
              <span>{t('usage_stats.range_to')}</span>
              <input
                type="date"
                value={filters.customTo}
                min={filters.customFrom || undefined}
                onChange={(event) => event.target.value && patch({ customTo: event.target.value })}
              />
            </label>
          </div>
        </div>
      )}

      <MultiSelect
        label={t('usage_stats.filter_keys')}
        options={keyOptions}
        selected={filters.keys}
        onChange={(keys) => patch({ keys })}
        unknownLabel={safeKeyId}
      />
      <MultiSelect
        label={t('usage_stats.filter_models')}
        options={asOptions(options.models)}
        selected={filters.models}
        onChange={(models) => patch({ models })}
      />
      <MultiSelect
        label={t('usage_stats.filter_providers')}
        options={asOptions(options.providers)}
        selected={filters.providers}
        onChange={(providers) => patch({ providers })}
      />
      <MultiSelect
        label={t('usage_stats.filter_efforts')}
        options={asOptions(options.efforts)}
        selected={filters.efforts}
        onChange={(efforts) => patch({ efforts })}
      />

      <div className={styles.filterField}>
        <span className={styles.filterLabel} id="usage-granularity-label">
          {t('usage_stats.granularity_label')}
        </span>
        <Select
          size="sm"
          value={effectiveUsageGranularity(filters.granularity, range)}
          options={granularityChoices.map((value) => ({
            value,
            label: t(`usage_stats.granularity_${value}`),
          }))}
          onChange={(value) => patch({ granularity: value as UsageFilters['granularity'] })}
          ariaLabelledBy="usage-granularity-label"
        />
      </div>

      {hasActiveUsageFilters(filters) && (
        <button
          type="button"
          className={styles.linkButton}
          onClick={() =>
            onChange({ ...DEFAULT_USAGE_FILTERS, metric: filters.metric, focus: filters.focus })
          }
        >
          {t('usage_stats.reset_filters')}
        </button>
      )}
    </div>
  );
}
