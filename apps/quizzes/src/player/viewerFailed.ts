// Whether the viewer inside an element shows no model because it did not load: its own state (@mish/3d-viewer
// `data-viewer-state`), or its code did not arrive (./sceneCode.ts) and a message with a retry stands there.
import { useCallback, useEffect, useRef, useState } from 'react';
import { textureSceneCode } from './sceneCode';

/** `watch` is the ref of the element that holds the viewer; `onFail` runs while what points to the model still stands. */
export function useViewerFailed(onFail: () => void) {
  const [failed, setFailed] = useState(false);
  const onFailRef = useRef(onFail);
  useEffect(() => {
    onFailRef.current = onFail;
  });
  // What was last said, across every time the ref is attached: a viewer made again while it loads is still no model.
  const lastRef = useRef(false);
  const watch = useCallback((element: Element | null) => {
    if (!element) return undefined;
    const read = () => {
      const state = element.querySelector('[data-viewer-state]')?.getAttribute('data-viewer-state');
      // Only a model drawn takes it back: while "try again" loads, nothing has changed yet.
      const gone = textureSceneCode.missing || state === 'error' || state === 'cancelled' || state === 'lost';
      const now = gone || (lastRef.current && state !== 'idle');
      if (now === lastRef.current) return;
      lastRef.current = now;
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
