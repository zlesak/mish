// The heavy half of the toasts (React Aria's queue and region): loaded by `entries/toast.ts` when the first toast is
// shown, never with a page that shows none (~7 kB gzip of shared JavaScript on every route, #234).
export { ToastRegion, type ToastRegionProps } from './ToastRegion';
export { closeToast, showToast, toastQueue } from './toastQueue';
