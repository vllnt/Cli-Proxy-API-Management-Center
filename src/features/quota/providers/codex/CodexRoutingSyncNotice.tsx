import { useTranslation } from 'react-i18next';
import { CODEX_ROUTING_MESSAGE_KEY, type CodexRoutingSync } from './routingSync';

/**
 * The unfinished part of a reset: the credit is spent, and either the gateway sync or reading
 * the new credit count back is still outstanding.
 */
export function CodexRoutingSyncNotice({
  state,
  creditsStale = false,
  name,
  className,
}: {
  state: CodexRoutingSync | undefined;
  creditsStale?: boolean;
  name: string;
  className: string;
}) {
  const { t } = useTranslation();
  const routing = state && state !== 'synced' ? state : null;
  if (!routing && !creditsStale) return null;
  return (
    <>
      {routing && (
        <div role="status" className={className}>
          {t(CODEX_ROUTING_MESSAGE_KEY[routing], { name })}
        </div>
      )}
      {creditsStale && (
        <div role="status" className={className}>
          {t('codex_quota.credits_stale', { name })}
        </div>
      )}
    </>
  );
}
