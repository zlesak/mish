// Toasts for the whole application. One module for the call and the region: as an MF singleton (MF-01) its state exists
// once, so a remote's showToast() appears in the ToastRegion the shell renders.
//
// The queue and the region are React Aria code (~7 kB gzip on every route, #234), so this entry is only the call and a
// stand-in: the first `showToast` loads `primitives/Toast/runtime` (queue + region), and the region mounts then. A page
// that shows no toast never downloads it, the way the account menu loads its popover only when it opens. The toast
// itself is a React Aria `alertdialog` that is announced as it appears; the region has no live-region attribute of its
// own that would have to exist before the first toast.
import { createElement, lazy, Suspense, useSyncExternalStore, type ReactElement } from 'react';
import type { ToastRegionProps } from '../primitives/Toast/ToastRegion';
import type { ToastContent } from '../primitives/Toast/toastQueue';

export type { ToastRegionProps, ToastContent };
export { SUCCESS_TIMEOUT_MS } from '../primitives/Toast/timeout';

const loadRuntime = () => import('../primitives/Toast/runtime');
let runtime: ReturnType<typeof loadRuntime> | undefined;
const runtimeOnce = () => (runtime ??= loadRuntime());

let used = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const isUsed = () => used;

/**
 * Shows a toast: the region appears with the first one. A failed load of the runtime (a tab left open over a release
 * switch) is logged; the page goes on without the toast.
 */
export function showToast(content: ToastContent): void {
  if (!used) {
    used = true;
    for (const listener of [...listeners]) listener();
  }
  runtimeOnce().then(
    (loaded) => void loaded.showToast(content),
    (error: unknown) => {
      runtime = undefined;
      console.error('toast runtime failed to load', error);
    },
  );
}

/** Takes back the toast of this id (`ToastContent.id`); calls keep their order with `showToast`. */
export function closeToast(id: string): void {
  if (!used) return;
  runtimeOnce().then(
    (loaded) => loaded.closeToast(id),
    () => undefined, // showToast reported the failed load; there is nothing on screen
  );
}

const Nothing = (_props: ToastRegionProps): ReactElement | null => null;
// A failed load leaves the region out (showToast logged it); it must not throw into the shell's error boundary.
const LazyRegion = lazy(() =>
  runtimeOnce().then(
    (loaded) => ({ default: loaded.ToastRegion }),
    () => ({ default: Nothing }),
  ),
);

/** The shell renders this once; it is empty until the first `showToast`. */
export function ToastRegion(props: ToastRegionProps): ReactElement | null {
  const active = useSyncExternalStore(subscribe, isUsed, isUsed);
  return active ? createElement(Suspense, { fallback: null }, createElement(LazyRegion, props)) : null;
}
