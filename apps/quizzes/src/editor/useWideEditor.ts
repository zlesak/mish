import { useSyncExternalStore } from 'react';

/** From here the list of areas and the scene stand side by side (Editor.module.css). */
const WIDE = '(width >= 64rem)';
const media = () => (typeof window.matchMedia === 'function' ? window.matchMedia(WIDE) : null);

/** Whether the editor is wide. The order of its two parts follows it, so Tab goes as they are seen. */
export function useWideEditor(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = media();
      query?.addEventListener('change', onChange);
      return () => query?.removeEventListener('change', onChange);
    },
    () => media()?.matches ?? false,
  );
}
