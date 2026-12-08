import { QuotaErrorMessage } from '@/features/quota/components/QuotaErrorMessage';
import { ProviderArtwork } from '@/components/common/ProviderArtwork';
/**
 * Provider quota card: identity, loading/error state, quota body, and actions.
 * Claude observations remain visible while refreshing or after a failed read.
 */

import { useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { IconChevronDown, IconRefreshCw } from '@/components/ui/icons';
import type { ClaudeQuotaState, CodexQuotaState, ResolvedTheme } from '@/types';
import { maskEmailText } from '@/utils/format';
import { getQuotaCacheKey, getQuotaDisplayName } from '@/utils/quota/identity';
import { normalizeAuthIndex } from '@/utils/authIndex';
import { resolveQuotaRetryAt, useQuotaFreshnessStore } from '@/stores/useQuotaFreshnessStore';
import {
  getAuthFileIcon,
  getThemeSurfaceIconBackground,
  getTypeLabel,
  isThemeSurfaceIconProvider,
} from '@/features/authFiles/constants';
import { bindQuotaClasses } from '../types';
import { QUOTA_ADAPTERS, type QuotaCardState } from '../providers';
import { isQuotaRefreshDisabled, type QuotaFileEntry } from '../logic';
import { useClaudeResetGrants } from '../providers/claude/ClaudeResetGrants';
import { ClaudeResetGrantDialog } from '../providers/claude/ClaudeResetGrantDialog';
import { ClaudeResetGrantDetails } from '../providers/claude/ClaudeResetGrantDetails';
import { hasClaudeUsageData } from '../providers/claude/data';
import { CodexCreditOverageDialog } from '../providers/codex/CodexCreditOverageDialog';
import { CodexCreditOverageRow } from '../providers/codex/CodexCreditOverageRow';
import { useCodexCreditOverage } from '../providers/codex/useCodexCreditOverage';
import { CodexRoutingSyncNotice } from '../providers/codex/CodexRoutingSyncNotice';
import { useCodexRoutingSync } from '../providers/codex/useCodexRoutingSync';
import bodyStyles from './QuotaBody.module.scss';
import styles from './QuotaCard.module.scss';

/** Bind the quota-page styles to the shared rendering contract. */
const quotaClasses = bindQuotaClasses(bodyStyles, 'QuotaBody.module.scss');

export type QuotaCardProps = {
  entry: QuotaFileEntry;
  quota?: QuotaCardState;
  resolvedTheme: ResolvedTheme;
  canRefresh: boolean;
  resetting: boolean;
  /** Initial cascade delay; null disables entrance motion for later mounts. */
  entranceDelayMs?: number | null;
  /**
   * Compact layout only: true shows the glance card (name, plan, one line per limit),
   * false the full card. Undefined (other layouts) shows the full card with no toggle.
   */
  glance?: boolean;
  onToggleGlance?: () => void;
  /** Codex only: credentials in the panel sharing this account user's credit setting. */
  creditOverageSharedCount?: number;
  onRefresh: () => void;
  onRoutingRefresh?: () => void;
  onReset: () => void;
};

export function QuotaCard(props: QuotaCardProps) {
  const {
    entry,
    quota,
    resolvedTheme,
    canRefresh,
    resetting,
    entranceDelayMs,
    glance,
    onToggleGlance,
    creditOverageSharedCount = 1,
    onRefresh,
    onRoutingRefresh,
    onReset,
  } = props;
  const { t } = useTranslation();
  const adapter = QUOTA_ADAPTERS[entry.type];
  const file = entry.file;
  const retainedClaudeUsage =
    entry.type === 'claude' && hasClaudeUsageData(quota as ClaudeQuotaState | undefined);
  const displayName = maskEmailText(
    getQuotaDisplayName(file),
    typeof file.email === 'string' ? [file.email] : []
  );

  // Capture the entrance delay only at mount, without a render-time ref read.
  const [mountEntranceDelayMs] = useState<number | null>(entranceDelayMs ?? null);
  const entranceStyle =
    mountEntranceDelayMs === null
      ? undefined
      : ({ '--card-delay': `${mountEntranceDelayMs}ms` } as CSSProperties);

  const status = quota?.status ?? 'idle';
  const loading = status === 'loading';
  const claudeReset = useClaudeResetGrants(
    file,
    entry.type === 'claude' && status !== 'idle',
    !canRefresh || loading || resetting,
    quota,
    onRoutingRefresh ?? onRefresh
  );
  const providerType =
    entry.type === 'plugin'
      ? String(
          file.quotaProvider ?? file['quota_provider'] ?? file.provider ?? file.type ?? 'plugin'
        )
      : entry.type;
  const iconSrc = getAuthFileIcon(providerType, resolvedTheme);
  const typeLabel = getTypeLabel(t, providerType);
  // Claude banked resets join the plan chip row; their expiry list follows it. The count and
  // the routing-sync message stay visible while the quota read is loading or has failed.
  const showClaudeReset = entry.type === 'claude' && status !== 'idle';
  const claudeResetInBody = status === 'success' || retainedClaudeUsage;
  const claudePlanItems = showClaudeReset ? (
    <span className={quotaClasses.codexPlanItem}>
      <span className={quotaClasses.codexPlanLabel}>{t('claude_reset.remaining')}</span>
      <span className={quotaClasses.codexPlanValue}>{claudeReset.count ?? '--'}</span>
    </span>
  ) : undefined;
  const claudeResetMessage = claudeReset.message ? (
    <div
      role="status"
      className={
        claudeReset.message.endsWith('_synced')
          ? quotaClasses.quotaMessage
          : quotaClasses.codexResetCreditsError
      }
    >
      {t(`claude_reset.${claudeReset.message}`)}
    </div>
  ) : null;
  const claudeAfterPlan = showClaudeReset ? (
    <>
      <ClaudeResetGrantDetails grants={claudeReset.grants} classes={quotaClasses} />
      {claudeResetMessage}
    </>
  ) : undefined;
  const creditOverage = useCodexCreditOverage(
    file,
    entry.type === 'codex' ? (quota as CodexQuotaState | undefined) : undefined,
    !canRefresh || loading || resetting
  );
  // A confirmed retry re-reads the quota once; it never needs the wider routing refresh.
  const codexSync = useCodexRoutingSync(file, !canRefresh || loading || resetting, onRefresh);
  const cacheKey = getQuotaCacheKey(file);
  const updatedAt = useQuotaFreshnessStore((state) => state.updatedAt[cacheKey]);
  const refreshFailure = useQuotaFreshnessStore((state) => state.failures[cacheKey]);
  const accountNotes = useQuotaFreshnessStore(
    (state) => state.notes[normalizeAuthIndex(file['auth_index'] ?? file.authIndex) ?? '']
  );
  const retryAt = resolveQuotaRetryAt(accountNotes);
  const formatClock = (timestamp: number) => new Date(timestamp).toLocaleTimeString();
  // The data is shown with its age while the provider limits or fails; no error replaces it.
  const freshnessNote =
    status === 'success' && updatedAt !== undefined
      ? refreshFailure || retryAt !== null
        ? retryAt !== null
          ? t('quota_management.refresh_limited_retry', {
              time: formatClock(updatedAt),
              retry: formatClock(retryAt),
            })
          : t('quota_management.refresh_limited', { time: formatClock(updatedAt) })
        : t('quota_management.updated_at', { time: formatClock(updatedAt) })
      : null;
  const freshnessLimited = Boolean(refreshFailure) || retryAt !== null;
  const codexAfterPlan = creditOverage.visible ? (
    <CodexCreditOverageRow
      entry={creditOverage.entry}
      classes={quotaClasses}
      disabled={creditOverage.blocked}
      name={displayName}
      onManage={creditOverage.openDialog}
    />
  ) : undefined;
  const showReset =
    status === 'success' &&
    Boolean(adapter.resetQuota) &&
    quota !== undefined &&
    Boolean(adapter.canResetQuota?.(quota)) &&
    codexSync.canReset;

  return (
    <article
      className={`${styles.card} ${mountEntranceDelayMs === null ? '' : styles.cardEnter} ${
        glance ? styles.cardGlance : ''
      }`}
      style={entranceStyle}
      data-quota-glance={glance ? '' : undefined}
    >
      <header className={styles.head}>
        <span
          className={styles.iconWrap}
          title={typeLabel}
          style={
            isThemeSurfaceIconProvider(providerType)
              ? { background: getThemeSurfaceIconBackground(resolvedTheme) }
              : undefined
          }
        >
          <ProviderArtwork provider={providerType} src={iconSrc} className={styles.icon}>
            <span className={styles.iconFallback}>{typeLabel.slice(0, 1).toUpperCase()}</span>
          </ProviderArtwork>
        </span>
        <span className={styles.fileName} title={displayName}>
          {displayName}
        </span>
        {glance !== undefined && (
          <button
            type="button"
            className={styles.glanceToggle}
            onClick={onToggleGlance}
            aria-expanded={!glance}
            aria-label={`${t(glance ? 'card_layout.show_details' : 'card_layout.hide_details')}: ${displayName}`}
            title={t(glance ? 'card_layout.show_details' : 'card_layout.hide_details')}
          >
            <IconChevronDown size={14} />
          </button>
        )}
      </header>

      <div className={styles.body}>
        {showClaudeReset && !claudeResetInBody && (
          <>
            <div className={quotaClasses.codexPlan}>{claudePlanItems}</div>
            {claudeResetMessage}
          </>
        )}
        {status !== 'idle' && (
          <CodexRoutingSyncNotice
            state={codexSync.state}
            creditsStale={codexSync.creditsStale}
            name={file.name}
            className={quotaClasses.codexResetCreditsError}
          />
        )}
        {status === 'idle' ? (
          <button
            type="button"
            className={styles.idleBody}
            onClick={onRefresh}
            disabled={!canRefresh}
          >
            <IconRefreshCw size={15} aria-hidden="true" className={styles.idleGlyph} />
            <span className={styles.idleHint}>{t(`${adapter.i18nPrefix}.idle`)}</span>
          </button>
        ) : loading && !retainedClaudeUsage ? (
          <div className={styles.skeleton} aria-busy="true">
            <span className={styles.srOnly}>{t(`${adapter.i18nPrefix}.loading`)}</span>
            {[0, 1].map((row) => (
              <div key={row} className={styles.skeletonRow} aria-hidden="true">
                <span className={styles.skeletonLabel} />
                <span className={styles.skeletonTrack} />
              </div>
            ))}
          </div>
        ) : status === 'error' && quota ? (
          <div className={styles.errorStrip} role="alert">
            <QuotaErrorMessage quota={quota} i18nPrefix={adapter.i18nPrefix} />
          </div>
        ) : quota && !retainedClaudeUsage ? (
          <adapter.Body
            quota={quota}
            classes={quotaClasses}
            planItems={claudePlanItems}
            afterPlan={entry.type === 'codex' ? codexAfterPlan : claudeAfterPlan}
          />
        ) : !retainedClaudeUsage ? (
          <div className={styles.idleHint}>{t(`${adapter.i18nPrefix}.idle`)}</div>
        ) : null}
        {loading && retainedClaudeUsage && (
          <div role="status" aria-busy="true" className={quotaClasses.quotaMessage}>
            {t(`${adapter.i18nPrefix}.loading`)}
          </div>
        )}
        {retainedClaudeUsage && quota && (
          <adapter.Body
            quota={quota}
            classes={quotaClasses}
            planItems={claudePlanItems}
            afterPlan={claudeAfterPlan}
          />
        )}
      </div>

      {freshnessNote && (
        <p
          className={`${styles.freshness} ${freshnessLimited ? styles.freshnessLimited : ''}`}
          role="status"
        >
          {freshnessNote}
        </p>
      )}

      {status !== 'idle' && !glance && (
        <footer className={styles.actionRow}>
          {entry.type === 'claude' && (
            <>
              <button
                type="button"
                className={styles.actionPill}
                disabled={claudeReset.blocked}
                onClick={claudeReset.openDialog}
                aria-haspopup="dialog"
                title={t(`claude_reset.${claudeReset.buttonLabel}`)}
              >
                <IconRefreshCw
                  size={13}
                  className={claudeReset.busy ? styles.spinning : undefined}
                />
                {t(`claude_reset.${claudeReset.buttonLabel}`)}
              </button>
              <button
                type="button"
                className={styles.actionPill}
                disabled={claudeReset.syncBlocked}
                onClick={claudeReset.sync}
                title={t('claude_reset.sync_hint')}
              >
                <IconRefreshCw
                  size={13}
                  className={claudeReset.busy ? styles.spinning : undefined}
                />
                {t(`claude_reset.${claudeReset.syncLabel}`)}
              </button>
            </>
          )}
          {showReset && (
            <button
              type="button"
              className={styles.actionPill}
              onClick={onReset}
              disabled={!canRefresh || loading || resetting || codexSync.busy}
              title={t('codex_quota.reset_button')}
            >
              <IconRefreshCw size={13} className={resetting ? styles.spinning : undefined} />
              {t('codex_quota.reset_button')}
            </button>
          )}
          {codexSync.canRetry && (
            <button
              type="button"
              className={styles.actionPill}
              onClick={() => void codexSync.retry()}
              disabled={!canRefresh || loading || resetting || codexSync.busy}
              title={t('codex_quota.sync_hint')}
            >
              <IconRefreshCw size={13} className={codexSync.busy ? styles.spinning : undefined} />
              {t('codex_quota.sync_retry')}
            </button>
          )}
          <button
            type="button"
            className={styles.actionPill}
            onClick={onRefresh}
            disabled={isQuotaRefreshDisabled(
              canRefresh,
              loading,
              resetting || claudeReset.busy || codexSync.busy
            )}
            title={t('auth_files.quota_refresh_hint')}
          >
            <IconRefreshCw size={13} className={loading ? styles.spinning : undefined} />
            {t('auth_files.quota_refresh_single')}
          </button>
        </footer>
      )}
      {entry.type === 'claude' && (
        <ClaudeResetGrantDialog
          open={claudeReset.open}
          grants={claudeReset.grants}
          selected={claudeReset.selected}
          canRedeemGrant={claudeReset.canRedeemGrant}
          onSelect={claudeReset.selectGrant}
          busy={claudeReset.busy}
          loading={claudeReset.loading}
          pendingGrantId={claudeReset.pendingGrantId}
          message={claudeReset.message}
          name={displayName}
          onConfirm={() => void claudeReset.confirm()}
          onClose={claudeReset.closeDialog}
        />
      )}
      {creditOverage.context && (
        <CodexCreditOverageDialog
          open={creditOverage.open}
          context={creditOverage.context}
          entry={creditOverage.entry}
          operation={creditOverage.operation}
          writeDisabled={creditOverage.writeDisabled}
          contextCurrent={creditOverage.contextCurrent}
          sharedCredentialCount={creditOverageSharedCount}
          selection={creditOverage.selection}
          pendingTarget={creditOverage.pendingTarget}
          feedback={creditOverage.feedback}
          onSelect={creditOverage.selectValue}
          onSave={() => void creditOverage.save()}
          onClose={creditOverage.closeDialog}
        />
      )}
    </article>
  );
}
