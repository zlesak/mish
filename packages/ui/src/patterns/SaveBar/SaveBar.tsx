import {
  useEffect,
  useImperativeHandle,
  useState,
  type FocusEvent as ReactFocusEvent,
  type ReactNode,
  type Ref,
} from 'react';
import type { FAILURE_EVENT, FailureDetail } from '@mish/rum/failure';
import { useTranslation } from '@mish/i18n';
import { Button } from '../../primitives/Button/Button';
import type { MenuButton } from '../../primitives/Menu/Menu';
import { noteFailedLoad } from '../LazySection/lazyRetry';
import { SAVE_BAR_HEIGHT_VAR } from './bottomInset';
import styles from './SaveBar.module.css';

// Typed by @mish/rum, not imported (as in LazySection).
const failureEvent: typeof FAILURE_EVENT = 'mish:failure';

/** An action that a narrow bar offers in its menu "Další akce" instead of beside the save buttons. */
export interface SaveBarAction {
  id: string;
  label: string;
  onAction: () => void;
  /** Of the item in the menu; `control` says it for itself. */
  isDisabled?: boolean;
  /** What a wide bar shows. */
  control: ReactNode;
  /**
   * False: shown at every width, not in the menu. An action whose place changes while the page stands is listed all
   * along, so its control, and the keyboard on it, stay.
   */
  inMenu?: boolean;
}

export interface SaveBarProps {
  /** Accessible name of the bar's landmark. */
  label: string;
  ref?: Ref<HTMLDivElement>;
  /** First line: state badge, what is being edited, unsaved changes. */
  status?: ReactNode;
  /** Second line, left out on a narrow bar (the same is said elsewhere on the page). */
  summary?: ReactNode;
  /** Why a button is disabled; shown on every width. */
  hint?: ReactNode;
  /** Messages about saving, above the buttons. Scrolls on its own when long. */
  notices?: ReactNode;
  /** A quiet check (`CheckPanel flat`): in the row between the state and the buttons; its opened list stands above. */
  check?: ReactNode;
  more?: readonly SaveBarAction[];
  /** The buttons that stay at every width, the main one last. */
  children: ReactNode;
}

/**
 * A keyboard that takes more than this of the window: it lies over the bottom of the page, and the bar is let go so
 * that it never stands over the field being written in.
 */
const KEYBOARD_PX = 150;
/**
 * The most of the window that the buttons and the state may take while the bar sticks: more (large text on a phone) and
 * it is let go. The messages above them are not counted: they are capped and scroll (SaveBar.module.css).
 */
const ROW_SHARE = 0.4;
/** From the end of a press until its click has surely come: a touch sends it after the release. */
const CLICK_MS = 100;

/**
 * Brings what has the focus in a bar let go into the window; from one of its messages the buttons under it come too
 * (#994), where the start of what has the focus stays in sight with them.
 */
function showFocused(bar: HTMLElement, focused: Element): void {
  focused.scrollIntoView?.({ block: 'nearest' });
  if (!bar.firstElementChild!.contains(focused)) return;
  const actions = bar.lastElementChild!.lastElementChild!;
  const covered = parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;
  const span = actions.getBoundingClientRect().bottom - focused.getBoundingClientRect().top;
  if (span <= window.innerHeight - covered) actions.scrollIntoView?.({ block: 'nearest' });
}

/**
 * Keeps the root's `--mish-save-bar-height`: the room that the bar takes at the bottom of the window while it sticks
 * (0 in a low window or over an on-screen keyboard). Scrolling, toasts, the tour and the editor's caret keep clear of it.
 */
