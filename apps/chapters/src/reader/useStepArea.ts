import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { ModelViewerHandle, ViewerArea } from '@mish/3d-viewer';
import { shownAreaColor, type ColoredAreaModel } from './areaColor';
import type { ReadingStep } from './steps';

type Selected = Pick<ViewerArea, 'textureId' | 'color'>;

/**
 * CH-053 (#615): what the model shows when a step opens – its main area, else the first area its text links to, else
 * the whole model – once the viewer has the model's areas; the same for the reader and the student preview. What the
 * reader chose on a step during this visit is shown there again. It only moves the viewer: nothing is collected as an
 * area the reader selected (that is a pick on the model, in the model detail and the quiz player).
 *
 * @returns `onAreaSelect` for the viewer, which tells the reader's choices from the drop of a selection
 */
export function useStepArea({
  step,
  models,
  shown,
  viewerRef,
}: {
  step: ReadingStep;
  models: readonly ColoredAreaModel[] | undefined;
  /** The areas the viewer reported, and of which model. */
  shown: { modelId: string; areas: readonly ViewerArea[] };
  viewerRef: RefObject<ModelViewerHandle | null>;
}) {
  const key = step.id ?? '';
  /** The reader's choice per step: an area, or `null` for one they cleared. */
  const choicesRef = useRef(new Map<string, Selected | null>());
  const selectionRef = useRef<{ modelId: string; area: Selected } | null>(null);
  /**
   * An area moved the camera (the app's or a link's) since it was last in the default view: a count of those moves, 0
   * when in it. A switch of the model keeps the direction, so it holds for every model, and also when the selection is
   * cleared.
   */
  const flownRef = useRef(0);
  /** The step on screen is decided: the app does not move its model any more. */
  const decidedRef = useRef(false);
  const byAppRef = useRef(false);
  useLayoutEffect(() => {
    decidedRef.current = false;
  }, [key]);

  useEffect(() => {
    const viewer = viewerRef.current;
    const { modelId } = step;
    if (decidedRef.current || !viewer || !modelId || shown.modelId !== modelId) return;
    decidedRef.current = true;
    const choice = choicesRef.current.get(key);
    const first = step.areas.flatMap((area) => {
      const color = shownAreaColor(models, { modelId, areas: shown.areas }, area);
      return color === null ? [] : [{ textureId: area.textureId, color }];
    })[0];
    const target = choice === undefined ? first : choice;
    const before = selectionRef.current?.modelId === modelId ? selectionRef.current.area : null;
    byAppRef.current = true;
    if (target) {
      viewer.highlightArea(modelId, target.textureId, target.color);
      // The viewer does not fly to the area it already has selected: asked for it.
      if (before?.textureId === target.textureId && before.color.toLowerCase() === target.color.toLowerCase())
        void viewer.focusSelectedArea?.();
    } else if (flownRef.current) {
      const flown = flownRef.current;
      // Not shown (the model failed to load): asked again by the next step without an area.
      void Promise.resolve(viewer.showWholeModel?.()).then((done) => {
        if (done && flownRef.current === flown) flownRef.current = 0;
      });
    }
    byAppRef.current = false;
  }, [key, step, models, shown, viewerRef]);

  return useCallback(
    (area: ViewerArea | null) => {
      const before = selectionRef.current;
      selectionRef.current = area && step.modelId ? { modelId: step.modelId, area } : null;
      if (area) flownRef.current += 1;
      if (byAppRef.current) return;
      // The viewer drops its selection when the model changes: not the reader's doing.
      if (!area && before?.modelId !== step.modelId) return;
      choicesRef.current.set(key, area);
    },
    [key, step.modelId],
  );
}
