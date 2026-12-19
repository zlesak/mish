import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { StageCallout } from '@mish/ui/stage-callout';
// Only types and the default sizes: the layout itself comes with each frame from the callouts' on-demand chunk (#454).
import type { LayoutBox, LayoutItem, PlacedCallout } from '../scene/calloutLayout';
import { CALLOUT_REACH, LABEL_GAP, LABEL_MARGIN } from '../scene/calloutMetrics';
import type { CalloutFrame } from '../scene/CalloutTracker';
import type { ViewerController } from '../scene/ViewerController';
import { areaKey, type ViewerArea } from './areas';
import styles from './ModelViewer.module.css';

/** Key of the remembered choice (#286, MOD-024): `'1'` on, `'0'` off; absent or unreadable = off. */
export const CALLOUTS_STORAGE_KEY = 'mish.viewer.callouts';

/** The remembered choice; without storage (private window, blocked) the default, off. */
export function readCalloutsPreference(): boolean {
  try {
    return window.localStorage.getItem(CALLOUTS_STORAGE_KEY) === '1';
  } catch (error) {
    console.warn('@mish/3d-viewer: the callouts choice cannot be read, callouts stay off', error);
    return false;
  }
}

export function writeCalloutsPreference(on: boolean): void {
  try {
    window.localStorage.setItem(CALLOUTS_STORAGE_KEY, on ? '1' : '0');
  } catch (error) {
    // No storage: the choice holds for this visit only.
    console.warn('@mish/3d-viewer: the callouts choice cannot be stored', error);
  }
}

/**
 * Callouts are for the model's detail and the chapter reader only (MOD-024). A quiz names its areas by letters
 * (`areaLabels: 'letters'`) or draws the question's own texture (`highlightOn: 'shown'`): there a label would give the
 * answer away, so neither the host's `areaCallouts` nor the remembered choice can turn them on.
 */
export const calloutsAllowed = (props: {
  areaCallouts?: boolean;
  areaLabels?: 'names' | 'letters';
  highlightOn?: 'main' | 'shown';
}): boolean => props.areaCallouts === true && props.areaLabels !== 'letters' && props.highlightOn !== 'shown';

/** A chip before it is measured: about its text at the small text size (the measured size replaces it at once). */
const estimate = (text: string) => ({ width: 26 + 7 * text.length, height: 26 });

/** A design token holding a length (`8px`, or `0.5rem`) in CSS pixels; `fallback` where the token is not defined. */
export function tokenPx(name: string, fallback: number): number {
  try {
    const root = document.documentElement;
    const value = getComputedStyle(root).getPropertyValue(name).trim();
    const number = Number.parseFloat(value);
    if (!Number.isFinite(number)) return fallback;
    return value.endsWith('rem') ? number * (Number.parseFloat(getComputedStyle(root).fontSize) || 16) : number;
  } catch {
    return fallback;
  }
}

/** Sizes of the layer, from the tokens: the gap and margin of the chips, the length of the line to a chip. */
const readMetrics = () => ({
  gap: tokenPx('--mish-space-2', LABEL_GAP),
  margin: tokenPx('--mish-space-2', LABEL_MARGIN),
  reach: tokenPx('--mish-space-8', CALLOUT_REACH),
});

/** The stage's chrome over the canvas that the chips keep clear of (#451): the rail's parts, the view cube, the panel. */
export const CALLOUT_OBSTACLE = '[data-callout-obstacle]';

const sameBoxes = (a: readonly LayoutBox[], b: readonly LayoutBox[]) =>
  a.length === b.length &&
  a.every((box, i) => {
    const other = b[i]!;
    return box.x === other.x && box.y === other.y && box.width === other.width && box.height === other.height;
  });

