import { useEffect, useLayoutEffect, useRef, type FocusEvent, type RefObject } from 'react';

/** After Cancel the button that was pressed is gone: focus its successor, "Načíst znovu" (#39). */
export function useCancelledFocus(statusCancelled: boolean, noticesRef: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    if (statusCancelled) noticesRef.current?.querySelector('button')?.focus();
  }, [statusCancelled, noticesRef]);
}

/** The focus is not dropped to <body> when what held it goes away or is shut off (#614). */
export function useFocusKeeping(
  { cancelled, toolsOff, failed }: { cancelled: boolean; toolsOff: boolean; failed: boolean },
  noticesRef: RefObject<HTMLDivElement | null>,
  canvasRef: RefObject<HTMLCanvasElement | null>,
) {
  /** The element of the viewer that has the focus. */
  const focusedRef = useRef<Element | null>(null);

  // What goes while it has the focus (a tool, a notice) passes it to "Zkusit znovu", or to the scene without a retry.
  useLayoutEffect(() => {
    const focused = focusedRef.current;
    if (!focused) return;
    // Gone with the focus on it (not left for somewhere else before), or shut off.
    const lost = focused.isConnected
      ? toolsOff && focused.closest('[inert],[hidden],:disabled')
      : document.activeElement === document.body;
    if (lost) (noticesRef.current?.querySelector('button') ?? canvasRef.current)?.focus();
  }, [toolsOff, failed, cancelled, noticesRef, canvasRef]);

  const onFocus = (event: FocusEvent) => {
    focusedRef.current = event.target;
  };
  // A switch of the tab or the window blurs too, and the element stays the focused one.
  const onBlur = (event: FocusEvent) => {
    if (document.activeElement !== event.target) focusedRef.current = null;
  };

  return { onFocus, onBlur };
}
