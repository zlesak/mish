import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Dialog, Heading } from 'react-aria-components';
import { Button } from '../../primitives/Button/Button';
import { placeBubble, scrollAlignment } from './position';
import { returnFocus as returnFocusAfterTour, stopReturnFocus } from './returnFocus';
import { findTarget, targetSelector, waitForTarget } from './target';
import styles from './Tour.module.css';

export interface TourStep {
  /** Unique within the tour (the shell's combined tours drop duplicates by it). */
  id: string;
  title: string;
  body: string;
  /** `data-tour` name of the element the step points at; none for a step that explains without pointing (a welcome). */
  target?: string;
  /** "Zkusit": a link to the real page or form; following it ends the tour. */
  tryHref?: string;
}

/** Texts of the tour's controls, from the app's catalogue. */
export interface TourLabels {
  next: string;
  back: string;
  finish: string;
  close: string;
  tryIt: string;
  /** Shown while the next step's page loads. */
  loading: string;
  progress: (current: number, total: number) => string;
}

/** finished: past the last step; closed: Ukončit or Escape; try: the "Zkusit" link was followed. */
export type TourEndReason = 'finished' | 'closed' | 'try';

export interface TourProps {
  steps: readonly TourStep[];
  labels: TourLabels;
  /** The tour is over: the caller unmounts it (the focus then returns to where it was before the tour). */
  onEnd: (reason: TourEndReason) => void;
  /** Before a step is shown, e.g. to navigate to its page; the target is looked for once this settles. */
  onStep?: (step: TourStep, index: number) => void | Promise<void>;
  /**
   * Where the focus goes at the end when the element focused before the tour is gone (another page) or hidden; asked
   * again when the element the focus went to is replaced right after the end (a page that was still loading, #482).
   */
  returnFocus?: () => HTMLElement | null | undefined;
  /** How long a step waits for its target to appear (its page loading) before it is skipped. */
  targetTimeoutMs?: number;
  /** How long a shown step waits for its target to come back after it left the page (a remount); then the tour ends. */
  detachGraceMs?: number;
  /** Viewport width below which the bubble is docked to the bottom of the screen. */
  dockBelow?: number;
}

/** Marks the target of the current step; Tour.module.css draws the highlight from it. */
export const ACTIVE_ATTRIBUTE = 'data-tour-active';

const prefersReducedMotion = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

type FullscreenDocument = Document & { webkitFullscreenElement?: Element | null };

/**
 * Where the bubble is rendered: the element in fullscreen (the 3D stage hides the rest of the page), the stage in the
 * viewer's CSS fullscreen fallback (the rest of the page is inert), otherwise the body.
 */
function portalContainer(): Element {
  const doc = document as FullscreenDocument;
  return (
    doc.fullscreenElement ??
    doc.webkitFullscreenElement ??
    document.querySelector('[data-fullscreen-root][data-fullscreen="fallback"]') ??
    document.body
  );
}

function usePortalContainer(): Element {
  const [container, setContainer] = useState(portalContainer);
  useEffect(() => {
    const update = () => setContainer(portalContainer());
    document.addEventListener('fullscreenchange', update);
    document.addEventListener('webkitfullscreenchange', update);
    // The viewer's fallback is an attribute, not an event.
    const observer = new MutationObserver(update);
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-fullscreen'] });
    return () => {
      document.removeEventListener('fullscreenchange', update);
      document.removeEventListener('webkitfullscreenchange', update);
      observer.disconnect();
    };
  }, []);
  return container;
}

/**
 * The steps that will be skipped as far as the page tells now: a target that is in the page but hidden (the main
 * navigation and the account menu in the collapsed phone menu, #474). A target that is not in the page yet (another
 * page's) counts as shown until its step finds it missing.
 */
function hiddenTargets(steps: readonly TourStep[]): ReadonlySet<number> {
  const hidden = new Set<number>();
  steps.forEach((step, at) => {
    const name = step.target;
    if (name && document.querySelector(targetSelector(name)) && !findTarget(name)) hidden.add(at);
  });
  return hidden;
}

const withIndex = (set: ReadonlySet<number>, at: number, present: boolean): ReadonlySet<number> => {
  if (set.has(at) === present) return set;
  const next = new Set(set);
  if (present) next.add(at);
  else next.delete(at);
  return next;
};

/** The window above the shell's cookie bar (#661): what stands there covers neither the bar nor hides under it. */
function freeHeight(): number {
  const bar = parseFloat(document.documentElement.style.getPropertyValue('--mish-cookie-bar-height'));
  return window.innerHeight - (bar || 0);
}