/**
 * The boxes of the stage's chrome ({@link CALLOUT_OBSTACLE}) in the pixels of the callout layer, which covers the
 * canvas exactly (the same grid cell), so they are in the frame's own coordinates. Measured again when the layer or a
 * piece of the chrome changes size (a panel opens or folds, the stage is resized, fullscreen) or a piece comes or goes;
 * not on every camera frame. A piece not shown (no size) is left out; outside the canvas it simply meets no chip.
 */
function useChromeBoxes(layer: HTMLElement | null): readonly LayoutBox[] {
  const [boxes, setBoxes] = useState<readonly LayoutBox[]>([]);
  useEffect(() => {
    const stage = layer?.parentElement;
    if (!layer || !stage) return undefined;
    let observed: Element[] = [];
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure());
    function measure() {
      const origin = layer!.getBoundingClientRect();
      const elements = [...stage!.querySelectorAll(CALLOUT_OBSTACLE)];
      const next = elements
        .map((element) => {
          const box = element.getBoundingClientRect();
          return { x: box.left - origin.left, y: box.top - origin.top, width: box.width, height: box.height };
        })
        .filter((box) => box.width > 0 && box.height > 0);
      setBoxes((previous) => (sameBoxes(previous, next) ? previous : next));
      if (resize && (elements.length !== observed.length || elements.some((element, i) => element !== observed[i]))) {
        resize.disconnect();
        resize.observe(layer!);
        for (const element of elements) resize.observe(element);
        observed = elements;
      }
    }
    measure();
    // A piece mounted or shown later (the comboboxes once the lists are there, the appearance panel opened); the
    // layer's own chips change on every frame and are no reason to measure.
    const mutations =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver((records) => {
            if (records.some((record) => !layer.contains(record.target))) measure();
          });
    mutations?.observe(stage, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['hidden', 'data-open'],
    });
    return () => {
      resize?.disconnect();
      mutations?.disconnect();
    };
  }, [layer]);
  return boxes;
}

export interface AreaCalloutsProps {
  controller: ViewerController | null;
  modelId: string | null;
  /** The model is on screen (its meshes and textures are there to anchor the areas on). */
  ready: boolean;
  /** The areas that have a callout: named, of the shown texture(s). */
  areas: readonly ViewerArea[];
  selected: ViewerArea | null;
  /** A click on a label selects the area exactly as the area list does. */
  onSelect: (area: ViewerArea) => void;
}

/**
 * Area callouts (#286, #302): per area a point on the model's surface, a short vertical line and a dark chip with the
 * area's name right at its end, above or below the point – the look of the landing page's stage (the shared
 * {@link StageCallout}) – over the canvas. HTML, not three.js objects, so tokens, i18n and screen readers apply; the
 * layer is `aria-hidden` – it only repeats the area list, which stays the keyboard and screen-reader way to pick an
 * area – and chips are not in the tab order. The point has the area's colour. The anchors are computed once per model
 * and texture in the mask worker; the scene reports the visible points (on the canvas, facing the camera, not behind the
 * model, at most 12; at rest each in the middle of its area's visible part, #453) whenever the camera changes, and the
 * pure {@link layoutCallouts} places the chips. Only mounted when callouts are allowed and on (MOD-024).
 */
