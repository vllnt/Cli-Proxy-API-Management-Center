import { describe, expect, test } from 'bun:test';
import {
  USAGE_COLOR_SLOTS,
  USAGE_SERIES_TOP,
  areaPath,
  assignColorSlots,
  axisCeiling,
  axisTicks,
  nearestBucket,
  stackSeries,
} from '@/features/dashboard/usage/stacking';

describe('stacked time series math', () => {
  test('layers stack bottom to top, and each layer starts where the previous ended', () => {
    const result = stackSeries(
      [
        { id: 'a', values: [1, 2, 3] },
        { id: 'b', values: [10, 0, 5] },
      ],
      3
    );
    expect(result.layers.map((layer) => layer.id)).toEqual(['a', 'b']);
    expect(result.layers[0].lower).toEqual([0, 0, 0]);
    expect(result.layers[0].upper).toEqual([1, 2, 3]);
    expect(result.layers[1].lower).toEqual([1, 2, 3]);
    expect(result.layers[1].upper).toEqual([11, 2, 8]);
    expect(result.totals).toEqual([11, 2, 8]);
    expect(result.peak).toBe(11);
  });

  test('the layers add up to the total in every bucket', () => {
    const result = stackSeries(
      [
        { id: 'a', values: [3, 1, 4, 1] },
        { id: 'b', values: [5, 9, 2, 6] },
        { id: 'c', values: [5, 3, 5, 8] },
      ],
      4
    );
    result.totals.forEach((total, index) => {
      const sum = result.layers.reduce((acc, layer) => acc + (layer.upper[index] - layer.lower[index]), 0);
      expect(sum).toBe(total);
    });
  });

  test('"other" always goes on top, wherever it arrives', () => {
    const result = stackSeries(
      [
        { id: 'other', values: [1, 1] },
        { id: 'a', values: [2, 2] },
        { id: 'b', values: [3, 3] },
      ],
      2
    );
    expect(result.layers.map((layer) => layer.id)).toEqual(['a', 'b', 'other']);
    expect(result.layers[2].lower).toEqual([5, 5]);
    expect(result.layers[2].upper).toEqual([6, 6]);
  });

  test('negative, missing and non-finite values count as zero', () => {
    const result = stackSeries(
      [
        { id: 'a', values: [-5, Number.NaN, 4] },
        { id: 'b', values: [1] },
      ],
      3
    );
    expect(result.layers[0].upper).toEqual([0, 0, 4]);
    expect(result.totals).toEqual([1, 0, 4]);
  });

  test('no series and no buckets are fine', () => {
    expect(stackSeries([], 3)).toEqual({ layers: [], totals: [0, 0, 0], peak: 0 });
    expect(stackSeries([{ id: 'a', values: [] }], 0).peak).toBe(0);
  });

  test('the axis top is above the peak and never zero', () => {
    expect(axisCeiling(0, false)).toBe(1);
    expect(axisCeiling(-4, false)).toBe(1);
    expect(axisCeiling(0, true)).toBe(4);
    for (const peak of [0.7, 3, 11, 480, 1234, 98_765, 2_600_000]) {
      for (const whole of [true, false]) {
        const ceiling = axisCeiling(peak, whole);
        expect(ceiling).toBeGreaterThanOrEqual(peak);
        expect(ceiling).toBeLessThan(peak * 2.5 + 4);
      }
    }
  });

  test('counts get whole-number grid lines; money may use fractions', () => {
    for (const peak of [1, 3, 5, 11, 130, 1234, 98_765]) {
      axisTicks(axisCeiling(peak, true)).forEach((tick) => expect(Number.isInteger(tick)).toBe(true));
    }
    expect(axisTicks(axisCeiling(11, true))).toEqual([0, 3, 6, 9, 12]);
    expect(axisTicks(axisCeiling(1234, true))).toEqual([0, 400, 800, 1200, 1600]);
    expect(axisTicks(axisCeiling(0.7, false)).map((tick) => Number(tick.toFixed(2)))).toEqual([0, 0.2, 0.4, 0.6, 0.8]);
  });

  test('ticks run from zero to the ceiling in equal steps', () => {
    expect(axisTicks(100)).toEqual([0, 25, 50, 75, 100]);
    expect(axisTicks(10, 2)).toEqual([0, 5, 10]);
  });

  test('an area path goes along the top edge and back along the bottom edge, and closes', () => {
    const path = areaPath({ lower: [0, 0, 0], upper: [10, 20, 10] }, (index) => index * 50, (value) => 100 - value);
    expect(path).toBe('M0,90L50,80L100,90L100,100L50,100L0,100Z');
    expect(areaPath({ lower: [], upper: [] }, () => 0, () => 0)).toBe('');
  });

  test('the nearest bucket is clamped to the chart', () => {
    expect(nearestBucket(100, 100, 400, 5)).toBe(0);
    expect(nearestBucket(300, 100, 400, 5)).toBe(2);
    expect(nearestBucket(500, 100, 400, 5)).toBe(4);
    expect(nearestBucket(-50, 100, 400, 5)).toBe(0);
    expect(nearestBucket(9999, 100, 400, 5)).toBe(4);
    expect(nearestBucket(300, 100, 400, 1)).toBe(0);
    expect(nearestBucket(300, 100, 0, 5)).toBe(0);
  });
});

describe('series colors', () => {
  test('there is one color slot per series the gateway names', () => {
    expect(USAGE_SERIES_TOP).toBe(USAGE_COLOR_SLOTS);
    expect(USAGE_COLOR_SLOTS).toBe(8);
  });

  test('a first view takes slots in order, and "other" takes none', () => {
    expect(assignColorSlots({}, ['a', 'b', 'other', 'c'])).toEqual({ a: 0, b: 1, c: 2 });
  });

  test('a series keeps its color when a filter removes others or reorders them', () => {
    const first = assignColorSlots({}, ['a', 'b', 'c']);
    const filtered = assignColorSlots(first, ['c', 'a']);
    expect(filtered).toEqual({ a: first.a, c: first.c });
    const reordered = assignColorSlots(first, ['c', 'b', 'a']);
    expect(reordered).toEqual(first);
  });

  test('a newcomer takes the lowest free slot instead of repainting the others', () => {
    const first = assignColorSlots({}, ['a', 'b', 'c']);
    const second = assignColorSlots(first, ['a', 'c', 'd']);
    expect(second).toEqual({ a: 0, c: 2, d: 1 });
  });

  test('slots stay unique while there are free ones', () => {
    const ids = Array.from({ length: 8 }, (_, index) => `s${index}`);
    const slots = assignColorSlots({}, ids);
    expect(new Set(Object.values(slots)).size).toBe(8);
  });
});
