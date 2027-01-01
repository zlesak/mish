// Per-browser UI preferences (theme, language, cookie notice seen). They live in localStorage because they are not
// personal data and not needed by the server (only necessary storage, #68, #39 Cookies). Storage can be missing or
// throw (private mode, blocked site data): every read and write is guarded and the app works with the defaults.

/** Keys of everything the shell keeps in the browser; public/page-init.js reads THEME_KEY before the first paint. */
export const THEME_KEY = 'mish.theme';
export const LANGUAGE_KEY = 'mish.language';
export const COOKIES_KEY = 'mish.cookies-ack';
// AN-070: the notice about the data on learning is `mish.data-notice.<user id>` (dataNotice/state.ts).
// #456: the guided tour's seen state is `mish.tour-seen.<user id>` (per user and tour version), kept by @mish/ui/tour.

export function readPref(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writePref(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch (error) {
    // Not remembered in this browser; the choice still applies to this page.
    console.warn(`preference ${key} not saved`, (error as Error | undefined)?.name);
  }
}

/** A tiny observable value for useSyncExternalStore (theme, cookie notice): one module-level store per preference. */
export function createStore<T>(initial: () => T) {
  let value: T | undefined;
  const listeners = new Set<() => void>();
  return {
    get: (): T => (value === undefined ? (value = initial()) : value),
    set(next: T) {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
