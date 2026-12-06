import type { Location } from 'react-router-dom';

interface LocatedLayer {
  status: string;
  location: Location;
}

/**
 * A page that changes its own query string or hash (filters kept in the URL) stays on the same
 * path, so no transition runs and the displayed layer would keep the location it opened with.
 * This returns the layers with the current layer's location brought up to date. The layer keeps
 * its identity, so the page is not remounted. The same array comes back when nothing changed.
 */
export function followSamePageLocation<T extends LocatedLayer>(
  layers: T[],
  location: Location
): T[] {
  const current = layers.find((layer) => layer.status === 'current');
  if (!current) return layers;
  const shown = current.location;
  if (
    shown.pathname !== location.pathname ||
    (shown.search === location.search && shown.hash === location.hash)
  ) {
    return layers;
  }
  return layers.map((layer) => (layer === current ? { ...layer, location } : layer));
}
