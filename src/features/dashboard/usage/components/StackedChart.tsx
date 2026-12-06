import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { UsageTimeseries } from '@/services/api';
import { USAGE_METRICS, usageMetricChoiceOf, type UsageMetricChoice } from '../filters';
import { formatBucket, formatMetricValue } from '../format';
import { useElementWidth } from '../hooks';
import { keyDisplayName } from '../keyNames';
import {
  USAGE_COLOR_SLOTS,
  USAGE_SERIES_TOP,
  areaPath,
  axisCeiling,
  axisTicks,
  nearestBucket,
  stackSeries,
} from '../stacking';
import styles from '../UsageDashboard.module.scss';

interface StackedChartProps {
  data: UsageTimeseries;
  metric: UsageMetricChoice;
  onMetricChange: (metric: UsageMetricChoice) => void;
  colorSlots: Record<string, number>;
  onExport: () => void;
}

const MARGIN = { top: 10, right: 12, bottom: 26, left: 52 };
const FALLBACK_WIDTH = 720;
const SURFACE_GAP = 1.5;

const colorOf = (id: string, slots: Record<string, number>): string =>
  id === 'other' || slots[id] === undefined
    ? 'var(--usage-other)'
    : `var(--usage-s${(slots[id] % USAGE_COLOR_SLOTS) + 1})`;

/** A series repeated into a second point, so a lone bucket still draws as a band. */
const widen = <T,>(values: T[]): T[] => (values.length === 1 ? [values[0], values[0]] : values);