/** The page is scrolled to its bottom, so a target cannot come any higher (#474: only then may it dock at the top). */
function scrolledToEnd(): boolean {
  // The window's scroll only: a target in a scroll container of its own (the 3D stage) never docks at the top.
  const root = document.scrollingElement ?? document.documentElement;
  return window.scrollY + window.innerHeight >= root.scrollHeight - 1;
}

/**
 * The bubble follows its target: placed below or above it (docked to the bottom of the screen on a narrow one), and
 * placed again on every scroll – of the page or of any scroll container, the 3D stage included – and resize. Never
 * closed by a scroll (a React Aria popover would be, #452 review).
 */
function useFollow(bubbleRef: React.RefObject<HTMLDivElement | null>, target: HTMLElement | null, dockBelow?: number) {
  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    if (!bubble) return undefined;
    let frame = 0;
    const place = () => {
      frame = 0;
      // A target that left the page has no box (0, 0): the bubble stays until the step follows a new one or ends.
      if (target && !target.isConnected) return;
      const box = bubble.getBoundingClientRect();
      const position = placeBubble({
        target: target?.getBoundingClientRect() ?? null,
        bubble: { width: box.width, height: box.height },
        viewport: { width: window.innerWidth, height: freeHeight() },
        scrolledToEnd: scrolledToEnd(),
        ...(dockBelow === undefined ? {} : { dockBelow }),
      });
      bubble.dataset['placement'] = position.placement;
      bubble.style.top = position.top === undefined ? '' : `${position.top}px`;
      bubble.style.left = position.left === undefined ? '' : `${position.left}px`;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    place();
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
    observer?.observe(bubble);
    if (target) observer?.observe(target);
    // The cookie strip says its height in the root's style: closing it moves nothing that the listeners above see.
    const strip = new MutationObserver(schedule);
    strip.observe(document.documentElement, { attributeFilter: ['style'] });
    return () => {
      strip.disconnect();
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
      observer?.disconnect();
    };
  }, [bubbleRef, target, dockBelow]);
}

/**
 * Guided tour (#456): one step at a time, each a non-modal dialog next to the element it explains (its `data-tour`
 * target, highlighted by an outline of its own). Další / Zpět / Ukončit; Escape ends it, also from the page; Tab may
 * leave the bubble (the page stays usable, a press outside does not close it). A step whose target does not appear
 * within `targetTimeoutMs` – or is in the page but hidden – is skipped in the direction of travel, so the tour never gets
 * stuck. The tour changes no data: "Zkusit" is only a link. The focus returns at the end to where it was before.
 */
