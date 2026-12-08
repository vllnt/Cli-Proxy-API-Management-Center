import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import type { UsageFailure, UsageOptions, UsageSnapshot } from '@/stores/useUsageStatsStore';
import type { UsageThresholds } from '../flags';
import { resolveDrillKey, type UsageFilters } from '../filters';
import { formatClock, formatDay } from '../format';
import { Drilldown } from './Drilldown';
import { FilterBar } from './FilterBar';
import { KpiCards } from './KpiCards';
import { Leaderboard } from './Leaderboard';
import { StackedChart } from './StackedChart';
import styles from '../UsageDashboard.module.scss';

export type UsageExportKind = 'leaderboard' | 'timeseries';

export interface UsageViewProps {
  filters: UsageFilters;
  onFiltersChange: (next: UsageFilters) => void;
  snapshot: UsageSnapshot | null;
  options: UsageOptions;
  loading: boolean;
  /** The gateway reported that usage stats are turned off. */
  disabled: boolean;
  failure: UsageFailure | null;
  /** When the next attempt is allowed after a transient failure. */
  retryAt: number | null;
  updatedAt: number | null;
  /** The snapshot was loaded for other filters than the ones on screen. */
  stale: boolean;
  now: number;
  thresholds: UsageThresholds;
  onThresholdsChange: (next: UsageThresholds) => void;
  colorSlots: Record<string, number>;
  /** Stores a new name for a key ('' removes it) and shows it without a refresh. */
  onRenameKey: (id: string, name: string) => Promise<void>;
  onRefresh: () => void;
  onExport: (kind: UsageExportKind) => void;
}

const waitLabel = (t: (key: string, values?: Record<string, unknown>) => string, ms: number) =>
  ms <= 60_000
    ? t('usage_stats.wait_soon')
    : t('usage_stats.wait_minutes', { minutes: Math.ceil(ms / 60_000) });

function LoadingSkeleton() {
  const { t } = useTranslation();
  return (
    <div className={styles.skeletons} role="status" aria-label={t('usage_stats.state_loading')}>
      <Skeleton height={260} rounded={16} />
      <Skeleton height={200} rounded={16} />
    </div>
  );
}

export function UsageDashboardView(props: UsageViewProps) {
  const { filters, snapshot, failure, retryAt, now, loading, disabled, stale } = props;
  const { t, i18n } = useTranslation();
  const waitMs = retryAt === null ? 0 : Math.max(0, retryAt - now);
  const blocked = waitMs > 0;
  const rateLimited = failure?.status === 429 || failure?.status === 503;
  const updated = props.updatedAt === null ? '' : formatClock(props.updatedAt, i18n.language);

  const change = (changes: Partial<UsageFilters>) => props.onFiltersChange({ ...filters, ...changes });
  const drill = snapshot?.drill ?? null;
  const drillKeyId = resolveDrillKey(filters);
  const drillLabel = drill
    ? (props.options.keys.find((option) => option.id === drill.key)?.label ??
      snapshot?.leaderboard.rows.find((row) => row.id === drill.key)?.label ??
      '')
    : '';
  const hasUsage = (snapshot?.leaderboard.rows.length ?? 0) > 0;
  const collectedSince = snapshot ? formatDay(snapshot.summary.coverage.since, i18n.language) : '';

  const retryButton = (
    <button type="button" className={styles.ghostButton} disabled={blocked} onClick={props.onRefresh}>
      {blocked ? t('usage_stats.retry_in', { time: waitLabel(t, waitMs) }) : t('usage_stats.retry')}
    </button>
  );

  return (
    <>
      <header className={styles.sectionHead}>
        <span className={styles.eyebrow}>{t('usage_stats.eyebrow')}</span>
        <div className={styles.titleRow}>
          <h2 className={styles.sectionTitle} id="usage-title">
            {t('usage_stats.title')}
          </h2>
          <div className={styles.refreshBox}>
            {updated && <span className={styles.updated}>{t('usage_stats.updated_at', { time: updated })}</span>}
            <button
              type="button"
              className={styles.ghostButton}
              disabled={loading || blocked || disabled}
              onClick={props.onRefresh}
            >
              {loading ? t('usage_stats.refreshing') : t('usage_stats.refresh')}
            </button>
          </div>
        </div>
        <p className={styles.sectionDescription}>{t('usage_stats.description')}</p>
      </header>

      <FilterBar filters={filters} options={props.options} onChange={props.onFiltersChange} now={props.now} />

      {snapshot && failure && (
        <p className={styles.notice} role="status">
          {rateLimited && blocked
            ? t('usage_stats.stale_limited', { time: updated, wait: waitLabel(t, waitMs) })
            : t('usage_stats.stale_failed', { time: updated, reason: failure.message })}
        </p>
      )}
      {snapshot && stale && !failure && (
        <p className={styles.notice} role="status">
          {t('usage_stats.state_updating')}
        </p>
      )}

      {disabled ? (
        <EmptyState title={t('usage_stats.disabled_title')} description={t('usage_stats.disabled_hint')} />
      ) : !snapshot && failure ? (
        <EmptyState
          title={t('usage_stats.error_title')}
          description={rateLimited ? t('usage_stats.error_rate_limited') : failure.message}
          action={retryButton}
        />
      ) : !snapshot ? (
        <>
          <KpiCards summary={null} />
          <LoadingSkeleton />
        </>
      ) : (
        <div className={`${styles.content} ${stale || loading ? styles.contentBusy : ''}`} aria-busy={loading}>
          <KpiCards summary={snapshot.summary} />
          <p className={styles.estimateNote}>
            {t('usage_stats.estimate_note')}
            {collectedSince && ` ${t('usage_stats.coverage', { since: collectedSince })}`}
          </p>
          {hasUsage ? (
            <>
              <Leaderboard
                board={snapshot.leaderboard}
                metric={filters.metric}
                thresholds={props.thresholds}
                onThresholdsChange={props.onThresholdsChange}
                openKey={drillKeyId}
                onOpenKey={(focus) => change({ focus })}
                onRenameKey={props.onRenameKey}
                colorSlots={props.colorSlots}
                onExport={() => props.onExport('leaderboard')}
              />
              <StackedChart
                data={snapshot.timeseries}
                metric={filters.metric}
                onMetricChange={(metric) => change({ metric })}
                colorSlots={props.colorSlots}
                onExport={() => props.onExport('timeseries')}
              />
              {drill && (
                <Drilldown
                  keyId={drill.key}
                  keyLabel={drillLabel}
                  models={drill.models}
                  efforts={drill.efforts}
                  onClose={filters.focus ? () => change({ focus: null }) : undefined}
                />
              )}
            </>
          ) : (
            <EmptyState title={t('usage_stats.empty_title')} description={t('usage_stats.empty_hint')} />
          )}
        </div>
      )}
    </>
  );
}