export function StackedChart({ data, metric, onMetricChange, colorSlots, onExport }: StackedChartProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const frameRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(frameRef, FALLBACK_WIDTH);
  const [active, setActive] = useState<number | null>(null);

  const height = width < 520 ? 220 : 280;
  const plotWidth = Math.max(40, width - MARGIN.left - MARGIN.right);
  const plotHeight = height - MARGIN.top - MARGIN.bottom;
  const count = data.buckets.length;

  const stack = useMemo(
    () => stackSeries(data.series.map((s) => ({ id: s.id, values: widen(s.values) })), widen(data.buckets).length),
    [data]
  );
  // Data kept on screen while a new metric loads is still in its own units.
  const shownMetric = usageMetricChoiceOf(data.metric);
  const ceiling = axisCeiling(stack.peak, shownMetric !== 'cost');
  const slots = widen(data.buckets).length;
  const x = (index: number) => MARGIN.left + (slots <= 1 ? 0 : (index / (slots - 1)) * plotWidth);
  const y = (value: number) => MARGIN.top + plotHeight - (Math.min(value, ceiling) / ceiling) * plotHeight;

  const nameOf = (id: string, label: string) =>
    id === 'other' ? t('usage_stats.series_other') : keyDisplayName(id, label);
  const byId = new Map(data.series.map((series) => [series.id, series]));
  const metricName = t(`usage_stats.metric_${shownMetric}`);
  const format = (value: number) => formatMetricValue(shownMetric, value, locale);

  const labelIndexes = Array.from(
    new Set(plotWidth < 360 ? [0, count - 1] : [0, Math.floor((count - 1) / 2), count - 1])
  ).filter((index) => index >= 0);

  const moveTo = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setActive(nearestBucket(event.clientX - rect.left, MARGIN.left, plotWidth, count));
  };
  // A refresh can bring fewer buckets than the one being hovered.
  const current = active !== null && active < count ? active : null;
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const last = count - 1;
    const go = (index: number) => setActive(Math.min(last, Math.max(0, index)));
    if (event.key === 'ArrowRight') go((current ?? -1) + 1);
    else if (event.key === 'ArrowLeft') go((current ?? count) - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(last);
    else if (event.key === 'Escape') setActive(null);
    else return;
    event.preventDefault();
  };

  const activeRows =
    current === null
      ? []
      : data.series
          .map((series) => ({ series, value: series.values[current] ?? 0 }))
          .filter((row) => row.value > 0)
          .sort((a, b) => b.value - a.value);
  const activeTime = current === null ? '' : formatBucket(data.buckets[current], data.granularity, locale);
  const activeTotal = current === null ? 0 : (stack.totals[current] ?? 0);
  const tooltipLeft = current === null ? 0 : x(current);
  const flip = tooltipLeft > width * 0.6;

  if (count === 0) return null;

  return (
    <section className={styles.panel} aria-labelledby="usage-chart-title">
      <header className={styles.panelHeader}>
        <div>
          <h3 className={styles.panelTitle} id="usage-chart-title">
            {t('usage_stats.chart_title')}
          </h3>
          <p className={styles.panelDescription}>
            {t('usage_stats.chart_description', { count: USAGE_SERIES_TOP })}
          </p>
        </div>
        <div className={styles.panelActions}>
          <div className={styles.segmented} role="group" aria-label={t('usage_stats.metric_label')}>
            {USAGE_METRICS.map((choice) => (
              <button
                key={choice}
                type="button"
                className={`${styles.segment} ${metric === choice ? styles.segmentActive : ''}`}
                aria-pressed={metric === choice}
                onClick={() => onMetricChange(choice)}
              >
                {t(`usage_stats.metric_${choice}`)}
              </button>
            ))}
          </div>
          <button type="button" className={styles.ghostButton} onClick={onExport}>
            {t('usage_stats.export_timeseries')}
          </button>
        </div>
      </header>

      <div className={styles.chartFrame} ref={frameRef}>
        <svg
          className={styles.chartSvg}
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          tabIndex={0}
          aria-label={t('usage_stats.chart_aria', { metric: metricName, count: data.series.length, buckets: count })}
          onPointerMove={moveTo}
          onPointerDown={moveTo}
          onPointerLeave={() => setActive(null)}
          onKeyDown={onKeyDown}
          onBlur={() => setActive(null)}
        >
          {axisTicks(ceiling).map((tick) => (
            <g key={tick}>
              <line className={styles.gridLine} x1={MARGIN.left} x2={width - MARGIN.right} y1={y(tick)} y2={y(tick)} />
              <text className={styles.axisText} x={MARGIN.left - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">
                {format(tick)}
              </text>
            </g>
          ))}
          {stack.layers.map((layer) => (
            <path
              key={layer.id}
              className={styles.layer}
              d={areaPath(layer, x, y)}
              style={{ fill: colorOf(layer.id, colorSlots), strokeWidth: SURFACE_GAP }}
            />
          ))}
          {labelIndexes.map((index, position) => (
            <text
              key={index}
              className={styles.axisText}
              x={x(index)}
              y={height - 6}
              textAnchor={position === 0 ? 'start' : position === labelIndexes.length - 1 ? 'end' : 'middle'}
            >
              {formatBucket(data.buckets[index], data.granularity, locale)}
            </text>
          ))}
          {current !== null && (
            <line className={styles.crosshair} x1={x(current)} x2={x(current)} y1={MARGIN.top} y2={MARGIN.top + plotHeight} />
          )}
        </svg>

        {current !== null && (
          <div
            className={styles.tooltip}
            style={{ left: tooltipLeft, transform: flip ? 'translateX(calc(-100% - 12px))' : 'translateX(12px)' }}
            aria-hidden="true"
          >
            <div className={styles.tooltipTime}>{activeTime} UTC</div>
            <ul className={styles.tooltipList}>
              {activeRows.map(({ series, value }) => (
                <li key={series.id}>
                  <i className={styles.tooltipKey} style={{ background: colorOf(series.id, colorSlots) }} />
                  <strong>{format(value)}</strong>
                  <span>{nameOf(series.id, series.label)}</span>
                </li>
              ))}
            </ul>
            <div className={styles.tooltipTotal}>
              <span>{t('usage_stats.tooltip_total')}</span>
              <strong>{format(activeTotal)}</strong>
            </div>
          </div>
        )}
        <div className={styles.srOnly} aria-live="polite">
          {current === null
            ? ''
            : `${activeTime} UTC: ${activeRows
                .map(({ series, value }) => `${nameOf(series.id, series.label)} ${format(value)}`)
                .join(', ')}`}
        </div>
      </div>

      <ul className={styles.legend} aria-label={t('usage_stats.legend_aria')}>
        {data.series.map((series) => (
          <li key={series.id} className={styles.legendItem}>
            <i className={styles.legendSwatch} style={{ background: colorOf(series.id, colorSlots) }} aria-hidden="true" />
            <span className={styles.legendName}>{nameOf(series.id, byId.get(series.id)?.label ?? '')}</span>
            <span className={styles.legendValue}>{format(series.total)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