export function AreaCallouts({ controller, modelId, ready, areas, selected, onSelect }: AreaCalloutsProps) {
  const [frame, setFrame] = useState<CalloutFrame | null>(null);
  const [sizes, setSizes] = useState<ReadonlyMap<string, { width: number; height: number }>>(() => new Map());
  const selectedKey = selected ? areaKey(selected) : null;
  const [metrics] = useState(readMetrics);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const obstacles = useChromeBoxes(layer);

  const byKey = useMemo(() => new Map(areas.map((area) => [areaKey(area), area])), [areas]);
  // The effect below restarts when the set of areas changes, not for a new array of the same ones.
  const signature = useMemo(() => areas.map((area) => `${areaKey(area)}=${area.label ?? ''}`).join('\n'), [areas]);
  const areasRef = useRef(areas);
  useEffect(() => {
    areasRef.current = areas;
  });

  // Anchors of the shown areas, then tracking; another texture or model, or leaving, cancels the running computation.
  useEffect(() => {
    if (!controller || !modelId || !ready) return undefined;
    const current = areasRef.current;
    if (!current.length) return undefined;
    const abort = new AbortController();
    const byTexture = new Map<string, { key: string; color: string }[]>();
    for (const area of current) {
      const list = byTexture.get(area.textureId) ?? [];
      list.push({ key: areaKey(area), color: area.color });
      byTexture.set(area.textureId, list);
    }
    Promise.all(
      [...byTexture].map(([textureId, list]) => controller.computeAreaAnchors(modelId, textureId, list, abort.signal)),
    )
      .then((results) => {
        if (abort.signal.aborted) return;
        controller.setCallouts(
          modelId,
          results.flatMap((anchors) => anchors ?? []),
          setFrame,
        );
      })
      .catch((error: unknown) => {
        // The anchors are an extra: a failure leaves the model without callouts, never without the model.
        if (!abort.signal.aborted) console.warn('@mish/3d-viewer: the area callouts failed', error);
      });
    return () => {
      abort.abort();
      controller.clearCallouts();
      setFrame(null);
    };
  }, [controller, modelId, ready, signature]);

  useEffect(() => {
    controller?.setCalloutSelected(selectedKey);
  }, [controller, selectedKey]);

  // A label's size does not depend on where it is: reported once by each label (and again if its text changes).
  const measured = useCallback(
    (key: string, size: { width: number; height: number }) =>
      setSizes((previous) => {
        const known = previous.get(key);
        return known?.width === size.width && known.height === size.height
          ? previous
          : new Map(previous).set(key, size);
      }),
    [],
  );

  // What the layout answered a frame ago (a plain memory of the layout, not something the page shows).
  const [lastPlaced] = useState(() => new Map<string, PlacedCallout>());
  // Writing `lastPlaced` inside the memo is deliberate: it has no setter and the write is idempotent (the same frame gives
  // the same answer), so StrictMode's second run changes nothing.
  const placed = useMemo(() => {
    if (!frame?.layout) {
      lastPlaced.clear();
      return [];
    }
    const items: LayoutItem[] = [];
    for (const point of frame.items) {
      const area = byKey.get(point.key);
      if (!area) continue;
      const size = sizes.get(sizeKey(point.key, area.label)) ?? estimate(area.label ?? '');
      items.push({ key: point.key, x: point.x, y: point.y, ...size });
    }
    // Each chip tries the side and lift it had a frame ago first, so it does not jump while the model turns (MOD-025);
    // at rest it goes outside the model's outline where it fits, while the camera moves it follows its dot (#454).
    const result = frame.layout(items, frame, {
      gap: metrics.gap,
      margin: metrics.margin,
      reach: metrics.reach,
      previous: new Map(lastPlaced),
      obstacles,
      outline: frame.outline,
    });
    lastPlaced.clear();
    for (const p of result) lastPlaced.set(p.key, p);
    return result;
  }, [frame, byKey, sizes, metrics, lastPlaced, obstacles]);

  // `data-settled`: the dots are those of an area-ID pass of the view on screen (#453) – for tests and diagnosis.
  const settled = frame?.settled ? 'true' : 'false';
  if (!frame || !placed.length)
    return (
      <div
        ref={setLayer}
        className={styles.callouts}
        aria-hidden="true"
        data-testid="area-callouts"
        data-settled={settled}
      />
    );
  return (
    <div
      ref={setLayer}
      className={styles.callouts}
      aria-hidden="true"
      data-testid="area-callouts"
      data-settled={settled}
    >
      {/* #454: the straight slanted lines of the labels outside the model, under the dots and chips. */}
      {placed.some((p) => p.outside) && (
        <svg className={styles.leaders}>
          {placed.map(
            (p) =>
              p.outside && (
                <line
                  key={p.key}
                  data-leader={p.key}
                  data-selected={p.key === selectedKey || undefined}
                  x1={p.anchor.x}
                  y1={p.anchor.y}
                  x2={p.end.x}
                  y2={p.end.y}
                />
              ),
          )}
        </svg>
      )}
      {placed.map((p) => {
        const area = byKey.get(p.key)!;
        return (
          <CalloutLabel
            key={p.key}
            id={sizeKey(p.key, area.label)}
            text={area.label ?? ''}
            areaKey={p.key}
            color={area.color}
            placed={p}
            selected={p.key === selectedKey}
            onMeasure={measured}
            onClick={() => onSelect(area)}
          />
        );
      })}
    </div>
  );
}

