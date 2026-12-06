import { useTranslation } from 'react-i18next';
import { Skeleton } from '@/components/ui/Skeleton';
import type { UsageSummary, UsageTotals } from '@/services/api';
import { formatCompactNumber } from '@/utils/format';
import { formatUsd } from '../format';
import styles from '../UsageDashboard.module.scss';

interface KpiCardsProps {
  summary: UsageSummary | null;
}

const WINDOWS = [
  { id: 'today', labelKey: 'usage_stats.window_today', pick: (s: UsageSummary) => s.windows.today },
  { id: '7d', labelKey: 'usage_stats.window_7d', pick: (s: UsageSummary) => s.windows.d7 },
  { id: '30d', labelKey: 'usage_stats.window_30d', pick: (s: UsageSummary) => s.windows.d30 },
] as const;

function KpiCard({ label, totals, locale }: { label: string; totals: UsageTotals; locale: string }) {
  const { t } = useTranslation();
  return (
    <article className={styles.kpiCard}>
      <span className={styles.kpiLabel}>{label}</span>
      <strong className={styles.kpiValue} title={totals.totalTokens.toLocaleString(locale)}>
        {formatCompactNumber(totals.totalTokens)}
        <span className={styles.kpiUnit}>{t('usage_stats.kpi_tokens')}</span>
      </strong>
      <div className={styles.kpiCostRow}>
        <span className={styles.kpiCost} title={t('usage_stats.estimate_note')}>
          {formatUsd(totals.estCostUsd, locale)}
        </span>
        <span className={styles.estimateBadge}>{t('usage_stats.estimate_short')}</span>
      </div>
      <span className={styles.kpiHint}>
        {t('usage_stats.kpi_requests', {
          requests: totals.requests.toLocaleString(locale),
          failed: totals.failed.toLocaleString(locale),
        })}
      </span>
      {totals.unpricedTokens > 0 && (
        <span className={styles.kpiWarn}>
          {t('usage_stats.unpriced', { count: totals.unpricedTokens.toLocaleString(locale) })}
        </span>
      )}
    </article>
  );
}

export function KpiCards({ summary }: KpiCardsProps) {
  const { t, i18n } = useTranslation();
  return (
    <section className={styles.kpiRow} aria-label={t('usage_stats.kpi_aria')}>
      {WINDOWS.map((window) =>
        summary ? (
          <KpiCard
            key={window.id}
            label={t(window.labelKey)}
            totals={window.pick(summary)}
            locale={i18n.language}
          />
        ) : (
          <article key={window.id} className={styles.kpiCard} aria-hidden="true">
            <Skeleton width="40%" height={12} />
            <Skeleton width="65%" height={30} />
            <Skeleton width="45%" height={16} />
            <Skeleton width="55%" height={12} />
          </article>
        )
      )}
    </section>
  );
}
