/**
 * What a Codex reset leaves behind on the gateway side. React-free.
 *
 * Redeeming a reset credit only changes the upstream account. The gateway keeps its own
 * local quota hold on the credential until it is asked to re-check routing, so each reset
 * is followed by a non-spending reconcile. Two facts are tracked per credential, in tab
 * memory keyed by file and auth index, and dropped when the connection changes:
 *
 * - the routing sync outcome (a failed or unfinished sync never undoes the redemption, and
 *   retrying it never redeems again);
 * - whether a credit was spent that no successful read has counted yet. Until one has, the
 *   credit count on screen is out of date and offering Reset again could spend a second credit.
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
 * pending_persistence: the hold is still active and the change could not be saved either.
 * failed: the reconcile request itself failed.
 */
export type CodexRoutingSync =
  'synced' | 'pending' | 'persistence' | 'pending_persistence' | 'failed';

export const CODEX_ROUTING_MESSAGE_KEY = {
  pending: 'codex_quota.routing_pending',
  persistence: 'codex_quota.routing_persistence',
  pending_persistence: 'codex_quota.routing_pending_persistence',
  failed: 'codex_quota.routing_failed',
} as const;

/** The credit was spent, but the quota read that should follow it did not complete. */
export class CodexResetRefreshError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodexResetRefreshError';
  }
}

let revision = apiClient.getConnectionRevision();
let version = 0;
const states = new Map<string, CodexRoutingSync>();
const inflight = new Map<string, Promise<CodexRoutingSync>>();
/** Redemptions seen, and how many of them a successful credit read has counted. */
const redeemed = new Map<string, number>();
const counted = new Map<string, number>();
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
    inflight.clear();
    redeemed.clear();
    counted.clear();
  }
  return revision;
};

const classify = (result: QuotaReconciliation): CodexRoutingSync => {
  const held = result.outcome === 'blocked' || result.remainingQuotaBlocks > 0;
  if (result.persistence === 'failed') return held ? 'pending_persistence' : 'persistence';
  return held ? 'pending' : 'synced';
};

export function inspectCodexRouting(file: AuthFileItem): CodexRoutingSync | undefined {
  currentRevision();
  const id = identify(file);
  return id ? states.get(id.key) : undefined;
}

export function isCodexSyncing(file: AuthFileItem): boolean {
  currentRevision();
  const id = identify(file);
  return id ? inflight.has(id.key) : false;
}

/** useSyncExternalStore contract: a stable snapshot that changes whenever this state does. */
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
 *
 * A retry that finds a sync in flight joins it. A sync that follows a redemption never does:
 * a request sent before the credit was spent cannot vouch for it, so it waits and asks again.
 */
export function syncCodexRouting(
  file: AuthFileItem,
  options: { afterRedemption?: boolean } = {}
): Promise<CodexRoutingSync | undefined> {
  const session = currentRevision();
  const id = identify(file);
  if (!id) return Promise.resolve(undefined);
  const running = inflight.get(id.key);
  if (running && !options.afterRedemption) return running;

  const run = (async () => {
    if (running) await running.then(undefined, () => undefined);
    // The connection may have changed while waiting; never send this to its replacement.
    if (apiClient.getConnectionRevision() !== session) throw new Error('session');
    let next: CodexRoutingSync;
    try {
      next = classify(await reconcileQuota(id.authIndex));
    } catch {
      next = 'failed';
    }
    if (apiClient.getConnectionRevision() !== session) throw new Error('session');
    states.set(id.key, next);
    return next;
  })();
  inflight.set(id.key, run);
  const settle = () => {
    if (inflight.get(id.key) === run) inflight.delete(id.key);
    notify();
  };
  run.then(settle, settle);
  notify();
  return run;
}

/** Records that a credit was spent. Called the moment the upstream accepts the redemption. */
export function noteCodexRedeemed(file: AuthFileItem): void {
  currentRevision();
  const id = identify(file);
  if (!id) return;
  redeemed.set(id.key, (redeemed.get(id.key) ?? 0) + 1);
  notify();
}

/**
 * Call before reading the credit count; call the returned function once the read succeeded.
 * It counts only the redemptions that happened before the read began, so a read that was
 * already in flight when a credit was spent cannot clear the flag for the new spend.
 */
export function beginCodexCreditsRead(file: AuthFileItem): () => void {
  currentRevision();
  const id = identify(file);
  if (!id) return () => undefined;
  const seen = redeemed.get(id.key) ?? 0;
  const session = revision;
  return () => {
    if (session !== apiClient.getConnectionRevision()) return;
    if ((counted.get(id.key) ?? 0) >= seen) return;
    counted.set(id.key, seen);
    notify();
  };
}

/** True while a spent credit has not yet been counted by a successful read. */
export function isCodexCreditsStale(file: AuthFileItem): boolean {
  currentRevision();
  const id = identify(file);
  return id ? (redeemed.get(id.key) ?? 0) > (counted.get(id.key) ?? 0) : false;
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

/** A reset that failed before spending anything is an error; one that spent a credit is not. */
export function codexResetFailureNotice(
  error: unknown,
  name: string,
  t: TFunction
): { message: string; type: 'error' | 'warning' } {
  const message = error instanceof Error ? error.message : t('common.unknown_error');
  return error instanceof CodexResetRefreshError
    ? { message: t('codex_quota.reset_refresh_failed', { name, message }), type: 'warning' }
    : { message: t('codex_quota.reset_failed', { name, message }), type: 'error' };
}
