// The edge between the panel at the left and the scene (#995), on every page that has the two: a separator that gives
// the panel its width, by mouse, touch, pen and keyboard, and the handle in its middle that folds the panel. It stands
// in the layout's grid between the two, in a column without width; the layout takes the width as `--side-panel` for its
// first column and keeps its own for when that is not set. Folding is the layout's, so are the texts.
import { useEffect, useLayoutEffect, useRef, type FocusEvent, type PointerEvent } from 'react';
import { browserStorage } from '@mish/auth';
import styles from './SidePanelEdge.module.css';

/** The width the person chose, in CSS pixels; one for all pages (the storage keys of the information page). */
export const SIDE_PANEL_KEY = 'mish.panel.width';

/** The least width of the panel and of the scene, in the size of the text; neither over half of the layout. */
const LEAST_PANEL_REM = 20;
const LEAST_SCENE_REM = 22;
/** What one press of an arrow adds or takes. */
const STEP_PX = 16;

/** The same limits for the stylesheet, so a smaller window or larger text needs no script. */
const column = (width: number) =>
  `clamp(min(${LEAST_PANEL_REM}rem, 50%), ${width}px, calc(100% - min(${LEAST_SCENE_REM}rem, 50%)))`;

function limits(layout: number): [number, number] {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const least = Math.min(LEAST_PANEL_REM * rem, layout / 2);
  return [least, Math.max(least, layout - Math.min(LEAST_SCENE_REM * rem, layout / 2))];
}

function stored(): number | null {
  try {
    const width = Number(browserStorage('localStorage')?.getItem(SIDE_PANEL_KEY));
    return width > 0 ? width : null;
  } catch (error) {
    console.warn('the width of the panel could not be read', error);
    return null;
  }
}

function store(width: number | null): void {
  try {
    const storage = browserStorage('localStorage');
    if (width === null) storage?.removeItem(SIDE_PANEL_KEY);
    else storage?.setItem(SIDE_PANEL_KEY, String(width));
  } catch (error) {
    // Blocked or full storage: the width holds for this page.
    console.warn('the width of the panel could not be kept', error);
  }
}

export interface SidePanelEdgeLabels {
  /** The name of the separator. */
  width: string;
  /** Its value in words, from the share of the layout in percent. */
  value: (percent: number) => string;
  fold: string;
  unfold: string;
}

export interface SidePanelEdgeProps {
  labels: SidePanelEdgeLabels;
  folded: boolean;
  /** Without it there is nothing to fold, only the width. */
  onFold?: ((folded: boolean) => void) | undefined;
  onFocus?: (event: FocusEvent) => void;
  onBlur?: (event: FocusEvent) => void;
}

export function SidePanelEdge({ labels, folded, onFold, onFocus, onBlur }: SidePanelEdgeProps) {
  const ref = useRef<HTMLDivElement>(null);
  const separatorRef = useRef<HTMLDivElement>(null);
  /** Where in the separator the pointer took it, and the width it has been dragged to. */
  const dragRef = useRef<{ pointer: number; grip: number; width: number | null } | null>(null);

  /** The panel as it is laid out now: it ends where the edge stands. */
  const measure = () => {
    const edge = ref.current;
    const layout = edge?.parentElement?.getBoundingClientRect();
    if (!edge || !layout) return null;
    return { left: layout.left, layout: layout.width, panel: edge.getBoundingClientRect().left - layout.left };
  };

  // Written to the element itself: it follows the pointer and the window without a render.
  const report = () => {
    const separator = separatorRef.current;
    const size = measure();
    if (!separator || !size?.layout) return;
    const share = (px: number) => Math.round((px / size.layout) * 100);
    const [least, most] = limits(size.layout);
    const now = share(size.panel);
    separator.setAttribute('aria-valuemin', String(share(least)));
    separator.setAttribute('aria-valuemax', String(share(most)));
    separator.setAttribute('aria-valuenow', String(now));
    separator.setAttribute('aria-valuetext', labels.value(now));
  };

  const apply = (width: number | null) => {
    const style = ref.current?.parentElement?.style;
    if (width === null) style?.removeProperty('--side-panel');
    else style?.setProperty('--side-panel', column(width));
  };

  /** A width asked for, within the limits. */
  const set = (wanted: number) => {
    const size = measure();
    if (!size) return null;
    const [least, most] = limits(size.layout);
    const width = Math.round(Math.min(most, Math.max(least, wanted)));
    apply(width);
    report();
    return width;
  };

  // Before the first paint: the panel does not jump to the chosen width. The layout keeps no width of an edge that went.
  useLayoutEffect(() => {
    apply(stored());
    return () => apply(null);
  }, []);
  // The value follows the window, the text size and the folding.
  useLayoutEffect(report);
  const reportRef = useRef(report);
  useEffect(() => {
    reportRef.current = report;
  });
  useEffect(() => {
    const layout = ref.current?.parentElement;
    if (!layout || typeof ResizeObserver === 'undefined') return undefined;
    let frame = 0;
    // Nothing is rendered in the report of an observer (a "ResizeObserver loop").
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => reportRef.current());
    });
    observer.observe(layout);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  const drop = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    ref.current?.removeAttribute('data-dragging');
    if (drag && drag.width !== null) store(drag.width);
  };

  return (
    <div
      ref={ref}
      className={styles.edge}
      data-side-panel-edge=""
      data-folded={folded ? '' : undefined}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      {folded ? null : (
        <div
          ref={separatorRef}
          role="separator"
          aria-orientation="vertical"
          aria-label={labels.width}
          tabIndex={0}
          className={styles.separator}
          onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
            const edge = ref.current;
            if (event.button !== 0 || !edge) return;
            // No selection of the text under the pointer; the keyboard comes here all the same.
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture?.(event.pointerId);
            const grip = event.clientX - edge.getBoundingClientRect().left;
            dragRef.current = { pointer: event.pointerId, grip, width: null };
            edge.setAttribute('data-dragging', '');
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            const size = measure();
            if (!drag || drag.pointer !== event.pointerId || !size) return;
            const wanted = event.clientX - drag.grip - size.left;
            // A press that does not move chooses nothing (the double click is two of them).
            if (drag.width === null && Math.abs(wanted - size.panel) < 1) return;
            drag.width = set(wanted);
          }}
          onPointerUp={drop}
          onPointerCancel={drop}
          onLostPointerCapture={drop}
          onDoubleClick={() => {
            apply(null);
            store(null);
            report();
          }}
          onKeyDown={(event) => {
            const size = measure();
            if (!size || event.altKey || event.ctrlKey || event.metaKey) return;
            const wanted = {
              ArrowLeft: size.panel - STEP_PX,
              ArrowRight: size.panel + STEP_PX,
              Home: 0,
              End: size.layout,
            }[event.key];
            if (wanted === undefined) return;
            event.preventDefault();
            const width = set(wanted);
            if (width !== null) store(width);
          }}
        />
      )}
      {onFold ? (
        <button
          type="button"
          className={styles.handle}
          aria-label={folded ? labels.unfold : labels.fold}
          aria-expanded={!folded}
          onClick={() => onFold(!folded)}
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
            <path d={folded ? 'M6 3l5 5-5 5' : 'M10 3L5 8l5 5'} fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
        </button>
      ) : null}
    </div>
  );
}
