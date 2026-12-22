import { useCallback, useEffect, useRef } from 'react';

/**
 * Whether the page or form that calls it is still on screen. A request can outlive it: its end must then not move the
 * author away (#574, #584) and a message says what happened instead.
 */
export function useIsOpen(): () => boolean {
  const openRef = useRef(true);
  useEffect(() => {
    // Set in the effect too: StrictMode runs effect, cleanup, effect.
    openRef.current = true;
    return () => {
      openRef.current = false;
    };
  }, []);
  return useCallback(() => openRef.current, []);
}