export function Tour({
  steps,
  labels,
  onEnd,
  onStep,
  returnFocus,
  targetTimeoutMs = 5000,
  detachGraceMs = 800,
  dockBelow,
}: TourProps) {
  const [position, setPosition] = useState({ index: 0, direction: 1 as 1 | -1 });
  const [shown, setShown] = useState<{ index: number; target: HTMLElement | null } | null>(null);
  const [opener] = useState(() => document.activeElement);
  // Steps known to be skipped (#474): "Krok X z Y" counts only the others, so it has no gaps and its end comes when it
  // says. Filled at the start from the targets hidden in the page, then as steps are skipped; a step that is shown
  // after all (its target appeared) is counted again.
  const [skipped, setSkipped] = useState(() => hiddenTargets(steps));
  const bubbleRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const bodyId = useId();
  const progressId = useId();
  const container = usePortalContainer();
  const { index } = position;
  const ready = shown?.index === index;
  const step = steps[index];
  const target = ready ? shown.target : null;

  const end = useEffectEvent((reason: TourEndReason) => onEnd(reason));
  const prepare = useEffectEvent((at: number) => onStep?.(steps[at]!, at));
  const stepAt = useEffectEvent((at: number) => steps[at]);

  // The focus goes back where it was before the tour: the opener if it is still in the page (and shown), else the
  // caller's fallback; #482: through a remount of the page right after the end it follows to the fallback again.
  const restore = useEffectEvent(() => returnFocusAfterTour(opener, returnFocus));
  useEffect(() => {
    // A new tour: the focus is its now, whatever the end of an earlier one still follows.
    stopReturnFocus();
    return () => restore();
  }, []);

  // Each step: let the caller prepare it (navigate), then wait for its target; a missing target skips the step.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const run = async () => {
      await prepare(index);
      if (signal.aborted) return;
      const name = stepAt(index)?.target;
      const element = name ? await waitForTarget(name, targetTimeoutMs, signal) : null;
      if (signal.aborted) return;
      if (!name || element) {
        setShown({ index, target: element });
        setSkipped((current) => withIndex(current, index, false));
        return;
      }
      setSkipped((current) => withIndex(current, index, true));
      const next = index + position.direction;
      if (next >= steps.length) end('finished');
      else if (next < 0) setPosition({ index: index + 1, direction: 1 });
      else setPosition({ index: next, direction: position.direction });
    };
    run().catch((error: unknown) => {
      if (signal.aborted) return;
      console.error('tour step failed', error);
      end('closed');
    });
    return () => controller.abort();
  }, [index, position, steps.length, targetTimeoutMs]);

  // The target leaves the page while its step is shown. On the same page (a remount, a listing through its loading or
  // empty state) the step waits `detachGraceMs` for it to come back and follows it; otherwise it ends. On another page
  // (the user left during the step: the tour is non-modal) the tour ends at once, even when that page has a target of
  // the same name (the listings' search): it never points at a page its step is not about, nor pulls the user back.
  // Meanwhile the bubble stays where it was (useFollow does not place it at a detached target).
  useEffect(() => {
    const name = step?.target;
    if (!target || !name) return undefined;
    const page = window.location.pathname;
    const controller = new AbortController();
    const observer = new MutationObserver(() => {
      if (target.isConnected) return;
      observer.disconnect();
      if (window.location.pathname !== page) {
        end('closed');
        return;
      }
      void waitForTarget(name, detachGraceMs, controller.signal).then((again) => {
        if (controller.signal.aborted) return;
        if (again && window.location.pathname === page) setShown({ index, target: again });
        else end('closed');
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [target, step?.target, index, detachGraceMs]);

  // The target of the shown step: highlighted and scrolled into view (instantly with reduced motion). Centred, or to
  // its start when it is too tall for the bubble beside it, so its first rows stay in view above a docked bubble (#474).
  useEffect(() => {
    if (!target) return undefined;
    target.setAttribute(ACTIVE_ATTRIBUTE, '');
    const bubble = bubbleRef.current?.getBoundingClientRect();
    const block = scrollAlignment({
      target: target.getBoundingClientRect(),
      bubble: { height: bubble?.height ?? 0 },
      viewport: { height: freeHeight() },
    });
    target.scrollIntoView?.({
      block,
      inline: 'nearest',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
    return () => target.removeAttribute(ACTIVE_ATTRIBUTE);
  }, [target]);

  // A new step (or the bubble moved into a fullscreen stage) takes the focus, so a screen reader announces it.
  useEffect(() => {
    if (ready) dialogRef.current?.focus();
  }, [ready, index, container]);

  // Escape ends the tour wherever the focus is, unless a control on the page took that Escape for itself.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      end('closed');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useFollow(bubbleRef, target, dockBelow);

  const go = useCallback((direction: 1 | -1) => {
    setPosition((current) => ({ index: current.index + direction, direction }));
  }, []);
  // "Krok X z Y" without the skipped steps: X counts the shown steps up to this one, Y all but the skipped ones.
  const total = steps.length - skipped.size;
  const current = index + 1 - [...skipped].filter((at) => at < index).length;
  const last = current >= total;

  return createPortal(
    <div ref={bubbleRef} className={styles.bubble} data-placement="docked">
      <Dialog
        ref={dialogRef}
        className={styles.dialog}
        // The progress belongs to the description: announced with every step, as it is shown (#474).
        aria-describedby={ready ? `${progressId} ${bodyId}` : undefined}
        aria-busy={ready ? undefined : true}
      >
        {ready && step ? (
          <>
            <p id={progressId} className={styles.progress}>
              {labels.progress(current, total)}
            </p>
            <Heading slot="title" level={2} className={styles.title}>
              {step.title}
            </Heading>
            <p id={bodyId} className={styles.body}>
              {step.body}
            </p>
            {step.tryHref ? (
              <a
                className={styles.try}
                href={step.tryHref}
                onClick={(event: MouseEvent) => {
                  if (event.button === 0) onEnd('try');
                }}
              >
                {labels.tryIt}
              </a>
            ) : null}
            <div className={styles.actions}>
              {current > 1 ? (
                <Button variant="secondary" onPress={() => go(-1)}>
                  {labels.back}
                </Button>
              ) : null}
              <Button onPress={() => (last ? onEnd('finished') : go(1))}>{last ? labels.finish : labels.next}</Button>
              <Button variant="quiet" className={styles.close} onPress={() => onEnd('closed')}>
                {labels.close}
              </Button>
            </div>
          </>
        ) : (
          <>
            <Heading slot="title" level={2} className={styles.title}>
              {labels.loading}
            </Heading>
            <div className={styles.actions}>
              <Button variant="quiet" className={styles.close} onPress={() => onEnd('closed')}>
                {labels.close}
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </div>,
    container,
  );
}
