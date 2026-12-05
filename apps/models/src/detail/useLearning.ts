import { useCallback, useEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import type { AreaPick, ViewerArea } from '@mish/3d-viewer';
import { useLearningCollector } from '@mish/learning';

/** AN-045: one record holds at most 30 minutes. */
export const MAX_VIEW_MS = 30 * 60_000;
/** A shorter view without any gesture is a quick pass, not viewing (the same floor as a chapter's subchapter). */
export const MIN_VIEW_MS = 1_000;
/** A press that moves further than this is a drag (the viewer's own click threshold, #242). */
export const DRAG_PX = 5;
/** Wheel events closer together than this are one zoom gesture. */
export const WHEEL_GAP_MS = 300;

type Counts = { rot: number; zoom: number; tex: number };

/** `data-area` of the viewer's rotate pad (ViewerControls) and of its zoom buttons; pan, reset and focus do not count. */
const ROTATE_PAD = new Set(['up', 'down', 'left', 'right']);
const ZOOM_PAD = new Set(['zoomIn', 'zoomOut']);
/** The canvas keys of the preset views (P, B, H, Z, Shift + B, Shift + H): the model turns to that side. */
const VIEW_KEYS = new Set(['p', 'b', 'h', 'z']);

const onCanvas = (target: EventTarget | null): boolean => target instanceof HTMLCanvasElement;

/**
 * A pad button or a part of the view cube the target sits in (a face `data-axis`, any of its 26 views – face, edge
 * or corner, button or pointer-only area – `data-view`: each turns the model; #302: the cube has no arrows any more), as
 * the count it adds; anything else `null`.
 */
function controlOf(target: EventTarget | null): 'rot' | 'zoom' | null {
  if (!(target instanceof Element)) return null;
  const area = target.closest('[data-area]')?.getAttribute('data-area') ?? '';
  if (ROTATE_PAD.has(area)) return 'rot';
  if (ZOOM_PAD.has(area)) return 'zoom';
  return target.closest('[data-axis], [data-view]') !== null ? 'rot' : null;
}

/**
 * T2 of the model detail (ADR 0008 R71, R78, R81; AN-046): one `model-view` per view of the model, with its visible
 * time and only the *number* of rotations, zooms and texture switches (never a stream of camera positions), and an
 * `area-select` with the UV of each click on the texture. The gestures are read on the scene's wrapper, not inside
 * the viewer: a pointer drag on the canvas is a rotation (a pan with the right button counts as one too), a burst of
 * wheel events or a two-finger pinch a zoom, a press of the viewer's rotate or zoom buttons (`data-area` of its pad)
 * and the viewer's own keys (arrows, + and −, as its keymap in @mish/3d-viewer) count the same. A held key or button
 * is one gesture. Handlers only add to counters (INP). Nothing with `analytics.client` off, for a teacher, or in the
 * form's preview (`enabled` false).
 */
export function useModelLearning(modelId: string | null, enabled: boolean) {
  const collector = useLearningCollector();
  const active = enabled && modelId !== null ? collector : null;
  const countsRef = useRef<Counts>({ rot: 0, zoom: 0, tex: 0 });
  const pressRef = useRef<{ x: number; y: number; dragged: boolean } | null>(null);
  const pointersRef = useRef(new Set<number>());
  const lastWheelRef = useRef(-Infinity);

  useEffect(() => {
    if (active === null || modelId === null) return;
    const timer = active.timer();
    countsRef.current = { rot: 0, zoom: 0, tex: 0 };
    const emit = (): void => {
      const durationMs = Math.min(timer.take(), MAX_VIEW_MS);
      const c = countsRef.current;
      countsRef.current = { rot: 0, zoom: 0, tex: 0 };
      if (durationMs >= MIN_VIEW_MS || c.rot + c.zoom + c.tex > 0)
        active.push({ kind: 'model-view', modelId, durationMs, ...c });
    };
    const off = active.beforeFlush(emit);
    return () => {
      off();
      emit();
      timer.stop();
    };
  }, [active, modelId]);

  // Capture phase: the viewer's buttons are React Aria buttons whose press stops the event's propagation, so a bubbling
  // handler here would never see a pad or cube press. What counts is decided by the target, not by where it bubbles:
  // drags, pinches, the wheel and the canvas keymap only on the canvas (the scene also holds comboboxes and panels
  // whose arrows, wheel and drags are not model gestures), a press (pointer, Enter or Space) on the rotate/zoom pad or
  // a view-cube face counts one rotation or zoom however long it is held.
  const surface = useMemo(
    () => ({
      onPointerDownCapture(e: PointerEvent) {
        const control = controlOf(e.target);
        if (control !== null) countsRef.current[control]++;
        if (!onCanvas(e.target)) return;
        pointersRef.current.add(e.pointerId);
        if (pointersRef.current.size === 2) countsRef.current.zoom++;
        pressRef.current = { x: e.clientX, y: e.clientY, dragged: false };
      },
      onPointerMoveCapture(e: PointerEvent) {
        const p = pressRef.current;
        if (p === null || p.dragged || pointersRef.current.size !== 1) return;
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > DRAG_PX) {
          p.dragged = true;
          countsRef.current.rot++;
        }
      },
      onPointerUpCapture(e: PointerEvent) {
        pointersRef.current.delete(e.pointerId);
        pressRef.current = null;
      },
      onPointerCancelCapture(e: PointerEvent) {
        pointersRef.current.delete(e.pointerId);
        pressRef.current = null;
      },
      onWheelCapture(e: { timeStamp: number; target: EventTarget }) {
        if (!onCanvas(e.target)) return;
        if (e.timeStamp - lastWheelRef.current > WHEEL_GAP_MS) countsRef.current.zoom++;
        lastWheelRef.current = e.timeStamp;
      },
      onKeyDownCapture(e: KeyboardEvent) {
        if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
        if (onCanvas(e.target)) {
          // The canvas keymap (CameraActions): arrows turn, Shift + arrows pan, plus/minus zoom, letters pick a view.
          if (e.key.startsWith('Arrow')) {
            if (!e.shiftKey) countsRef.current.rot++;
          } else if (['+', '=', '-', '_'].includes(e.key)) countsRef.current.zoom++;
          else if (VIEW_KEYS.has(e.key.toLowerCase())) countsRef.current.rot++;
          return;
        }
        const control = e.key === 'Enter' || e.key === ' ' ? controlOf(e.target) : null;
        if (control !== null) countsRef.current[control]++;
      },
    }),
    [],
  );

  const onTexture = useCallback(() => {
    countsRef.current.tex++;
  }, []);

  /** A click on the texture (the viewer's pick carries the UV); a choice in the area list has none and is not sent. */
  const onAreaSelect = useCallback(
    (_area: ViewerArea | null, pick?: AreaPick) => {
      if (active === null || modelId === null || !pick?.uv || pick.textureId === null) return;
      active.push({ kind: 'area-select', modelId, textureId: pick.textureId, uv: pick.uv, context: 'model' });
    },
    [active, modelId],
  );

  return { surface, onTexture, onAreaSelect };
}
