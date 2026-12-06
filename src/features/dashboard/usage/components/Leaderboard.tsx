import { useTranslation } from 'react-i18next';
import type { UsageLeaderboard, UsageLeaderboardRow } from '@/services/api';
import { evaluateUsageFlags, type UsageFlagReason, type UsageThresholds } from '../flags';
import { formatFraction, formatUsd } from '../format';
import { USAGE_COLOR_SLOTS } from '../stacking';
import { keyDisplayName } from '../keyNames';
import type { UsageMetricChoice } from '../filters';
import { formatCompactNumber, formatPercent } from '@/utils/format';
import { ThresholdsPopover } from './ThresholdsPopover';
import styles from '../UsageDashboard.module.scss';

interface LeaderboardProps {
  board: UsageLeaderboard;
  metric: UsageMetricChoice;
  thresholds: UsageThresholds;
  onThresholdsChange: (next: UsageThresholds) => void;
  /** The key whose breakdown is open. */
  openKey: string | null;
  onOpenKey: (id: string | null) => void;
  colorSlots: Record<string, number>;
  onExport: () => void;
}

const trendOf = (changePct: number | null) =>
  changePct === null ? 'new' : changePct > 0.0005 ? 'up' : changePct < -0.0005 ? 'down' : 'flat';

const TREND_GLYPH = { up: '▲', down: '▼', flat: '–', new: '•' } as const;

function Trend({ changePct }: { changePct: number | null }) {
  const { t } = useTranslation();
  const kind = trendOf(changePct);
  const pct = formatPercent(Math.abs((changePct ?? 0) * 100), 0);
  return (
    <span className={`${styles.trend} ${styles[`trend_${kind}`]}`}>
      <span aria-hidden="true">{TREND_GLYPH[kind]}</span>
      <span aria-hidden="true">{t(`usage_stats.trend_${kind}`, { pct })}</span>
      <span className={styles.srOnly}>{t(`usage_stats.trend_${kind}_sr`, { pct })}</span>
    </span>
  );
}

function FlagChips({
  reasons,
  thresholds,
}: {
  reasons: UsageFlagReason[];
  thresholds: UsageThresholds;
}) {
  const { t } = useTranslation();
  if (reasons.length === 0) return <span className={styles.flagOk}>{t('usage_stats.flag_ok')}</span>;
  return (
    <span className={styles.flagGroup}>
      <span className={styles.flagOver}>{t('usage_stats.flag_over')}</span>
      {reasons.map((reason) => {
        const value = reason.kind === 'spike' ? reason.value.toFixed(1) : formatFraction(reason.value);
        const threshold =
          reason.kind === 'spike' ? String(thresholds.spike) : formatFraction(thresholds[reason.kind]);
        const chipKey = `usage_stats.flag_${reason.kind}`;
        return (
          <span
            key={reason.kind}
            className={styles.flagChip}
            title={t(`${chipKey}_hint`, { pct: value, factor: value, threshold })}
          >
            {t(chipKey, { pct: value, factor: value })}
          </span>
        );
      })}
    </span>
  );
}

function BoardRow({
  row,
  total,
  thresholds,
  open,
  onOpen,
  swatchSlot,
  locale,
}: {
  row: UsageLeaderboardRow;
  total: number;
  thresholds: UsageThresholds;
  open: boolean;
  onOpen: () => void;
  swatchSlot: number | undefined;
  locale: string;
}) {
  const { t } = useTranslation();
  const name = keyDisplayName(row.id, row.label);
  const reasons = evaluateUsageFlags(row, thresholds, total);
  const share = Math.max(0, Math.min(1, row.shareTokens));
  return (
    <tr className={`${open ? styles.rowOpen : ''} ${reasons.length > 0 ? styles.rowFlagged : ''}`}>
      <th scope="row" className={styles.keyCell}>
        <button
          type="button"
          className={styles.keyButton}
          aria-pressed={open}
          aria-label={t('usage_stats.select_key', { key: name })}
          onClick={onOpen}
        >
          <i
            className={styles.swatch}
            style={{
              background:
                swatchSlot === undefined
                  ? 'var(--usage-other)'
                  : `var(--usage-s${(swatchSlot % USAGE_COLOR_SLOTS) + 1})`,
            }}
            aria-hidden="true"
          />
          <span className={styles.keyName}>{name}</span>
        </button>
        {/* Narrow screens drop the Trend column and show it here instead. */}
        <span className={styles.mobileTrend}>
          <Trend changePct={row.changePct} />
        </span>
      </th>
      <td className={`${styles.num} ${styles.colWide}`}>{row.requests.toLocaleString(locale)}</td>
      <td className={styles.num} title={row.totalTokens.toLocaleString(locale)}>
        {formatCompactNumber(row.totalTokens)}
      </td>
      <td className={styles.num}>{formatUsd(row.estCostUsd, locale)}</td>
      <td className={`${styles.shareCell} ${styles.colWide}`}>
        <span className={styles.shareBar} aria-hidden="true">
          <i style={{ width: `${(share * 100).toFixed(1)}%` }} />
        </span>
        <span className={styles.shareText}>{formatFraction(row.shareTokens)}</span>
      </td>
      <td className={styles.colWide}>
        <Trend changePct={row.changePct} />
      </td>
      <td>
        <FlagChips reasons={reasons} thresholds={thresholds} />
      </td>
    </tr>
  );
}

export function Leaderboard({
  board,
  metric,
  thresholds,
  onThresholdsChange,
  openKey,
  onOpenKey,
  colorSlots,
  onExport,
}: LeaderboardProps) {
  const { t, i18n } = useTranslation();
  const metricName = t(`usage_stats.metric_${metric}`);
  return (
    <section className={styles.panel} aria-labelledby="usage-board-title">
      <header className={styles.panelHeader}>
        <div>
          <h3 className={styles.panelTitle} id="usage-board-title">
            {t('usage_stats.board_title')}
          </h3>
          <p className={styles.panelDescription}>
            {t('usage_stats.board_description', { metric: metricName })}
          </p>
        </div>
        <div className={styles.panelActions}>
          <ThresholdsPopover thresholds={thresholds} onChange={onThresholdsChange} />
          <button type="button" className={styles.ghostButton} onClick={onExport}>
            {t('usage_stats.export_leaderboard')}
          </button>
        </div>
      </header>
      <div className={styles.tableScroll}>
        <table className={styles.table} aria-label={t('usage_stats.board_aria')}>
          <thead>
            <tr>
              <th scope="col">{t('usage_stats.col_key')}</th>
              <th scope="col" className={`${styles.num} ${styles.colWide}`}>
                {t('usage_stats.col_requests')}
              </th>
              <th scope="col" className={styles.num}>
                {t('usage_stats.col_tokens')}
              </th>
              <th scope="col" className={styles.num}>
                {t('usage_stats.col_cost')} <span className={styles.estimateBadge}>{t('usage_stats.estimate_short')}</span>
              </th>
              <th scope="col" className={styles.colWide}>
                {t('usage_stats.col_share')}
              </th>
              <th scope="col" className={styles.colWide}>
                {t('usage_stats.col_trend')}
              </th>
              <th scope="col">{t('usage_stats.col_status')}</th>
            </tr>
          </thead>
          <tbody>
            {board.rows.map((row) => (
              <BoardRow
                key={row.id}
                row={row}
                total={board.rows.length}
                thresholds={thresholds}
                open={openKey === row.id}
                onOpen={() => onOpenKey(openKey === row.id ? null : row.id)}
                swatchSlot={colorSlots[row.id]}
                locale={i18n.language}
              />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
