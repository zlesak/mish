import { UNSTABLE_ToastQueue as ToastQueue } from 'react-aria-components';
import type { Tone } from '../../internal/Icon';
import { SUCCESS_TIMEOUT_MS } from './timeout';

export interface ToastContent {
  tone: Tone;
  title: string;
  description?: string;
}

export { SUCCESS_TIMEOUT_MS };

/**
 * One queue for the whole application. `@mish/ui` is an MF singleton (MF-01), so the shell and every remote push
 * to the same queue and the shell renders the single `<ToastRegion>`.
 */
export const toastQueue = new ToastQueue<ToastContent>({ maxVisibleToasts: 5 });

/** Shows a toast; returns its key (for `toastQueue.close(key)`). */
export function showToast(content: ToastContent): string {
  const timeout = content.tone === 'success' || content.tone === 'info' ? SUCCESS_TIMEOUT_MS : undefined;
  return toastQueue.add(content, { timeout });
}
