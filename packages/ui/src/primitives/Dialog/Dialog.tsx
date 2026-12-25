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
  /** While nothing may close the dialog (a request on its way): the ✕ does not look usable either. */
  isCloseDisabled?: boolean;
  children: ReactNode;
  /** Buttons at the bottom (primary action last). Receive `close` to close the dialog. */
  actions?: (close: () => void) => ReactNode;
  /** alertdialog for destructive confirmations (no dismiss by clicking outside). */
  role?: 'dialog' | 'alertdialog';
  /**
   * The body's sentences and short lists are read on opening, as in an alert: for a `dialog` whose form follows a
   * warning. Fields and other containers stay out of the description.
   */
  described?: boolean;
  /** sheet: full width at the bottom edge, within reach of the thumb (#655, the phone menu). */
  placement?: 'center' | 'sheet';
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

let parts = 0;

/** The longest list read with the sentences; a longer one has its count said by a sentence beside it. */
const LIST_ITEMS_READ = 5;

/**
 * Whether a child of a body explains the choice: a paragraph, or a short list of plain items (#681). One with a role of
 * its own (an alert) is read by itself; a list with links, fields or buttons is used where the reader goes to it.
 */
function explains(child: Element) {
  if (child.hasAttribute('role')) return false;
  if (child.tagName === 'P') return true;
  return (
    (child.tagName === 'UL' || child.tagName === 'OL') &&
    child.querySelectorAll('li').length <= LIST_ITEMS_READ &&
    !child.querySelector('a[href], button, input, select, textarea, [tabindex]')
  );
}

/**
 * Tells the ids of a body's own parts that explain an alert's choice, and tells them again when they change. Long
 * lists, fields and choices among them are read where the reader goes to them, not all of them on opening.
 */
function watchExplanation(body: HTMLElement, tell: (ids: string | undefined) => void) {
  const describe = () => {
    const ids: string[] = [];
    for (const child of body.children) {
      if (!explains(child)) continue;
      child.id ||= `mish-alert-text-${++parts}`;
      ids.push(child.id);
    }
    tell(ids.join(' ') || undefined);
  };
  describe();
  const observer = new MutationObserver(describe);
  // Also within: a list that grows or shrinks across the limit.
  observer.observe(body, { childList: true, subtree: true });
  return () => observer.disconnect();
}

/**
 * Modal dialog over React Aria (focus trap, Escape, focus return, inert background). Open it inside a
 * `DialogTrigger`, or control it with `isOpen` / `onOpenChange`.
 */
export function Dialog({
  title,
  closeLabel,
  isCloseDisabled = false,
  children,
  actions,
  role = 'dialog',
  described: read,
  placement = 'center',
  ...overlay
}: DialogProps) {
  const dismissable = role === 'dialog';
  const describes = read ?? !dismissable;
  const [description, setDescription] = useState<string>();
  const body = useCallback(
    (node: HTMLDivElement | null) => (node ? watchExplanation(node, setDescription) : undefined),
    [],
  );
  return (
    <ModalOverlay
      {...overlay}
      isDismissable={dismissable}
      className={styles.overlay}
      data-placement={placement}
      // #665: a press beside an alert dialog must not take the focus to the page's body, where Escape reaches nothing.
      onMouseDown={(event) => {
        if (!dismissable && event.target === event.currentTarget) event.preventDefault();
      }}
    >
      <Modal className={styles.modal}>
        {/* Around the dialog, which takes no key handler of its own; no box, so the layout is the dialog's. */}
        {/* `data-mish-dialog`: a page may look whether a modal dialog is open (no `aria-modal` is set for one). */}
        <div className={styles.keys} data-mish-dialog="" onKeyDown={wrapAltTab}>
          {/* An alert's (or a `described` dialog's) sentences and short lists explain the choice: read on opening. */}
          <AriaDialog role={role} aria-describedby={describes ? description : undefined} className={styles.dialog}>
            {({ close }) => (
              <>
                <div className={styles.header}>
                  <Heading slot="title" className={styles.title}>
                    {title}
                  </Heading>
                  <AriaButton
                    aria-label={closeLabel}
                    onPress={close}
                    isDisabled={isCloseDisabled}
                    className={styles.close}
                  >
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
