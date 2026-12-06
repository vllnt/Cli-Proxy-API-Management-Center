import { useTranslation } from 'react-i18next';
import type { UsageLeaderboard } from '@/services/api';
import { formatCompactNumber } from '@/utils/format';
import { formatFraction, formatUsd } from '../format';
import { keyDisplayName, rowDisplayName } from '../keyNames';
import styles from '../UsageDashboard.module.scss';

interface DrilldownProps {
  keyId: string;
  keyLabel: string;
  models: UsageLeaderboard;
  efforts: UsageLeaderboard;
  /** Absent when the breakdown comes from a single-key filter, which has its own reset. */
  onClose?: () => void;
}

function BreakdownList({ title, board }: { title: string; board: UsageLeaderboard }) {
  const { i18n } = useTranslation();
  return (
    <div className={styles.breakdown}>
      <h4 className={styles.breakdownTitle}>{title}</h4>
      <ul className={styles.breakdownList}>
        {board.rows.map((row) => (
          <li key={row.id} className={styles.breakdownRow}>
            <span className={styles.breakdownName}>{rowDisplayName(row.id, row.label)}</span>
            <span className={styles.shareBar} aria-hidden="true">
              <i style={{ width: `${(Math.max(0, Math.min(1, row.shareTokens)) * 100).toFixed(1)}%` }} />
            </span>
            <span className={styles.breakdownValue}>{formatFraction(row.shareTokens)}</span>
            <span className={styles.breakdownValue} title={row.totalTokens.toLocaleString(i18n.language)}>
              {formatCompactNumber(row.totalTokens)}
            </span>
            <span className={styles.breakdownValue}>{formatUsd(row.estCostUsd, i18n.language)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Drilldown({ keyId, keyLabel, models, efforts, onClose }: DrilldownProps) {
  const { t } = useTranslation();
  const empty = models.rows.length === 0 && efforts.rows.length === 0;
  return (
    <section className={styles.panel} aria-labelledby="usage-drill-title">
      <header className={styles.panelHeader}>
        <h3 className={styles.panelTitle} id="usage-drill-title">
          {t('usage_stats.drill_title', { key: keyDisplayName(keyId, keyLabel) })}
        </h3>
        {onClose && (
          <button type="button" className={styles.ghostButton} onClick={onClose}>
            {t('usage_stats.drill_close')}
          </button>
        )}
      </header>
      {empty ? (
        <p className={styles.emptyNote}>{t('usage_stats.drill_empty')}</p>
      ) : (
        <div className={styles.breakdownGrid}>
          <BreakdownList title={t('usage_stats.drill_models')} board={models} />
          <BreakdownList title={t('usage_stats.drill_efforts')} board={efforts} />
        </div>
      )}
    </section>
  );
}
