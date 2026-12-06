import { describe, expect, test } from 'bun:test';
import type { Location } from 'react-router-dom';
import { followSamePageLocation } from '@/components/common/pageTransitionLocation';

const at = (pathname: string, search = '', hash = '', key = 'k'): Location => ({
  pathname,
  search,
  hash,
  state: null,
  key,
});

const layer = (status: string, location: Location) => ({ key: location.key, status, location });

describe('page transition follows same-page location changes', () => {
  test('a new query string on the same path reaches the displayed layer, keeping its identity', () => {
    const first = layer('current', at('/', '', '', 'first'));
    const next = at('/', '?range=30d&metric=cost', '', 'second');
    const [updated] = followSamePageLocation([first], next);
    expect(updated.location).toBe(next);
    expect(updated.key).toBe('first');
    expect(updated.status).toBe('current');
  });

  test('a changed hash follows too, and going back to an empty query follows as well', () => {
    const first = layer('current', at('/', '?range=30d', '', 'a'));
    expect(followSamePageLocation([first], at('/', '?range=30d', '#top', 'b'))[0].location.hash).toBe('#top');
    expect(followSamePageLocation([first], at('/', '', '', 'c'))[0].location.search).toBe('');
  });

  test('nothing changes when the query is the same, so no extra render happens', () => {
    const layers = [layer('current', at('/', '?range=30d', '', 'a'))];
    expect(followSamePageLocation(layers, at('/', '?range=30d', '', 'b'))).toBe(layers);
  });

  test('a different path is a page change for the transition, not for this helper', () => {
    const layers = [layer('current', at('/', '', '', 'a'))];
    expect(followSamePageLocation(layers, at('/logs', '?x=1', '', 'b'))).toBe(layers);
  });

  test('only the current layer is touched; stacked and exiting layers keep their location', () => {
    const stacked = layer('stacked', at('/', '', '', 's'));
    const exiting = layer('exiting', at('/quota', '', '', 'x'));
    const current = layer('current', at('/', '', '', 'c'));
    const next = at('/', '?metric=cost', '', 'n');
    const result = followSamePageLocation([stacked, exiting, current], next);
    expect(result[0]).toBe(stacked);
    expect(result[1]).toBe(exiting);
    expect(result[2].location).toBe(next);
  });

  test('no current layer: nothing to update', () => {
    const layers = [layer('exiting', at('/', '', '', 'a'))];
    expect(followSamePageLocation(layers, at('/', '?a=1', '', 'b'))).toBe(layers);
  });
});
