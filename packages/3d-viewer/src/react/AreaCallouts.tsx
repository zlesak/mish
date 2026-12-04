import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LABEL_GAP, LABEL_MARGIN, layoutCallouts, type LayoutItem } from '../scene/calloutLayout';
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

/** A label before it is measured: about its text at the small text size (the measured size replaces it at once). */
const estimate = (text: string) => ({ width: 24 + 7 * text.length, height: 28 });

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

/** Sizes of the layer, from the tokens: the gap and margin of the labels, the radius of a dot. */
const readMetrics = () => ({
  gap: tokenPx('--mish-space-2', LABEL_GAP),
  margin: tokenPx('--mish-space-2', LABEL_MARGIN),
  dot: tokenPx('--mish-space-1', 4) + tokenPx('--mish-border-width', 1),
});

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
 * Area callouts (#286): a dot on the model's surface per area, a leader line and a label with the area's name, over
 * the canvas. HTML and SVG, not three.js objects, so tokens, i18n and screen readers apply; the layer is `aria-hidden`
 * – it only repeats the area list, which stays the keyboard and screen-reader way to pick an area – and labels are not
 * in the tab order. The anchors are computed once per model and texture in the mask worker; the scene reports the
 * visible dots (on the canvas, facing the camera, not behind the model, at most 12) whenever the camera changes, and the
 * pure {@link layoutCallouts} places the labels. Only mounted when callouts are allowed and on (MOD-024).
 */
export function AreaCallouts({ controller, modelId, ready, areas, selected, onSelect }: AreaCalloutsProps) {
  const [frame, setFrame] = useState<CalloutFrame | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [sizes, setSizes] = useState<ReadonlyMap<string, { width: number; height: number }>>(() => new Map());
  const selectedKey = selected ? areaKey(selected) : null;
  const [metrics] = useState(readMetrics);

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

  const placed = useMemo(() => {
    if (!frame) return [];
    const items: LayoutItem[] = [];
    for (const point of frame.items) {
      const area = byKey.get(point.key);
      if (!area) continue;
      const size = sizes.get(sizeKey(point.key, area.label)) ?? estimate(area.label ?? '');
      items.push({ key: point.key, x: point.x, y: point.y, ...size });
    }
    return layoutCallouts(items, frame, { gap: metrics.gap, margin: metrics.margin });
  }, [frame, byKey, sizes, metrics]);

  if (!frame || !placed.length)
    return <div className={styles.callouts} aria-hidden="true" data-testid="area-callouts" />;
  return (
    <div className={styles.callouts} aria-hidden="true" data-testid="area-callouts">
      <svg
        className={styles.calloutLines}
        width={frame.width}
        height={frame.height}
        viewBox={`0 0 ${frame.width} ${frame.height}`}
      >
        {placed.map((p) => {
          const area = byKey.get(p.key)!;
          const state = {
            'data-selected': p.key === selectedKey || undefined,
            'data-hover': p.key === hover || undefined,
          };
          return (
            <g key={p.key} className={styles.calloutLine} {...state}>
              <line className={styles.calloutHalo} x1={p.anchor.x} y1={p.anchor.y} x2={p.end.x} y2={p.end.y} />
              <line className={styles.calloutStroke} x1={p.anchor.x} y1={p.anchor.y} x2={p.end.x} y2={p.end.y} />
              <circle
                className={styles.calloutDot}
                cx={p.anchor.x}
                cy={p.anchor.y}
                r={metrics.dot}
                style={{ fill: area.color }}
              />
            </g>
          );
        })}
      </svg>
      {placed.map((p) => {
        const area = byKey.get(p.key)!;
        return (
          <CalloutLabel
            key={p.key}
            id={sizeKey(p.key, area.label)}
            text={area.label ?? ''}
            areaKey={p.key}
            side={p.side}
            selected={p.key === selectedKey}
            x={p.box.x}
            y={p.box.y}
            maxWidth={p.box.width}
            onMeasure={measured}
            onClick={() => onSelect(area)}
            onHover={(on) => setHover((h) => (on ? p.key : h === p.key ? null : h))}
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
  side: 'left' | 'right';
  selected: boolean;
  x: number;
  y: number;
  maxWidth: number;
  onMeasure: (id: string, size: { width: number; height: number }) => void;
  onClick: () => void;
  onHover: (on: boolean) => void;
}

/**
 * One label. Not a button: the layer is `aria-hidden` and the labels are out of the tab order (the area list is the
 * keyboard and screen-reader way to the same choice), so a click is a pointer shortcut only. It reports its own size,
 * which the layout needs, once it is on the page.
 */
function CalloutLabel({
  id,
  text,
  areaKey: key,
  side,
  selected,
  x,
  y,
  maxWidth,
  onMeasure,
  onClick,
  onHover,
}: CalloutLabelProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    // The natural size of the text on one line: measured without the cap the layout puts on the width, so a label
    // that was once cut short can grow again when there is room (the cap is `max-inline-size`, set by the layout).
    const report = () => {
      const cap = node.style.maxInlineSize;
      node.style.maxInlineSize = 'none';
      // Rounded up: a fractional width cut down to whole pixels would put an ellipsis on a label that fits.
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
  return (
    <div
      ref={ref}
      className={styles.calloutLabel}
      data-area-key={key}
      data-side={side}
      data-selected={selected || undefined}
      style={{ transform: `translate(${x}px, ${y}px)`, maxInlineSize: `${maxWidth}px` }}
      onClick={onClick}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
    >
      {text}
    </div>
  );
}
