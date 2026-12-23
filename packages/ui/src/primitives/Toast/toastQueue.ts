import { UNSTABLE_ToastQueue as ToastQueue } from 'react-aria-components';
import type { Tone } from '../../internal/Icon';
import { SUCCESS_TIMEOUT_MS } from './timeout';

export interface ToastContent {
  /** A toast replaces the one of the same id still on screen; `closeToast(id)` takes it back. */
  id?: string;
  tone: Tone;
  title: string;
  description?: string;
  /**
   * One way on from the message, e.g. back to what failed; pressing it closes the toast. Only for `warning` and
   * `danger`: a toast that times out must not hold the only way (WCAG 2.2.1).
   */
  action?: { label: string; onPress: () => void };
}

export { SUCCESS_TIMEOUT_MS };

/**
 * One queue for the whole application. `@mish/ui` is an MF singleton (MF-01), so the shell and every remote push
 * to the same queue and the shell renders the single `<ToastRegion>`.
 */
export const toastQueue = new ToastQueue<ToastContent>({ maxVisibleToasts: 5 });

/** The key of the toast last shown under an id. */
const keys = new Map<string, string>();

/** Takes back the toast of this id, if it is still shown. */
export function closeToast(id: string): void {
  const key = keys.get(id);
  keys.delete(id);
  if (key !== undefined) toastQueue.close(key);
}

/** Shows a toast; returns its key (for `toastQueue.close(key)`). */
export function showToast(content: ToastContent): string {
  const timeout = content.tone === 'success' || content.tone === 'info' ? SUCCESS_TIMEOUT_MS : undefined;
  if (content.id !== undefined) closeToast(content.id);
  const key = toastQueue.add(content, { timeout });
  if (content.id !== undefined) keys.set(content.id, key);
  return key;
}
