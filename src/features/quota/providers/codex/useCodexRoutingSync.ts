import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useNotificationStore } from '@/stores';
import { apiClient } from '@/services/api/client';
import type { AuthFileItem } from '@/types';
import {
  codexRoutingNotice,
  getCodexRoutingVersion,
  inspectCodexRouting,
  subscribeCodexRouting,
  syncCodexRouting,
} from './routingSync';

/**
 * Card-owned view of the sync outcome plus a sync-only retry.
 * `retry` only asks the gateway to re-check routing; it never redeems a credit.
 */
export function useCodexRoutingSync(file: AuthFileItem, blocked: boolean, onSynced: () => void) {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const [busy, setBusy] = useState(false);
  useSyncExternalStore(subscribeCodexRouting, getCodexRoutingVersion, getCodexRoutingVersion);
  const state = inspectCodexRouting(file);

  const retry = async () => {
    if (busy || blocked || !state || state === 'synced') return;
    const session = apiClient.getConnectionRevision();
    setBusy(true);
    try {
      const next = await syncCodexRouting(file);
      const notice = codexRoutingNotice(next, file.name, t, 'codex_quota.sync_success');
      showNotification(notice.message, notice.type);
    } catch {
      // The connection changed while waiting; the answer belongs to a session that is gone.
      return;
    } finally {
      setBusy(false);
    }
    if (session === apiClient.getConnectionRevision()) onSynced();
  };

  return { state, busy, canRetry: Boolean(state && state !== 'synced'), retry };
}
