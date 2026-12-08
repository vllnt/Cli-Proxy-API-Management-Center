import { useTranslation } from 'react-i18next';
import { CODEX_ROUTING_MESSAGE_KEY, type CodexRoutingSync } from './routingSync';

/** The unfinished part of a reset: the credit is spent, only the gateway sync is outstanding. */
export function CodexRoutingSyncNotice({
  state,
  name,
  className,
}: {
  state: CodexRoutingSync | undefined;
  name: string;
  className: string;
}) {
  const { t } = useTranslation();
  if (!state || state === 'synced') return null;
  return (
    <div role="status" className={className}>
      {t(CODEX_ROUTING_MESSAGE_KEY[state], { name })}
    </div>
  );
}
