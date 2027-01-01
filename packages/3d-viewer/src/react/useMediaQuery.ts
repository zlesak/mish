import { useSyncExternalStore } from 'react';

/** The stylesheet's narrow layout: the panel, "Vzhled" and the camera panel lie below the model there. */
export const NARROW = '(width < 40rem)';

/** A phone or a tablet with nothing but its screen: no key shortcut is advised there (#999). */
export const NO_KEYBOARD = '(hover: none) and (pointer: coarse)';

/** Whether `query` matches; `fallback` where there is no `matchMedia` (tests without layout). */
export function useMediaQuery(query: string, fallback = false): boolean {
  const list = () => (typeof window.matchMedia === 'function' ? window.matchMedia(query) : null);
  return useSyncExternalStore(
    (onChange) => {
      const media = list();
      media?.addEventListener('change', onChange);
      return () => media?.removeEventListener('change', onChange);
    },
    () => list()?.matches ?? fallback,
    () => fallback,
  );
}
