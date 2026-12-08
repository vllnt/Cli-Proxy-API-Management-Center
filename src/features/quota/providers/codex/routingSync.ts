/**
 * Gateway routing sync after a Codex reset. React-free.
 *
 * Redeeming a reset credit only changes the upstream account. The gateway keeps its own
 * local quota hold on the credential until it is asked to re-check routing, so each reset
 * is followed by a non-spending reconcile. Outcomes live in tab memory, keyed by file and
 * auth index, and are dropped when the connection changes. A failed or unfinished sync
 * never undoes the redemption, and retrying it never redeems again.
 */

import type { TFunction } from 'i18next';
import { apiClient } from '@/services/api/client';
import { reconcileQuota, type QuotaReconciliation } from '@/services/api/quotaReconcile';
import type { AuthFileItem } from '@/types';
import { normalizeAuthIndex } from '@/utils/authIndex';

/**
 * synced: the gateway hold is cleared, or there was none.
 * pending: upstream still reports no headroom.
 * persistence: routing was restored in memory but could not be saved.
 * failed: the reconcile request itself failed.
 */
export type CodexRoutingSync = 'synced' | 'pending' | 'persistence' | 'failed';

export const CODEX_ROUTING_MESSAGE_KEY = {
  pending: 'codex_quota.routing_pending',
  persistence: 'codex_quota.routing_persistence',
  failed: 'codex_quota.routing_failed',
} as const;

let revision = apiClient.getConnectionRevision();
let version = 0;
const states = new Map<string, CodexRoutingSync>();
const syncing = new Set<string>();
const listeners = new Set<() => void>();

const notify = () => {
  version += 1;
  listeners.forEach((listener) => listener());
};

const identify = (file: AuthFileItem) => {
  const authIndex = normalizeAuthIndex(file['auth_index'] ?? file.authIndex);
  return authIndex ? { authIndex, key: JSON.stringify([file.name, authIndex]) } : null;
};

/** Never carries state across connections, including an A -> B -> A switch. */
const currentRevision = () => {
  if (revision !== apiClient.getConnectionRevision()) {
    revision = apiClient.getConnectionRevision();
    states.clear();
    syncing.clear();
  }
  return revision;
};

const classify = (result: QuotaReconciliation): CodexRoutingSync => {
  if (result.persistence === 'failed') return 'persistence';
  return result.outcome === 'blocked' || result.remainingQuotaBlocks > 0 ? 'pending' : 'synced';
};

export function inspectCodexRouting(file: AuthFileItem): CodexRoutingSync | undefined {
  currentRevision();
  const id = identify(file);
  return id ? states.get(id.key) : undefined;
}

/** useSyncExternalStore contract: a stable snapshot that changes whenever a state is recorded. */
export const subscribeCodexRouting = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const getCodexRoutingVersion = () => version;

/**
 * Asks the gateway to re-check routing for this credential. Spends nothing, so it is safe to
 * repeat. A failed request is recorded as 'failed' rather than thrown; only a connection
 * change rejects, because the answer then belongs to a session that no longer exists.
 */
export async function syncCodexRouting(file: AuthFileItem): Promise<CodexRoutingSync | undefined> {
  const session = currentRevision();
  const id = identify(file);
  if (!id) return undefined;
  if (syncing.has(id.key)) return states.get(id.key);
  syncing.add(id.key);
  try {
    let next: CodexRoutingSync;
    try {
      next = classify(await reconcileQuota(id.authIndex));
    } catch {
      next = 'failed';
    }
    if (apiClient.getConnectionRevision() !== session) throw new Error('session');
    states.set(id.key, next);
    notify();
    return next;
  } finally {
    if (apiClient.getConnectionRevision() === session) syncing.delete(id.key);
  }
}

/** One notification for both a reset and a sync-only retry; `synced` picks the success text. */
export function codexRoutingNotice(
  state: CodexRoutingSync | undefined,
  name: string,
  t: TFunction,
  synced: 'codex_quota.reset_success' | 'codex_quota.sync_success'
): { message: string; type: 'success' | 'warning' } {
  return state && state !== 'synced'
    ? { message: t(CODEX_ROUTING_MESSAGE_KEY[state], { name }), type: 'warning' }
    : { message: t(synced, { name }), type: 'success' };
}
