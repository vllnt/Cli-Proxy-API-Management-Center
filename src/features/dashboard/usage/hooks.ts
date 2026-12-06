import { useEffect, useRef, useState, type RefObject } from 'react';
import { useNow } from '@/hooks/useNow';
import { assignColorSlots } from './stacking';

/** True once the element has come within `margin` of the viewport; stays true afterwards. */
export function useNearViewport(ref: RefObject<Element | null>, margin = '240px'): boolean {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const element = ref.current;
    if (near || !element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: margin }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, near, margin]);
  return near;
}

/** Width of an element in pixels, kept current with a ResizeObserver. */
export function useElementWidth(ref: RefObject<Element | null>, fallback: number): number {
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => {
      const next = Math.round(element.getBoundingClientRect().width);
      if (next > 0) setWidth(next);
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** Closes a popover on an outside pointer press or Escape, and gives focus back to its button. */
export function usePopoverDismiss(
  open: boolean,
  onClose: () => void,
  rootRef: RefObject<HTMLElement | null>,
  buttonRef: RefObject<HTMLElement | null>
) {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        closeRef.current();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      closeRef.current();
      buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, rootRef, buttonRef]);
}

const sameSlots = (a: Record<string, number>, b: Record<string, number>): boolean => {
  const aKeys = Object.keys(a);
  return aKeys.length === Object.keys(b).length && aKeys.every((key) => a[key] === b[key]);
};

/** Chart colors that stay with a series while it is shown (see `assignColorSlots`). */
export function useStableColorSlots(ids: readonly string[]): Record<string, number> {
  const [slots, setSlots] = useState<Record<string, number>>({});
  const next = assignColorSlots(slots, ids);
  // Adjusting state while rendering is the supported way to derive it from props.
  if (!sameSlots(slots, next)) setSlots(next);
  return sameSlots(slots, next) ? slots : next;
}

/**
 * The shared clock only moves once a minute, which is too coarse for a "retry in" countdown.
 * While `deadline` (ms) is ahead, this follows the real time every second until it passes.
 */
export function useNowUntil(deadline: number | null): number {
  const minute = useNow();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (deadline === null) return;
    const timer = window.setInterval(() => {
      const at = Date.now();
      setTick(at);
      if (at >= deadline) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);
  return deadline !== null && tick > minute ? tick : minute;
}