const sizeKey = (key: string, label: string | undefined) => `${key}\n${label ?? ''}`;

interface CalloutLabelProps {
  /** Key of its measured size: the area and its text. */
  id: string;
  text: string;
  areaKey: string;
  /** The area's colour: the colour of its point. */
  color: string;
  placed: PlacedCallout;
  selected: boolean;
  onMeasure: (id: string, size: { width: number; height: number }) => void;
  onClick: () => void;
}

/**
 * One callout. Not a button: the layer is `aria-hidden` and the chips are out of the tab order (the area list is the
 * keyboard and screen-reader way to the same choice), so a click is a pointer shortcut only. The chip measures itself
 * (its size is what the layout needs) once it is on the page; the layout's answer is where the point is, how long its
 * line is and how far the chip is shifted into the canvas.
 */
function CalloutLabel({ id, text, areaKey: key, color, placed, selected, onMeasure, onClick }: CalloutLabelProps) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    // The natural size of the text on one line: measured without the cap the layout puts on the width, so a chip that
    // was once cut short can grow again when there is room (the cap is `max-inline-size`, set by the layout).
    const report = () => {
      const cap = node.style.maxInlineSize;
      node.style.maxInlineSize = 'none';
      // Rounded up: a fractional width cut down to whole pixels would put an ellipsis on a chip that fits.
      const box = node.getBoundingClientRect();
      const width = Math.ceil(box.width);
      const height = Math.ceil(box.height);
      node.style.maxInlineSize = cap;
      if (width && height) onMeasure(id, { width, height });
    };
    report();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(report);
    observer.observe(node);
    return () => observer.disconnect();
  }, [id, onMeasure]);
  // #454: a chip outside the model has no vertical line (`line={false}`; the layer draws its slanted one). With a line of no length the
  // chip's corner on the side of its line's end is at the point; it is moved from there to its box, so the line ends
  // on its edge even before the chip is measured (a box from the estimated size).
  const outside = placed.outside;
  const corner = outside && {
    x: (placed.side === 'left' ? placed.box.x + placed.box.width : placed.box.x) - placed.anchor.x,
    y: (placed.lift === 'up' ? placed.box.y + placed.box.height : placed.box.y) - placed.anchor.y,
  };
  const style = {
    transform: `translate(${placed.anchor.x}px, ${placed.anchor.y}px)`,
    '--callout': corner ? '0px' : `${placed.line}px`,
    '--callout-dot': color,
    '--callout-halo': 'var(--mish-color-stage-strong)',
  } as CSSProperties;
  return (
    <StageCallout
      className={styles.calloutAnchor}
      text={text}
      side={placed.side}
      lift={placed.lift}
      line={!corner}
      visible
      interactive
      selected={selected}
      chipRef={ref}
      chipStyle={{
        maxInlineSize: `${placed.box.width}px`,
        transform: corner ? `translate(${corner.x}px, ${corner.y}px)` : `translateX(${placed.shift}px)`,
      }}
      data-area-key={key}
      data-outside={outside}
      style={style}
      onClick={onClick}
    />
  );
}
