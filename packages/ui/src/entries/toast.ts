// Toasts for the whole application. One module for the call and the region: as an MF singleton (MF-01) its state exists
// once, so a remote's showToast() appears in the ToastRegion the shell renders.
//
// The queue and the region are React Aria code (~7 kB gzip on every route, #234), so this entry is only the call and a
// stand-in: the first `showToast` loads `primitives/Toast/runtime` (queue + region), and the region mounts then. A page
// that shows no toast never downloads it, the way the account menu loads its popover only when it opens. The toast
// itself is a React Aria `alertdialog` that is announced as it appears; the region has no live-region attribute of its
// own that would have to exist before the first toast.
import { createElement, useSyncExternalStore, type ReactElement } from 'react';
import type { ToastRegionProps } from '../primitives/Toast/ToastRegion';
import type { ToastContent } from '../primitives/Toast/toastQueue';

export type { ToastRegionProps, ToastContent };
export { SUCCESS_TIMEOUT_MS } from '../primitives/Toast/timeout';

const loadRuntime = () => import('../primitives/Toast/runtime');
type Runtime = Awaited<ReturnType<typeof loadRuntime>>;
let runtime: Runtime | undefined;
let loading = false;
/** Messages shown before the runtime is here, in the order of the calls. */
let waiting: ToastContent[] = [];
/** The next try after a failed load: the wait doubles up to a minute, and coming online tries at once. */
let timer: ReturnType<typeof setTimeout> | undefined;
let wait = 5_000;
let failed = 0;
/** Loads that may fail while online (about six minutes): then the chunk is taken to be gone (a release switch). */
const MAX_FAILED = 10;

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const region = () => runtime?.ToastRegion;

/** Ends the tries and forgets what waits; not for a page that goes to the back/forward cache: it may come back. */
function stopWaiting(event?: Event): void {
  if ((event as PageTransitionEvent | undefined)?.persisted) return;
  clearTimeout(timer);
  window.removeEventListener('online', load);
  window.removeEventListener('pagehide', stopWaiting);
  waiting = [];
  wait = 5_000;
  failed = 0;
}

function load(): void {
  if (runtime || loading) return;
  loading = true;
  clearTimeout(timer);
  loadRuntime().then(
    (loaded) => {
      runtime = loaded;
      loading = false;
      const late = waiting;
      stopWaiting();
      for (const content of late) loaded.showToast(content);
      for (const listener of [...listeners]) listener();
    },
    (error: unknown) => {
      loading = false;
      console.error('toast runtime failed to load', error);
      if (waiting.length === 0) return;
      // Offline is no sign that the chunk is gone.
      if (navigator.onLine && ++failed >= MAX_FAILED) return stopWaiting();
      // The same listener is added once.
      window.addEventListener('online', load);
      timer = setTimeout(load, wait);
      wait = Math.min(wait * 2, 60_000);
    },
  );
}

/**
 * Shows a toast: the region appears with the first one. While the runtime does not arrive the message waits (#679): it
 * is shown if a later try brings the code, and dropped after MAX_FAILED tries online or when the page is left or given
 * up for another person (@mish/auth fires `pagehide`), so it never reaches someone else.
 */
export function showToast(content: ToastContent): void {
  if (runtime) return void runtime.showToast(content);
  if (content.id !== undefined) closeToast(content.id);
  waiting.push(content);
  window.addEventListener('pagehide', stopWaiting);
  load();
}

/** Takes back the toast of this id (`ToastContent.id`), shown or still waiting. */
export function closeToast(id: string): void {
  if (runtime) return runtime.closeToast(id);
  waiting = waiting.filter((content) => content.id !== id);
}

/** The shell renders this once; it is empty until the first `showToast`. */
export function ToastRegion(props: ToastRegionProps): ReactElement | null {
  const Region = useSyncExternalStore(subscribe, region, region);
  return Region ? createElement(Region, props) : null;
}
