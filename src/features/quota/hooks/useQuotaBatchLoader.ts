/**
 * 混合提供商批量额度加载（原 useQuotaLoader 的跨分区泛化）。
 *
 * 保留的三道守卫与旧实现逐一对应：
 * - loadingRef：并发批量加载去重；
 * - requestIdRef：被超越的响应直接丢弃；
 * - cacheGeneration：断线重连后过期请求不得写入新会话缓存。
 * 提交按 provider 分组进行 —— 快的提供商先落地，不等慢的。
 */

import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { captureQuotaCacheGeneration, commitIfQuotaCacheCurrent } from '@/stores';
import {
  shouldKeepQuotaAfterFailure,
  useQuotaFreshnessStore,
} from '@/stores/useQuotaFreshnessStore';
import { runWithFreshQuotaReads } from '@/services/api';
import { normalizeAuthIndex } from '@/utils/authIndex';
import { getStatusFromError } from '@/utils/quota';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { shouldKeepQuotaContentDuringRefresh, type QuotaFileEntry } from '../logic';
import type { LoadQuotaOptions } from './useQuotaAutoRefresh';
import { QUOTA_ADAPTERS, getQuotaSetter, type QuotaCardState } from '../providers';
import { enrichQuotaInBackground } from '../quotaEnrichment';
import type { QuotaProviderType } from '../providers/types';

interface BatchFetchResult {
  name: string;
  cacheKey: string;
  status: 'success' | 'error';
  data?: unknown;
  error?: string;
  errorStatus?: number;
}

export function useQuotaBatchLoader() {
  const { t } = useTranslation();
  const [batchLoading, setBatchLoading] = useState(false);
  const loadingRef = useRef(false);
  const requestIdRef = useRef(0);

  const loadQuota = useCallback(
    async (targets: QuotaFileEntry[], options: LoadQuotaOptions = {}) => {
      if (loadingRef.current) return;
      if (targets.length === 0) return;
      loadingRef.current = true;
      const requestId = ++requestIdRef.current;
      const { preserveExisting = false, forceFresh = false } = options;
      const cacheGeneration = captureQuotaCacheGeneration();
      setBatchLoading(true);

      try {
        const groups = new Map<QuotaProviderType, QuotaFileEntry[]>();
        targets.forEach((entry) => {
          const group = groups.get(entry.type) ?? [];
          group.push(entry);
          groups.set(entry.type, group);
        });

        await Promise.all(
          Array.from(groups.entries()).map(async ([type, entries]) => {
            const adapter = QUOTA_ADAPTERS[type];
            const setQuota = getQuotaSetter(adapter);

            commitIfQuotaCacheCurrent(cacheGeneration, () => {
              setQuota((prev) => {
                const nextState = { ...prev };
                entries.forEach(({ file }) => {
                  const cacheKey = getQuotaCacheKey(file);
                  const current = prev[cacheKey];
                  const keepVisible = shouldKeepQuotaContentDuringRefresh(
                    current?.status,
                    preserveExisting
                  );
                  if (!keepVisible) nextState[cacheKey] = adapter.buildLoadingState();
                });
                return nextState;
              });
            });

            const fetchOne = (file: QuotaFileEntry['file']) =>
              forceFresh
                ? runWithFreshQuotaReads(() => adapter.fetchQuota(file, t))
                : adapter.fetchQuota(file, t);
            const results = await Promise.all(
              entries.map(async ({ file }): Promise<BatchFetchResult> => {
                const cacheKey = getQuotaCacheKey(file);
                try {
                  const data = await fetchOne(file);
                  return { name: file.name, cacheKey, status: 'success', data };
                } catch (err: unknown) {
                  const message = err instanceof Error ? err.message : t('common.unknown_error');
                  return {
                    name: file.name,
                    cacheKey,
                    status: 'error',
                    error: message,
                    errorStatus: getStatusFromError(err),
                  };
                }
              })
            );

            if (requestId !== requestIdRef.current) return;

            const committedStates = new Map<string, QuotaCardState>();
            setQuota((prev) => {
              const nextState = { ...prev };
              const freshness = useQuotaFreshnessStore.getState();
              results.forEach((result, index) => {
                commitIfQuotaCacheCurrent(
                  cacheGeneration,
                  () => {
                    if (result.status === 'success') {
                      nextState[result.cacheKey] = adapter.buildSuccessState(result.data);
                      committedStates.set(result.cacheKey, nextState[result.cacheKey]);
                      freshness.markUpdated(
                        result.cacheKey,
                        normalizeAuthIndex(
                          entries[index].file['auth_index'] ?? entries[index].file.authIndex
                        )
                      );
                      return;
                    }
                    // A provider that is limiting or unreachable must not wipe good data:
                    // keep it, with its age, and let the card say the refresh is pending.
                    if (
                      preserveExisting &&
                      prev[result.cacheKey]?.status === 'success' &&
                      shouldKeepQuotaAfterFailure(
                        result.errorStatus,
                        freshness.updatedAt[result.cacheKey],
                        Date.now()
                      )
                    ) {
                      freshness.markFailure(result.cacheKey, {
                        status: result.errorStatus,
                        at: Date.now(),
                      });
                      return;
                    }
                    nextState[result.cacheKey] = adapter.buildErrorState(
                      result.error || t('common.unknown_error'),
                      result.errorStatus
                    );
                    committedStates.set(result.cacheKey, nextState[result.cacheKey]);
                  },
                  result.name
                );
              });
              return nextState;
            });
            results.forEach((result, index) => {
              const state = committedStates.get(result.cacheKey);
              if (result.status === 'success' && state) {
                void enrichQuotaInBackground(adapter, entries[index].file, result.data, state, t);
              }
            });
          })
        );
      } finally {
        if (requestId === requestIdRef.current) {
          setBatchLoading(false);
          loadingRef.current = false;
        }
      }
    },
    [t]
  );

  return { batchLoading, loadQuota };
}