function useReservedHeight(element: HTMLDivElement | null): void {
  useEffect(() => {
    if (!element) return undefined;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    let height = element.offsetHeight;
    // The row is judged at rest, and again only for another window, width, text size, other buttons or messages: a save,
    // or what the form says of itself, never lets the bar go or back while one is at work (#815).
    let judged = '';
    let high = false;
    // A pointer is down on the bar: it stays where it is, or the control would leave the pointer and the press be lost
    // (#881). What has changed meanwhile is done once the press is over.
    let held = false;
    let after = 0;
    const update = () => {
      const covered = viewport ? window.innerHeight - viewport.height * viewport.scale : 0;
      const row = element.lastElementChild as HTMLElement;
      // A spinner and its words: judged once the save has ended, together with what it left behind (a hint, a notice).
      // The opened list of the check is not the row's own height: judged once it is closed.
      if (row.querySelector('[data-pending], [data-check] [aria-expanded="true"]')) judged = '';
      else {
        // The last part of the row is the buttons: their words tell which they are. A message that comes or goes counts
        // too: the editor's own check refuses a press without a save.
        const key = `${element.firstElementChild!.childNodes.length},${window.innerWidth},${window.innerHeight},${element.offsetWidth},${getComputedStyle(root).fontSize},${row.lastElementChild!.textContent}`;
        if (key !== judged) high = row.offsetHeight > window.innerHeight * ROW_SHARE;
        judged = key;
      }
      if (held) return;
      element.toggleAttribute('data-unstuck', covered > KEYBOARD_PX || high);
      const stuck = getComputedStyle(element).position === 'sticky';
      root.style.setProperty(SAVE_BAR_HEIGHT_VAR, `${stuck ? height : 0}px`);
    };
    update();
    // The height from the report, without measuring (#700, as the cookie strip does).
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver((entries) => {
            height = Math.round(entries.at(-1)?.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight);
            update();
          });
    observer?.observe(element);
    // A save that ends, or other buttons, may leave the bar's size as it was: what was put off is judged then.
    const changes = new MutationObserver(update);
    changes.observe(element, { subtree: true, attributeFilter: ['data-pending'] });
    const off = new AbortController();
    for (const source of [window, viewport]) source?.addEventListener('resize', update, off);
    const release = () => {
      if (!held) return;
      clearTimeout(after);
      after = window.setTimeout(() => {
        held = false;
        const stuck = !element.hasAttribute('data-unstuck');
        update();
        // Let go only now: what has the focus stays in the window, as when the bar grows.
        const focused = document.activeElement;
        if (stuck && element.hasAttribute('data-unstuck') && element.contains(focused)) showFocused(element, focused!);
      }, CLICK_MS);
    };
    element.addEventListener(
      'pointerdown',
      (event) => {
        if (event.button !== 0) return;
        clearTimeout(after);
        held = true;
      },
      { capture: true, signal: off.signal },
    );
    // Not every browser says that every pointer was released: whatever shows that the press is over ends it.
    const early = { capture: true, passive: true, signal: off.signal };
    for (const type of ['pointerup', 'pointercancel', 'pointerdown', 'keydown', 'contextmenu', 'dragstart'] as const)
      window.addEventListener(type, release, early);
    window.addEventListener('pointermove', (event) => event.buttons === 0 && release(), early);
    window.addEventListener('blur', release, off);
    return () => {
      clearTimeout(after);
      off.abort();
      observer?.disconnect();
      changes.disconnect();
      root.style.removeProperty(SAVE_BAR_HEIGHT_VAR);
    };
  }, [element]);
}

/** A key that scrolls the page, unless a field (or, for the space bar, a control) takes it. */
const scrollsByKey = ({ key, target }: KeyboardEvent): boolean =>
  /^(Page|Home|End|Arrow[UD]| )/.test(key) &&
  !(target as Element).closest?.(`input,textarea,select,[contenteditable]${key === ' ' ? ',button,a,summary' : ''}`);

/** Between the bar and what was scrolled out from under it. */
const GAP_PX = 8;

/** The line being written in a text editor: the editor itself may be taller than the window. */
function caretBox(): DOMRect | undefined {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return undefined;
  const range = selection.getRangeAt(0);
  const box = range.getBoundingClientRect();
  // An empty line has no box of its own.
  return !box.height && range.startContainer instanceof Element ? range.startContainer.getBoundingClientRect() : box;
}

/**
 * WebKit does not heed `scroll-padding` when the keyboard moves the focus, and leaves a field that is partly in the
 * window where it is, under the bar. The page is scrolled by what the bar covers. A pointer only reaches what is seen,
 * and scrolling under it would lose the click. The text of an editor follows its caret by itself (createEditor.ts).
 * Only what the bar saves (its own container): a dialog, list or menu stands over the page, which stays where it is.
 * The same when the bar grows over the focused field, by a save and its messages (#764, #815). A bar let go stands in
 * the page instead: as it grows, its messages and the pressed button are kept in the window, unless the reader has
 * scrolled by hand (wheel, touch, keys) since, or the bar was not in the window (a dragged scrollbar).
 */
