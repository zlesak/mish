import {
  Button as AriaButton,
  Text,
  UNSTABLE_Toast as Toast,
  UNSTABLE_ToastContent as ToastContentSlot,
  UNSTABLE_ToastRegion as AriaToastRegion,
  type UNSTABLE_ToastQueue as ToastQueue,
} from 'react-aria-components';
import { Icon } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import { toastQueue, type ToastContent } from './toastQueue';
import styles from './Toast.module.css';

export interface ToastRegionProps {
  /** Name of the landmark region with the toasts, e.g. "Oznámení". */
  label: string;
  /** Accessible name of each toast's close button. */
  closeLabel: string;
  /** For tests and stories; the application uses the shared `toastQueue`. */
  queue?: ToastQueue<ToastContent>;
}

/**
 * Toasts at the bottom right (#66). React Aria makes the region a landmark (F6 moves to it), announces each toast and
 * pauses the timeout while the user hovers or focuses it. Render once, in the shell.
 */
export function ToastRegion({ label, closeLabel, queue = toastQueue }: ToastRegionProps) {
  return (
    <AriaToastRegion queue={queue} aria-label={label} className={styles.region}>
      {({ toast }) => (
        <Toast toast={toast} data-mish-toast="" className={cx(styles.toast, styles[toast.content.tone])}>
          <Icon name={toast.content.tone} className={styles.icon} />
          <ToastContentSlot className={styles.content}>
            <Text slot="title" className={styles.title}>
              {toast.content.title}
            </Text>
            {toast.content.description ? (
              <Text slot="description" className={styles.description}>
                {toast.content.description}
              </Text>
            ) : null}
            {toast.content.action ? (
              <AriaButton
                className={styles.action}
                onPress={() => {
                  queue.close(toast.key);
                  toast.content.action?.onPress();
                }}
              >
                {toast.content.action.label}
              </AriaButton>
            ) : null}
          </ToastContentSlot>
          <AriaButton slot="close" aria-label={closeLabel} className={styles.close}>
            <Icon name="close" />
          </AriaButton>
        </Toast>
      )}
    </AriaToastRegion>
  );
}
