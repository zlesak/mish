// The edge between the panel at the left and the scene (#995), on every page that has the two: a separator that gives
// the panel its width, by mouse, touch, pen and keyboard, and the handle bulging from it that folds the panel and
// drags the edge too. It stands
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
/** How far the pointer goes on the handle before the press is a drag and no click. */
const HANDLE_SLOP_PX = 5;

/** What a viewer of a model and a reader's scene put over the scene; the handle keeps off them. */
const CONTROLS = '[data-callout-obstacle], [data-panel-content], h2';
const CLEAR_PX = 4;
/** The share of the handle's height, from its middle, that bulges as far as the controls begin; its ends run flat. */
const BULGE_SHARE = 0.37;
/** The outline of the handle's bulge, in its view box. */
const BULGE = 'M0 0C0 22 44 25 44 55S0 88 0 110';

/**
 * Where the middle of the handle goes, from the top of an edge `height` high: its middle, or the nearest place where the
 * handle (`half` above and below) meets no control (`busy`, from and to). With no such place, the foot.
 */
export function handlePlace(height: number, half: number, busy: [number, number][]): number {
  const taken = busy.map(([from, to]) => [from - half - CLEAR_PX, to + half + CLEAR_PX] as const);
  const free = (y: number) => y >= half && y <= height - half && !taken.some(([from, to]) => y > from && y < to);
  const places = [height / 2, ...taken.flat()].filter(free);
  places.sort((a, b) => Math.abs(a - height / 2) - Math.abs(b - height / 2));
  return places[0] ?? height - half;
}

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
  const handleRef = useRef<HTMLButtonElement>(null);
  /** The pointer that drags, where it took the edge, the width before it and the one it has been dragged to. */
  const dragRef = useRef<{
    pointer: number;
    grip: number;
    start: number;
    before: string;
    width: number | null;
    /** The drag unfolded the panel. */
    opened: boolean;
  } | null>(null);
  /** The last press on the handle became a drag: the click that may follow it folds nothing. */
  const draggedRef = useRef(false);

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

  /**
   * The handle stands in the middle of the part of the edge in sight, above the bars at the foot of the window. The scene
   * is the edge's next neighbour; a control near its left side moves the handle up or down.
   */
  const place = () => {
    const handle = handleRef.current;
    const edge = ref.current?.getBoundingClientRect();
    if (!handle || !edge?.height) return;
    const reach = edge.left + handle.offsetWidth + CLEAR_PX;
    const busy = [...(ref.current?.nextElementSibling?.querySelectorAll(CONTROLS) ?? [])]
      .map((control) => control.getBoundingClientRect())
      .filter((box) => box.width && box.height && box.left < reach && box.right > edge.left)
      .map((box): [number, number] => [box.top - edge.top, box.bottom - edge.top]);
    const { style } = document.documentElement;
    const bars = ['--mish-cookie-bar-height', '--mish-save-bar-height']
      .map((name) => parseFloat(style.getPropertyValue(name)) || 0)
      .reduce((a, b) => a + b);
    const from = Math.max(0, -edge.top);
    const to = Math.min(edge.height, window.innerHeight - bars - edge.top);
    const half = handle.offsetHeight * BULGE_SHARE;
    const inSight = busy.map(([a, b]): [number, number] => [a - from, b - from]);
    // Never off the edge itself, however little of it is in sight.
    const at = Math.min(Math.max(from + handlePlace(to - from, half, inSight), half), edge.height - half);
    handle.style.insetBlockStart = at === edge.height / 2 ? '' : `${at}px`;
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
  useLayoutEffect(() => {
    report();
    place();
  });
  const followRef = useRef({ report, place });
  useEffect(() => {
    followRef.current = { report, place };
  });
  useEffect(() => {
    const layout = ref.current?.parentElement;
    const scene = ref.current?.nextElementSibling;
    if (!layout) return undefined;
    let frame = 0;
    // Nothing is rendered in the report of an observer (a "ResizeObserver loop").
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        followRef.current.report();
        followRef.current.place();
      });
    };
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    resize?.observe(layout);
    if (scene) resize?.observe(scene);
    // The part of the edge in sight changes as the page scrolls.
    window.addEventListener('scroll', later, { passive: true, capture: true });
    // The viewer comes later than the page, and its panels open, close and filter.
    const controls = new MutationObserver(later);
    if (scene) controls.observe(scene, { subtree: true, childList: true, attributeFilter: ['hidden'] });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', later, true);
      resize?.disconnect();
      controls.disconnect();
    };
  }, []);

  const drop = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    ref.current?.removeAttribute('data-dragging');
    if (drag && drag.width !== null) store(drag.width);
  };
  /** Another pointer neither ends nor takes over a drag. */
  const release = (event: PointerEvent) => {
    if (dragRef.current?.pointer === event.pointerId) drop();
  };
  const cancel = () => {
    const drag = dragRef.current;
    const style = ref.current?.parentElement?.style;
    if (!drag || !style) return;
    if (drag.before) style.setProperty('--side-panel', drag.before);
    else style.removeProperty('--side-panel');
    drag.width = null;
    drop();
    report();
    if (drag.opened) onFold?.(true);
  };
  // A pointer leaves the keyboard where it was, so Escape is heard from anywhere.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !dragRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  /** By the separator or the handle. */
  const take = (event: PointerEvent<HTMLElement>) => {
    const edge = ref.current;
    if (event.button !== 0 || !edge || dragRef.current) return;
    // No selection of the text under the pointer; the keyboard comes here all the same.
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    // A browser may ring a focus given by script: none after a mouse or a finger, until a key or the keyboard leaves.
    edge.setAttribute('data-quiet', '');
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const grip = event.clientX - edge.getBoundingClientRect().left;
    const before = edge.parentElement?.style.getPropertyValue('--side-panel') ?? '';
    dragRef.current = {
      pointer: event.pointerId,
      grip,
      start: event.clientX,
      before,
      width: null,
      opened: false,
    };
    edge.setAttribute('data-dragging', '');
  };
  /** `slop` is how far the pointer may go on the handle and still click. */
  const move = (event: PointerEvent, slop?: number) => {
    const drag = dragRef.current;
    const size = measure();
    if (!drag || drag.pointer !== event.pointerId || !size) return;
    const wanted = event.clientX - drag.grip - size.left;
    if (drag.width === null) {
      if (slop === undefined) {
        // A press that does not move chooses nothing (the double click is two of them).
        if (Math.abs(wanted - size.panel) < 1) return;
      } else {
        const gone = event.clientX - drag.start;
        // A folded panel is only dragged out.
        if ((folded ? gone : Math.abs(gone)) <= slop) return;
        draggedRef.current = true;
        if (folded) {
          drag.opened = true;
          onFold?.(false);
        }
      }
    }
    drag.width = set(wanted);
  };
  // The separator goes with a folded panel, and no release comes from it.
  useEffect(() => {
    if (folded) drop();
  }, [folded]);

  return (
    <div
      ref={ref}
      className={styles.edge}
      data-side-panel-edge=""
      data-folded={folded ? '' : undefined}
      onFocus={onFocus}
      onBlur={(event) => {
        event.currentTarget.removeAttribute('data-quiet');
        onBlur?.(event);
      }}
      onKeyDownCapture={(event) => event.currentTarget.removeAttribute('data-quiet')}
    >
      {folded ? null : (
        <div
          ref={separatorRef}
          role="separator"
          aria-orientation="vertical"
          aria-label={labels.width}
          tabIndex={0}
          className={styles.separator}
          onPointerDown={take}
          onPointerMove={(event) => move(event)}
          onPointerUp={release}
          onPointerCancel={release}
          onLostPointerCapture={release}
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
          ref={handleRef}
          className={styles.handle}
          aria-label={folded ? labels.unfold : labels.fold}
          aria-expanded={!folded}
          onPointerDown={(event) => {
            draggedRef.current = false;
            take(event);
          }}
          onPointerMove={(event) => move(event, HANDLE_SLOP_PX)}
          onPointerUp={release}
          onPointerCancel={release}
          onLostPointerCapture={release}
          onClick={(event) => {
            // A click by the keyboard or a screen reader has no count of presses.
            if (draggedRef.current && event.detail > 0) return;
            onFold(!folded);
          }}
        >
          <svg aria-hidden="true" className={styles.bulge} viewBox="0 0 44 110" preserveAspectRatio="none">
            {/* The focus ring's line towards the scene: the fill of the bulge over it hides its inner half. */}
            <path className={styles.halo} d={BULGE} vectorEffect="non-scaling-stroke" />
            <path d={BULGE} vectorEffect="non-scaling-stroke" />
          </svg>
          <svg aria-hidden="true" className={styles.arrow} viewBox="0 0 16 16" width="16" height="16">
            <path d={folded ? 'M6 3l5 5-5 5' : 'M10 3L5 8l5 5'} fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
        </button>
      ) : null}
    </div>
  );
}
