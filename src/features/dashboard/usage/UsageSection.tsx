import { useCallback, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApiKeyNamesStore, useAuthStore, useUsageStatsStore } from '@/stores';
import { downloadBlob } from '@/utils/download';
import { leaderboardToCsv, timeseriesToCsv } from './csv';
import {
  parseUsageFilters,
  usageRequestKey,
  writeUsageFilters,
  type UsageFilters,
} from './filters';
import { loadUsageThresholds, saveUsageThresholds, type UsageThresholds } from './flags';
import { useNearViewport, useNowUntil, useStableColorSlots } from './hooks';
import { UsageDashboardView, type UsageExportKind } from './components/UsageDashboardView';
import { useUsageStats } from './useUsageStats';
import styles from './UsageDashboard.module.scss';

/**
 * Per-key usage on the homepage. Nothing is requested until the section is near the screen,
 * and the filters live in the URL query so a view can be shared and back/forward works.
 */
export function UsageSection() {
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => parseUsageFilters(params), [params]);
  const sectionRef = useRef<HTMLElement>(null);
  const near = useNearViewport(sectionRef);
  const connected = useAuthStore((state) => state.connectionStatus === 'connected');
  const { refresh } = useUsageStats(filters, near && connected);

  const snapshot = useUsageStatsStore((state) => state.snapshot);
  const snapshotKey = useUsageStatsStore((state) => state.snapshotKey);
  const options = useUsageStatsStore((state) => state.options);
  const loading = useUsageStatsStore((state) => state.loading);
  const disabled = useUsageStatsStore((state) => state.disabled);
  const failure = useUsageStatsStore((state) => state.failure);
  const retryAt = useUsageStatsStore((state) => state.retryAt);
  const updatedAt = useUsageStatsStore((state) => state.updatedAt);
  const now = useNowUntil(retryAt);

  const [thresholds, setThresholds] = useState<UsageThresholds>(() => loadUsageThresholds());
  const colorSlots = useStableColorSlots(snapshot?.timeseries.series.map((series) => series.id) ?? []);

  const onFiltersChange = useCallback(
    (next: UsageFilters) => setParams(writeUsageFilters(params, next)),
    [params, setParams]
  );
  const onThresholdsChange = useCallback((next: UsageThresholds) => {
    setThresholds(next);
    saveUsageThresholds(next);
  }, []);

  const renameKey = useApiKeyNamesStore((state) => state.rename);
  // Show the new name at once: the gateway's answers may be cached for a few seconds.
  const onRenameKey = useCallback(
    async (id: string, name: string) => {
      const stored = await renameKey(id, name);
      useUsageStatsStore.getState().relabelKey(id, stored);
    },
    [renameKey]
  );

  const onExport = (kind: UsageExportKind) => {
    if (!snapshot) return;
    const csv =
      kind === 'leaderboard'
        ? leaderboardToCsv(snapshot.leaderboard, thresholds)
        : timeseriesToCsv(snapshot.timeseries);
    downloadBlob({
      filename: `usage-${kind}-${new Date().toISOString().slice(0, 10)}.csv`,
      blob: new Blob([csv], { type: 'text/csv;charset=utf-8' }),
    });
  };

  return (
    <section className={styles.section} ref={sectionRef} aria-labelledby="usage-title">
      <UsageDashboardView
        filters={filters}
        onFiltersChange={onFiltersChange}
        snapshot={snapshot}
        options={options}
        loading={loading}
        disabled={disabled}
        failure={failure}
        retryAt={retryAt}
        updatedAt={updatedAt}
        stale={snapshot !== null && snapshotKey !== usageRequestKey(filters)}
        now={now}
        thresholds={thresholds}
        onThresholdsChange={onThresholdsChange}
        colorSlots={colorSlots}
        onRenameKey={onRenameKey}
        onRefresh={refresh}
        onExport={onExport}
      />
    </section>
  );
}
