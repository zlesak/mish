import { useLayoutEffect, useState, useSyncExternalStore } from 'react';

/** From here the list of areas and the scene stand side by side (Editor.module.css). */
const WIDE = '(width >= 64rem)';
const media = () => (typeof window.matchMedia === 'function' ? window.matchMedia(WIDE) : null);

/**
 * Whether the editor is wide. The order of its two parts follows it, so Tab goes as they are seen; a focus inside the
 * part that moves stays where it was.
 */
export function useWideEditor(): boolean {
  const wide = useSyncExternalStore(
    (onChange) => {
      const query = media();
      query?.addEventListener('change', onChange);
      return () => query?.removeEventListener('change', onChange);
    },
    () => media()?.matches ?? false,
  );
  // Read while rendering: after the commit the moved element has lost the focus already.
  const [laidOut, setLaidOut] = useState<{ wide: boolean; focus: Element | null }>({ wide, focus: null });
  if (laidOut.wide !== wide) setLaidOut({ wide, focus: document.activeElement });
  useLayoutEffect(() => {
    const focus = laidOut.focus as HTMLElement | null;
    if (focus?.isConnected && document.activeElement !== focus) focus.focus({ preventScroll: true });
  }, [laidOut]);
  return wide;
}
