// Whether the viewer inside an element shows no model because it did not load (@mish/3d-viewer `data-viewer-state`).
import { useCallback, useEffect, useRef, useState } from 'react';

/** `watch` is the ref of the element that holds the viewer; `onFail` runs while what points to the model still stands. */
export function useViewerFailed(onFail: () => void) {
  const [failed, setFailed] = useState(false);
  const onFailRef = useRef(onFail);
  useEffect(() => {
    onFailRef.current = onFail;
  });
  const watch = useCallback((element: Element | null) => {
    if (!element) return undefined;
    let last = false;
    const read = () => {
      const state = element.querySelector('[data-viewer-state]')?.getAttribute('data-viewer-state');
      // Only a model drawn takes it back: while "try again" loads, nothing has changed yet.
      const now = state === 'error' || state === 'cancelled' || (last && state !== 'idle');
      if (now === last) return;
      last = now;
      if (now) onFailRef.current();
      setFailed(now);
    };
    const observer = new MutationObserver(read);
    observer.observe(element, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-viewer-state'],
    });
    read();
    return () => observer.disconnect();
  }, []);
  return [failed, watch] as const;
}
