import {
  useCallback,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  type ComponentType,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import type { PopoverProps } from 'react-aria-components';
import { Button, type ButtonVariant } from '../../primitives/Button/Button';
import { LazySection } from '../LazySection/LazySection';
import { lazyRetry, noteFailedLoad } from '../LazySection/lazyRetry';
import styles from './Toggletip.module.css';
import type { ToggletipPanelProps } from './ToggletipPanel';

/** The panel, once its code is here: React Aria's popover, which a page does not download for a "?" nobody uses. */
let loadedPanel: ComponentType<ToggletipPanelProps> | undefined;

/** Fetches the panel's code; the button does it ahead, on hover, focus or the first touch. */
export const loadToggletipPanel = () =>
  import('./ToggletipPanel').then((module) => (loadedPanel = module.ToggletipPanel));

/** For a press that came before the code: it only says when the code is here. */
const AwaitedPanel = lazyRetry(() =>
  loadToggletipPanel().then(() => ({
    default: function Arrived({ onArrive }: { onArrive: () => void }) {
      useEffect(onArrive, [onArrive]);
      return null;
    },
  })),
);

export interface ToggletipProps {
  /** Accessible name of the button (from the text catalogue), e.g. "Nápověda k ovládání". Constant: the state is `aria-expanded`. */
  label: string;
  /** Content of the button: a decorative icon (the name comes from `label`). */
  icon: ReactNode;
  /** The panel's content: short text, no controls (a toggletip, not a dialog). */
  children: ReactNode;
  /** Look of the button; `quiet` (default) beside other icon buttons. */
  variant?: ButtonVariant;
  /** Extra class of the button (the host's toolbar sizing). */
  buttonClassName?: string;
  /**
   * Where the panel is rendered. Default `document.body`; a host that can go fullscreen passes its fullscreen element,
   * because nothing outside it is shown in native fullscreen.
   */
  portalContainer?: Element | null;
  /** Where the panel opens beside its anchor (flips when there is no room). Default `top end`. */
  placement?: PopoverProps['placement'];
  /**
   * What the panel is positioned against; default the button. A host whose button sits among other controls passes
   * their group, so the panel opens beside the group and covers none of them.
   */
  anchorRef?: RefObject<Element | null>;
  /** Id of a text that describes the button (e.g. the same help, always in the DOM, for screen readers). */
  'aria-describedby'?: string;
}

/** How the panel came to be open: only a hover closes again on leaving, only a press stays after the pointer left. */
type OpenBy = 'hover' | 'focus' | 'press';

/** The pointer may cross the gap between the button and the panel without the panel closing (WCAG 1.4.13). */
const LEAVE_DELAY_MS = 200;

const TABBABLE = 'a[href], button, input, select, textarea, summary, [tabindex]';

/** The first control after `from` in the Tab order of the document (document order, positive tabindex not used here). */
function nextTabbable(from: Element, skip: Element | null): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(TABBABLE)) {
    if (!(from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    if (skip?.contains(el) || el.tabIndex < 0 || el.closest('[hidden], [inert]')) continue;
    if ((el as HTMLButtonElement).disabled || !rendered(el)) continue;
    return el;
  }
  return null;
}

/** Rendered and visible (not `display: none` itself or in an ancestor, not `visibility: hidden`). */
function rendered(el: HTMLElement): boolean {
  if (typeof el.checkVisibility === 'function') return el.checkVisibility({ visibilityProperty: true });
  if (getComputedStyle(el).visibility === 'hidden') return false;
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

/**
 * A "?" button with a small panel of text (#452). It opens on a click or tap (and stays), on hover and on keyboard focus
 * (and goes with them); it closes on a second press, Escape (consumed, so an enclosing fullscreen or dialog stays), a
 * press outside and when the focus leaves. The focus stays on the button – the panel holds no controls – and returns
 * to it when the panel closes while the focus was inside (a click into the text). A panel too low for its text scrolls:
 * it is then a named region in the Tab order right after the button (Tab from the button enters it, Tab from it goes
 * on after the button and closes it). The panel is a non-modal React Aria `Popover`, rendered into `portalContainer`.
 */
export function Toggletip({
  label,
  icon,
  children,
  variant = 'quiet',
  buttonClassName,
  portalContainer,
  placement = 'top end',
  anchorRef: positionRef,
  'aria-describedby': describedBy,
}: ToggletipProps) {
  const panelId = useId();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The focus comes back to the button from the panel (Tab out): it must not open the panel again. */
  const quietFocusRef = useRef(false);
  const [openBy, setOpenBy] = useState<OpenBy | null>(null);
  const [scrolls, setScrolls] = useState(false);
  const open = openBy !== null;
  /** A press asked for the panel before its code was here. */
  const [awaited, setAwaited] = useState(false);
  /** The message said it had not arrived: what brings it then is the retry, which asks for the panel again. */
  const failedRef = useRef(false);
  // Renders again once the code fetched ahead is here.
  const [, renderAgain] = useReducer((renders: number) => renders + 1, 0);
  const Panel = loadedPanel;

  const prefetch = () => {
    if (loadedPanel) return;
    loadToggletipPanel().then(renderAgain, (error: unknown) => {
      // A hover or a focus stays quiet; a press shows the message.
      noteFailedLoad(error);
      failedRef.current = true;
      setOpenBy((by) => (by === 'press' ? by : null));
    });
  };
  const onArrive = useCallback(() => {
    setAwaited(false);
    if (failedRef.current) setOpenBy('press');
    failedRef.current = false;
  }, []);

  const button = () => anchorRef.current?.querySelector('button') ?? null;
  const cancelLeave = () => {
    if (leaveTimerRef.current !== null) clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = null;
  };

  /** Closes; a focus inside the panel goes back to the button instead of being lost with the panel. */
  const close = useCallback(() => {
    cancelLeave();
    if (panelRef.current?.contains(document.activeElement)) button()?.focus();
    setOpenBy(null);
  }, []);

  useEffect(() => cancelLeave, []);

  // Whether the text overflows the panel (React Aria caps its height to the room there is): measured when the panel
  // mounts and again whenever its size changes.
  const overflows = (element: HTMLElement) => element.scrollHeight > element.clientHeight + 1;
  const attachPanel = useCallback((element: HTMLDivElement | null) => {
    panelRef.current = element;
    setPanel(element);
    setScrolls(element ? overflows(element) : false);
  }, []);

  useEffect(() => {
    if (!panel || typeof ResizeObserver !== 'function') return undefined;
    const measure = () => setScrolls(overflows(panel));
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [panel]);

  // Escape anywhere and a press outside the button and the panel close it; listened to only while it is open.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      close();
    };
    // Tab out of a focused panel closes it: Shift+Tab goes back to the button, Tab on to the control after the button.
    // On the window in the capture phase, before React Aria's own focus scope of the popover (on the document), which
    // would send Shift+Tab to the control before the button. With Option too: Safari's key to every control.
    const onTab = (event: globalThis.KeyboardEvent) => {
      const own = button();
      const inside = panelRef.current?.contains(document.activeElement);
      if (event.key !== 'Tab' || !own || !inside || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      // Shift+Tab, or nothing after the button (its last control; an inert fullscreen fallback): back on the button,
      // closed and not re-opened by that focus, so the next Tab is the browser's own – no loop button → panel → button.
      const next = event.shiftKey ? null : nextTabbable(own, panelRef.current);
      cancelLeave();
      setOpenBy(null);
      next?.focus();
      // A control that did not take the focus (hidden in a way not seen above): the button rather than <body>.
      if (!next || document.activeElement !== next) {
        quietFocusRef.current = true;
        own.focus();
      }
    };
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null;
      if (target && (anchorRef.current?.contains(target) || panelRef.current?.contains(target))) return;
      close();
    };
    document.addEventListener('keydown', onKey);
    window.addEventListener('keydown', onTab, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onTab, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open, close]);

  // Hover: a mouse or pen only (a touch has no hover; its tap is a press).
  const onPointerEnter = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    prefetch();
    cancelLeave();
    setOpenBy((by) => by ?? 'hover');
  };
  const onPointerLeave = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || openBy !== 'hover') return;
    cancelLeave();
    leaveTimerRef.current = setTimeout(() => setOpenBy((by) => (by === 'hover' ? null : by)), LEAVE_DELAY_MS);
  };

  // Tab from the button into a panel that scrolls (the panel is rendered elsewhere in the DOM, so the browser would not).
  const onButtonKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Tab' || event.shiftKey || event.defaultPrevented || !open || !scrolls) return;
    // Only from the button itself (a key in the portalled panel bubbles here through the React tree too).
    if (!panelRef.current || !button()?.contains(event.target as Node)) return;
    event.preventDefault();
    panelRef.current.focus();
  };

  const onPanelBlur = (event: FocusEvent) => {
    // The focus moved out of the panel to something else than "?" (Tab is handled above): it closes.
    const next = event.relatedTarget as Node | null;
    if (!next || panelRef.current?.contains(next) || anchorRef.current?.contains(next)) return;
    cancelLeave();
    setOpenBy(null);
  };

  return (
    <span
      ref={anchorRef}
      className={styles.anchor}
      data-toggletip=""
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onKeyDown={onButtonKeyDown}
      onPointerDownCapture={prefetch}
    >
      <Button
        variant={variant}
        {...(buttonClassName ? { className: buttonClassName } : {})}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open && Panel && !awaited ? panelId : undefined}
        aria-describedby={describedBy}
        onPress={() => {
          const next = openBy === 'press' ? null : 'press';
          setOpenBy(next);
          setAwaited((asked) => (next ? asked || !loadedPanel : false));
        }}
        onFocus={(event) => {
          // Keyboard focus only: a mouse press focuses the button too, and its press decides. Not when the focus came
          // back from the panel (Tab out closes it).
          if (quietFocusRef.current) {
            quietFocusRef.current = false;
            return;
          }
          if (!event.target.matches(':focus-visible')) return;
          prefetch();
          setOpenBy((by) => (by === null || by === 'hover' ? 'focus' : by));
        }}
        onBlur={(event) => {
          quietFocusRef.current = false;
          const next = event.relatedTarget as Node | null;
          if (next && panelRef.current?.contains(next)) return;
          cancelLeave();
          setOpenBy(null);
        }}
      >
        {icon}
      </Button>
      {/* The first opening waits for the panel's code: the waiting state if slow, the message with a retry if it does
          not arrive (#527). Both inside the panel's container, so they show in fullscreen too. */}
      {awaited ? (
        <LazySection
          container={portalContainer}
          onClose={() => {
            setAwaited(false);
            setOpenBy(null);
          }}
        >
          <AwaitedPanel onArrive={onArrive} />
        </LazySection>
      ) : Panel ? (
        <Panel
          open={open}
          triggerRef={positionRef ?? anchorRef}
          placement={placement}
          portalContainer={portalContainer}
          id={panelId}
          label={label}
          scrolls={scrolls}
          contentRef={attachPanel}
          onPointerEnter={onPointerEnter}
          onPointerLeave={onPointerLeave}
          onBlur={onPanelBlur}
        >
          {children}
        </Panel>
      ) : null}
    </span>
  );
}
