/**
 * Stacked time series math, kept free of React and the DOM so it can be tested directly.
 */

import { axisMax, niceCeil } from '../utils';

export const USAGE_COLOR_SLOTS = 8;
/** Series shown by name; the gateway folds the rest into `other`. One per color slot. */
export const USAGE_SERIES_TOP = USAGE_COLOR_SLOTS;

export interface StackInput {
  id: string;
  values: readonly number[];
}

export interface StackLayer {
  id: string;
  /** Per bucket: where this layer starts and ends on the value axis. */
  lower: number[];
  upper: number[];
}

export interface StackResult {
  layers: StackLayer[];
  /** Sum of all layers per bucket. */
  totals: number[];
  peak: number;
}

const clean = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * Stack series bottom to top in the given order, except that `other` always goes on top.
 * Negative and non-finite values count as 0; missing buckets count as 0.
 */
export const stackSeries = (series: readonly StackInput[], bucketCount: number): StackResult => {
  const ordered = [...series.filter((item) => item.id !== 'other'), ...series.filter((item) => item.id === 'other')];
  const running = new Array<number>(bucketCount).fill(0);
  const layers = ordered.map((item) => {
    const lower = [...running];
    for (let index = 0; index < bucketCount; index += 1) running[index] += clean(item.values[index]);
    return { id: item.id, lower, upper: [...running] };
  });
  return { layers, totals: running, peak: running.reduce((max, value) => Math.max(max, value), 0) };
};

export const AXIS_INTERVALS = 4;

/**
 * Top of the value axis, chosen so every grid line is a readable number: the step between
 * lines is rounded up to a nice number, then multiplied back. Counts (tokens, requests) use
 * whole-number steps; money may use fractions. Never 0.
 */
export const axisCeiling = (peak: number, wholeSteps: boolean, intervals = AXIS_INTERVALS): number => {
  if (wholeSteps) return axisMax(peak, intervals);
  return peak > 0 ? niceCeil(peak / intervals) * intervals : 1;
};

export const axisTicks = (ceiling: number, intervals = AXIS_INTERVALS): number[] =>
  Array.from({ length: intervals + 1 }, (_, index) => (ceiling * index) / intervals);

/**
 * Closed SVG path for one layer: along the upper edge, back along the lower edge.
 * `x` and `y` map a bucket index and a value to pixels.
 */
export const areaPath = (
  layer: Pick<StackLayer, 'lower' | 'upper'>,
  x: (index: number) => number,
  y: (value: number) => number
): string => {
  const count = layer.upper.length;
  if (count === 0) return '';
  const round = (value: number) => Math.round(value * 100) / 100;
  const top = layer.upper.map((value, index) => `${round(x(index))},${round(y(value))}`);
  const bottom = layer.lower
    .map((value, index) => `${round(x(index))},${round(y(value))}`)
    .reverse();
  return `M${top.join('L')}L${bottom.join('L')}Z`;
};

/** Index of the bucket nearest to a pixel position, clamped to the chart. */
export const nearestBucket = (
  pixel: number,
  left: number,
  width: number,
  bucketCount: number
): number => {
  if (bucketCount <= 1 || width <= 0) return 0;
  const ratio = (pixel - left) / width;
  return Math.min(bucketCount - 1, Math.max(0, Math.round(ratio * (bucketCount - 1))));
};

/**
 * Color slots follow the entity, not its rank: a series keeps its slot while it is shown, and
 * a newcomer takes the lowest free one, so a filter or a reordering never repaints survivors.
 * `other` has its own neutral color and takes no slot.
 */
export const assignColorSlots = (
  previous: Readonly<Record<string, number>>,
  ids: readonly string[],
  slotCount = USAGE_COLOR_SLOTS
): Record<string, number> => {
  const next: Record<string, number> = {};
  const used = new Set<number>();
  const named = ids.filter((id) => id !== 'other');
  for (const id of named) {
    const slot = previous[id];
    if (slot !== undefined && slot < slotCount && !used.has(slot)) {
      next[id] = slot;
      used.add(slot);
    }
  }
  for (const id of named) {
    if (next[id] !== undefined) continue;
    let slot = 0;
    while (used.has(slot) && slot < slotCount) slot += 1;
    // More series than slots would need a repeated color; the gateway caps series at the slot count.
    next[id] = slot % slotCount;
    used.add(slot);
  }
  return next;
};
