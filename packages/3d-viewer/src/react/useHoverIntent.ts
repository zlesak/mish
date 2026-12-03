import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

/** How long the mouse has to rest on a control before its tooltip shows (the tooltip must not get in the way of aiming). */
export const TIP_DELAY_MS = 600;

/**
 * Tooltip on a resting mouse, not on a passing one: the pointer has to stay on the control for {@link TIP_DELAY_MS}.
 * It never shows for touch and pen (they have no hover), nor when a button is already down on entering (a drag over the
 * scene), and it goes at once on a press, on leaving, and – because a leave is not always reported (the control is
 * hidden, disabled or replaced under a still pointer) – as soon as the pointer is seen anywhere but over the control.
 */
export function useHoverIntent() {
  const [hovered, setHoveredState] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const elementRef = useRef<Element | null>(null);

  const set = setHoveredState;

  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    set(false);
  }, [set]);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (!hovered) return undefined;
    const onMove = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || !elementRef.current?.contains(target)) cancel();
    };
    document.addEventListener('pointermove', onMove);
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('pointermove', onMove);
      window.removeEventListener('blur', cancel);
    };
  }, [hovered, cancel]);

  return {
    hovered,
    cancel,
    handlers: {
      onPointerEnter(event: ReactPointerEvent<Element>) {
        elementRef.current = event.currentTarget;
        clearTimeout(timer.current);
        if (event.pointerType !== 'mouse' || event.buttons > 0) return;
        timer.current = setTimeout(() => set(true), TIP_DELAY_MS);
      },
      onPointerLeave: cancel,
      onPointerDown: cancel,
      onPointerCancel: cancel,
    },
  };
}