function useUncoveredFocus(element: HTMLDivElement | null): void {
  useEffect(() => {
    if (!element) return undefined;
    let byPointer = false;
    let byHand = false;
    let frame = 0;
    let later = 0;
    let height = element.offsetHeight;
    // Whether the bar was in the window before it grew.
    let inSight = true;
    let gone = false;
    let size = '';
    /**
     * Whether the bar has been let go since the last look, in a window of the same size: a resize is nothing the reader
     * asked the bar for, and they may have left it by the scrollbar (#828).
     */
    const released = () => {
      const [wasGone, wasSize] = [gone, size];
      gone = element.hasAttribute('data-unstuck');
      size = `${window.innerWidth},${window.innerHeight}`;
      return gone && !wasGone && size === wasSize;
    };
    released();
    const onPointer = () => ((byPointer = true), (byHand = false));
    const onKey = (event: KeyboardEvent) => ((byPointer = false), (byHand = scrollsByKey(event)));
    const onHand = () => (byHand = true);
    const uncover = (target: HTMLElement) => {
      // Something else has the focus by now (the notice of a refusal): the page is left to it.
      if (target !== document.activeElement) return;
      if (element.contains(target)) {
        if (byHand || !inSight || getComputedStyle(element).position === 'sticky') return;
        element.firstElementChild!.scrollIntoView({ block: 'nearest' });
        return showFocused(element, target);
      }
      if (!element.parentElement?.contains(target)) return;
      const bar = element.getBoundingClientRect();
      const field = target.isContentEditable ? caretBox() : target.getBoundingClientRect();
      if (!field) return;
      const covered = field.bottom > bar.top && field.top < bar.bottom;
      // Never so far that the start of the field leaves the window.
      if (covered) window.scrollBy(0, Math.max(0, Math.min(field.bottom - bar.top + GAP_PX, field.top)));
    };
    // After the browser's own scrolling: WebKit does it after the next frame's callbacks, so the frame after that.
    const soon = (target: HTMLElement) => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(later);
      frame = requestAnimationFrame(() => (later = requestAnimationFrame(() => uncover(target))));
    };
    const onFocus = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      // The bar's own controls are the browser's to show, a text editor follows its caret.
      if (!byPointer && !element.contains(target) && !target.isContentEditable) soon(target);
    };
    // A frame later than the report: scrolling inside it would be a "ResizeObserver loop".
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => {
            const before = height;
            height = element.offsetHeight;
            // Let go just now: it stuck in the window until then, wherever it stands in the page from here on.
            const letGo = released();
            if (height <= before && !letGo) return;
            const { top } = element.getBoundingClientRect();
            inSight = letGo || (top < window.innerHeight && top + before > 0);
            soon(document.activeElement as HTMLElement);
          });
    observer?.observe(element);
    const off = new AbortController();
    const early = { capture: true, passive: true, signal: off.signal };
    document.addEventListener('pointerdown', onPointer, early);
    document.addEventListener('keydown', onKey, early);
    document.addEventListener('wheel', onHand, early);
    document.addEventListener('touchmove', onHand, early);
    document.addEventListener('focusin', onFocus, off);
    // Also a resize that leaves the bar's size as it was is noted.
    window.addEventListener('resize', released, off);
    return () => {
      off.abort();
      observer?.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(later);
    };
  }, [element]);
}

/** Long messages scroll inside the bar; the keyboard can scroll them only when they do. */
function useScrollable(element: HTMLDivElement | null): boolean {
  const [scrollable, setScrollable] = useState(false);
  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    // The box grows with its messages until it is as tall as it may be, and then it scrolls.
    const observer = new ResizeObserver(() => setScrollable(element.scrollHeight > element.clientHeight + 1));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return scrollable;
}

/**
 * Brings a focused link of a message into sight inside the box that scrolls it. The browser does not: the negative
 * margin that keeps the page still when the bar's controls take the focus (SaveBar.module.css) holds in that box too.
 */
function showInBox(event: ReactFocusEvent<HTMLDivElement>): void {
  const box = event.currentTarget;
  const target = event.target;
  if (target === box) return;
  // With the box in the window there is nothing to move the page for; WebKit moves it all the same, after this event.
  const around = box.getBoundingClientRect();
  const page = around.top >= 0 && around.bottom <= window.innerHeight ? window.scrollY : undefined;
  const show = () => {
    // A click goes on to the field at once: the page is where it should be.
    if (document.activeElement !== target) return;
    if (page !== undefined && window.scrollY !== page) window.scrollTo(window.scrollX, page);
    const seen = box.getBoundingClientRect();
    const item = target.getBoundingClientRect();
    // Never past the start of what took the focus: the whole message may be taller than the box.
    if (item.bottom > seen.bottom) box.scrollTop += Math.min(item.bottom - seen.bottom, item.top - seen.top);
    else if (item.top < seen.top) box.scrollTop -= seen.top - item.top;
  };
  // After the browser's own scrolling: WebKit does it after the next frame's callbacks, so the frame after that.
  requestAnimationFrame(() => requestAnimationFrame(show));
}

