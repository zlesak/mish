import type { FocusEvent, PointerEvent, ReactNode, Ref, RefObject } from 'react';
import { Popover, type PopoverProps } from 'react-aria-components';
import styles from './Toggletip.module.css';

export interface ToggletipPanelProps {
  open: boolean;
  triggerRef: RefObject<Element | null>;
  placement: PopoverProps['placement'];
  portalContainer: Element | null | undefined;
  id: string;
  /** Names the panel when its text scrolls. */
  label: string;
  scrolls: boolean;
  contentRef: Ref<HTMLDivElement>;
  onPointerEnter: (event: PointerEvent) => void;
  onPointerLeave: (event: PointerEvent) => void;
  onBlur: (event: FocusEvent) => void;
  children: ReactNode;
}

/** The panel of a {@link Toggletip}, loaded when it is first asked for. */
export function ToggletipPanel({
  open,
  triggerRef,
  placement = 'top end',
  portalContainer,
  id,
  label,
  scrolls,
  contentRef,
  onPointerEnter,
  onPointerLeave,
  onBlur,
  children,
}: ToggletipPanelProps) {
  return (
    /* No `onOpenChange`: every way to close is the button's own (a press, Escape, a press outside, Tab or the focus
       out, a hover leave). React Aria's non-modal popover asks to close on any scroll of an ancestor of the trigger
       too – even the one the browser makes to bring a focused "?" into view (QA D1; WCAG 1.4.13: it stays until
       dismissed). The panel is positioned in the document, so a page scroll carries it along with "?". Its Escape is
       left to the button's document listener (it consumes the key, so an enclosing fullscreen stays). */
    <Popover
      isOpen={open}
      isNonModal
      isKeyboardDismissDisabled
      triggerRef={triggerRef}
      placement={placement}
      className={styles.panel}
      // The replacement, UNSAFE_PortalProvider, is not in react-aria-components: it would take a dependency on
      // react-aria, whose context must be the same instance in every remote.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      {...(portalContainer ? { UNSTABLE_portalContainer: portalContainer } : {})}
    >
      <div
        ref={contentRef}
        id={id}
        className={styles.content}
        data-toggletip-panel=""
        // Scrolling: a named region the keyboard can reach. Otherwise it takes the focus only from a click into the
        // text, so that the button's blur keeps it open.
        role={scrolls ? 'region' : undefined}
        aria-label={scrolls ? label : undefined}
        tabIndex={scrolls ? 0 : -1}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onBlur={onBlur}
      >
        {children}
      </div>
    </Popover>
  );
}
