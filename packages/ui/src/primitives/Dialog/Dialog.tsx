import type { ReactNode } from 'react';
import {
  Button as AriaButton,
  Dialog as AriaDialog,
  Heading,
  Modal,
  ModalOverlay,
  type ModalOverlayProps,
} from 'react-aria-components';
import { Icon } from '../../internal/Icon';
import styles from './Dialog.module.css';

export { DialogTrigger } from 'react-aria-components';

export interface DialogProps extends Omit<ModalOverlayProps, 'className' | 'style' | 'children'> {
  /** Dialog title, also its accessible name. */
  title: string;
  /** Accessible name of the close button (from the text catalogue). */
  closeLabel: string;
  children: ReactNode;
  /** Buttons at the bottom (primary action last). Receive `close` to close the dialog. */
  actions?: (close: () => void) => ReactNode;
  /** alertdialog for destructive confirmations (no dismiss by clicking outside). */
  role?: 'dialog' | 'alertdialog';
}

/**
 * Modal dialog over React Aria (focus trap, Escape, focus return, inert background). Open it inside a
 * `DialogTrigger`, or control it with `isOpen` / `onOpenChange`.
 */
export function Dialog({ title, closeLabel, children, actions, role = 'dialog', ...overlay }: DialogProps) {
  const dismissable = role === 'dialog';
  return (
    <ModalOverlay {...overlay} isDismissable={dismissable} className={styles.overlay}>
      <Modal className={styles.modal}>
        <AriaDialog role={role} className={styles.dialog}>
          {({ close }) => (
            <>
              <div className={styles.header}>
                <Heading slot="title" className={styles.title}>
                  {title}
                </Heading>
                <AriaButton aria-label={closeLabel} onPress={close} className={styles.close}>
                  <Icon name="close" />
                </AriaButton>
              </div>
              <div className={styles.body}>{children}</div>
              {actions ? <div className={styles.actions}>{actions(close)}</div> : null}
            </>
          )}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}
