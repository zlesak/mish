// One module for the queue and the region: as an MF singleton (MF-01) its state exists once, so a remote's
// showToast() appears in the ToastRegion the shell renders.
export { ToastRegion, type ToastRegionProps } from '../primitives/Toast/ToastRegion';
export { SUCCESS_TIMEOUT_MS, showToast, toastQueue, type ToastContent } from '../primitives/Toast/toastQueue';
