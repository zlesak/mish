import { useId, type KeyboardEvent, type ReactNode } from 'react';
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
 * Alt+Tab (Option+Tab: the key that reaches every control in Safari) wraps at the dialog's ends as Tab does. React
 * Aria's focus trap leaves it to the browser, which goes on to what lies after the dialog, a toast for one.
 */
function wrapAltTab(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Tab' || !event.altKey) return;
  const root = event.currentTarget;
  const tabbable = [...root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')]
    .filter((element) => element.tabIndex >= 0 && !element.matches(':disabled'))
    .filter((element) => element.checkVisibility?.({ visibilityProperty: true }) ?? true);
  const [from, to] = event.shiftKey ? [tabbable[0], tabbable.at(-1)] : [tabbable.at(-1), tabbable[0]];
  const focused = root.ownerDocument.activeElement;
  // Backwards also from the dialog itself, which holds the focus on opening.
  if (focused !== from && !(event.shiftKey && focused === root.firstElementChild)) return;
  event.preventDefault();
  to?.focus();
}

/**
 * Modal dialog over React Aria (focus trap, Escape, focus return, inert background). Open it inside a
 * `DialogTrigger`, or control it with `isOpen` / `onOpenChange`.
 */
export function Dialog({ title, closeLabel, children, actions, role = 'dialog', ...overlay }: DialogProps) {
  const dismissable = role === 'dialog';
  const bodyId = useId();
  return (
    <ModalOverlay {...overlay} isDismissable={dismissable} className={styles.overlay}>
      <Modal className={styles.modal}>
        {/* Around the dialog, which takes no key handler of its own; no box, so the layout is the dialog's. */}
        <div className={styles.keys} onKeyDown={wrapAltTab}>
          <AriaDialog
            role={role}
            // An alert's sentences explain the choice: read on opening, not only the title.
            aria-describedby={dismissable ? undefined : bodyId}
            className={styles.dialog}
          >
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
                <div id={bodyId} className={styles.body}>
                  {children}
                </div>
                {actions ? <div className={styles.actions}>{actions(close)}</div> : null}
              </>
            )}
          </AriaDialog>
        </div>
      </Modal>
    </ModalOverlay>
  );
}
