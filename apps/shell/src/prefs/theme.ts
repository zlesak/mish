import { useSyncExternalStore } from 'react';
import { createStore, readPref, THEME_KEY, writePref } from './storage';

/**
 * Colour mode (design system: light is the default, dark is equal). `system` follows prefers-color-scheme; `light`
 * and `dark` set `data-theme` on <html>, which @mish/tokens reads. public/page-init.js applies the remembered mode
 * before the first paint, so a dark page never flashes light.
 */
export type ThemeMode = 'light' | 'dark' | 'system';
export const themeModes: readonly ThemeMode[] = ['light', 'dark', 'system'];

const isMode = (value: unknown): value is ThemeMode => themeModes.includes(value as ThemeMode);

const store = createStore<ThemeMode>(() => {
  const saved = readPref(THEME_KEY);
  return isMode(saved) ? saved : 'system';
});

const media = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : undefined;

/** The mode the page shows now: an explicit choice, otherwise the system's. */
export function effectiveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode !== 'system') return mode;
  return media()?.matches ? 'dark' : 'light';
}

export function setThemeMode(mode: ThemeMode): void {
  const root = document.documentElement;
  if (mode === 'system') delete root.dataset['theme'];
  else root.dataset['theme'] = mode;
  // `system` is stored too, so the choice "follow the system" is remembered like the others.
  writePref(THEME_KEY, mode);
  store.set(mode);
}

/** Re-renders when the system switches while the mode is `system`. */
function subscribe(listener: () => void) {
  const unsubscribe = store.subscribe(listener);
  const query = media();
  query?.addEventListener('change', listener);
  return () => {
    unsubscribe();
    query?.removeEventListener('change', listener);
  };
}

/** Pre-rendered HTML and server snapshot: the system mode (the build cannot know the visitor's choice). */
const serverSnapshot = (): ThemeMode => 'system';

export function useThemeMode(): { mode: ThemeMode; effective: 'light' | 'dark' } {
  const mode = useSyncExternalStore(subscribe, store.get, serverSnapshot);
  // Read on every render; `subscribe` re-renders on a system change.
  const effective = useSyncExternalStore(
    subscribe,
    () => effectiveTheme(store.get()),
    () => 'light' as const,
  );
  return { mode, effective };
}
