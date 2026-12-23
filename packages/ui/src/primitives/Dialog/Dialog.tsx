import { useCallback, useState, type KeyboardEvent, type ReactNode } from 'react';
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

let paragraphs = 0;

/**
 * Tells the ids of a body's own paragraphs, which explain an alert's choice, and tells them again when they change.
 * Lists and fields among them are read where the reader goes to them, not all of them on opening.
 */
function watchParagraphs(body: HTMLElement, tell: (ids: string | undefined) => void) {
  const describe = () => {
    const ids: string[] = [];
    for (const child of body.children) {
      // One with a role of its own (an alert) is read by itself.
      if (child.tagName !== 'P' || child.hasAttribute('role')) continue;
      child.id ||= `mish-alert-text-${++paragraphs}`;
      ids.push(child.id);
    }
    tell(ids.join(' ') || undefined);
  };
  describe();
  const observer = new MutationObserver(describe);
  observer.observe(body, { childList: true });
  return () => observer.disconnect();
}

/**
 * Modal dialog over React Aria (focus trap, Escape, focus return, inert background). Open it inside a
 * `DialogTrigger`, or control it with `isOpen` / `onOpenChange`.
 */
export function Dialog({ title, closeLabel, children, actions, role = 'dialog', ...overlay }: DialogProps) {
  const dismissable = role === 'dialog';
  const [description, setDescription] = useState<string>();
  const body = useCallback(
    (node: HTMLDivElement | null) => (node ? watchParagraphs(node, setDescription) : undefined),
    [],
  );
  return (
    <ModalOverlay {...overlay} isDismissable={dismissable} className={styles.overlay}>
      <Modal className={styles.modal}>
        {/* Around the dialog, which takes no key handler of its own; no box, so the layout is the dialog's. */}
        <div className={styles.keys} onKeyDown={wrapAltTab}>
          {/* An alert's sentences explain the choice: read on opening, not only the title. */}
          <AriaDialog role={role} aria-describedby={dismissable ? undefined : description} className={styles.dialog}>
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
                <div ref={body} className={styles.body}>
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