/** The menu's sign; its name is said in words. */
const MORE = '⋯';

function More({ actions, onFailed }: { actions: readonly SaveBarAction[]; onFailed: () => void }) {
  const { t } = useTranslation('common');
  const [menu, setMenu] = useState<{ button: typeof MenuButton }>();
  const label = t('saveBar.more');
  // The menu's code comes only with its first press: it is not needed on a wide screen.
  const load = () =>
    void import('../../primitives/Menu/Menu').then(
      (m) => setMenu({ button: m.MenuButton }),
      (error: unknown) => {
        noteFailedLoad(error);
        const errorName = error instanceof Error ? error.name : 'NonError';
        const detail: FailureDetail = { kind: 'chunk', errorName };
        window.dispatchEvent(new CustomEvent(failureEvent, { detail }));
        onFailed();
      },
    );
  if (!menu) {
    return (
      <Button variant="secondary" aria-label={label} aria-haspopup="menu" aria-expanded={false} onPress={load}>
        <span aria-hidden="true">{MORE}</span>
      </Button>
    );
  }
  return (
    <menu.button
      aria-label={label}
      noChevron
      openOnMount
      items={actions.map(({ id, label, isDisabled = false }) => ({ id, label, isDisabled }))}
      onAction={(key) => actions.find((a) => a.id === key)?.onAction()}
    >
      <span aria-hidden="true">{MORE}</span>
    </menu.button>
  );
}

/**
 * The bar with "Uložit" at the bottom edge of the window, for every editor (#660). Put it right after what it saves, as
 * the last thing of that container: it sticks above the cookie strip while the container is on screen. A landmark
 * (`region`) of its own, so a screen reader reaches it from anywhere in a long form.
 */
export function SaveBar({ label, ref, status, summary, hint, notices, check, more = [], children }: SaveBarProps) {
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [noticeBox, setNoticeBox] = useState<HTMLDivElement | null>(null);
  useReservedHeight(bar);
  useUncoveredFocus(bar);
  const scrollable = useScrollable(noticeBox);
  const [checkBox, setCheckBox] = useState<HTMLDivElement | null>(null);
  const checkScrollable = useScrollable(checkBox);
  // Without the menu's code the actions stand as buttons at every width: nothing is out of reach.
  const [menuFailed, setMenuFailed] = useState(false);
  const inMenu = menuFailed ? [] : more.filter((action) => action.inMenu !== false);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    // The trigger that was pressed is gone: the keyboard goes on at the first of the buttons that stand for it.
    if (menuFailed && document.activeElement === document.body)
      actions?.querySelector<HTMLElement>('a, button')?.focus();
  }, [menuFailed, actions]);
  useImperativeHandle(ref, () => bar!, [bar]);
  return (
    <div ref={setBar} className={styles.bar} role="region" aria-label={label} data-mish-save-bar="">
      <div ref={setNoticeBox} className={styles.notices} tabIndex={scrollable ? 0 : undefined} onFocus={showInBox}>
        {notices}
      </div>
      <div className={styles.row}>
        <div className={styles.info}>
          <div className={styles.status}>{status}</div>
          <div className={styles.summary}>{summary}</div>
          {hint}
        </div>
        {check ? (
          <div
            ref={setCheckBox}
            data-check=""
            className={styles.check}
            tabIndex={checkScrollable ? 0 : undefined}
            onFocus={showInBox}
          >
            {check}
          </div>
        ) : null}
        {/* On a narrow bar beside the state, so the save buttons have their row to themselves. */}
        {inMenu.length > 0 ? (
          <div className={styles.narrow}>
            <More actions={inMenu} onFailed={() => setMenuFailed(true)} />
          </div>
        ) : null}
        <div ref={setActions} className={styles.actions}>
          {more.map((action) => (
            <span key={action.id} className={menuFailed || action.inMenu === false ? styles.kept : styles.wide}>
              {action.control}
            </span>
          ))}
          {children}
        </div>
      </div>
    </div>
  );
}
