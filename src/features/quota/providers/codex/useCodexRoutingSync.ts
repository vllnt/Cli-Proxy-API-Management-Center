import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useNotificationStore } from '@/stores';
import { apiClient } from '@/services/api/client';
import type { AuthFileItem } from '@/types';
import {
  codexRoutingNotice,
  getCodexRoutingVersion,
  inspectCodexRouting,
  isCodexCreditsStale,
  isCodexSyncing,
  subscribeCodexRouting,
  syncCodexRouting,
} from './routingSync';

/**
 * Card-owned view of what a reset left behind, plus a sync-only retry.
 * `retry` only asks the gateway to re-check routing; it never redeems a credit and sends no
 * other request. `onSynced` runs once, and only after the gateway confirmed the sync.
 * `canReset` is false while a spent credit has not been counted by a successful read, because
 * the credit count on screen is then out of date.
 */
export function useCodexRoutingSync(file: AuthFileItem, blocked: boolean, onSynced: () => void) {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  useSyncExternalStore(subscribeCodexRouting, getCodexRoutingVersion, getCodexRoutingVersion);
  const state = inspectCodexRouting(file);
  const busy = isCodexSyncing(file);
  const creditsStale = isCodexCreditsStale(file);

  const retry = async () => {
    if (busy || blocked || !state || state === 'synced') return;
    const session = apiClient.getConnectionRevision();
    let next;
    try {
      next = await syncCodexRouting(file);
    } catch {
      // The connection changed while waiting; the answer belongs to a session that is gone.
      return;
    }
    const notice = codexRoutingNotice(next, file.name, t, 'codex_quota.sync_success');
    showNotification(notice.message, notice.type);
    if (next === 'synced' && session === apiClient.getConnectionRevision()) onSynced();
  };

  return {
    state,
    busy,
    creditsStale,
    canReset: !creditsStale,
    canRetry: Boolean(state && state !== 'synced'),
    retry,
  };
}
