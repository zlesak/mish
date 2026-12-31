import { useEffect, useImperativeHandle, type Ref } from 'react';
import type { ViewerController } from '../scene/ViewerController';
import { visibleAreas, type AreaLabels, type ViewerArea } from './areas';
import { resolveArea, type useSceneSelection } from './useAreaSelection';
import type { ModelViewerHandle } from './viewerProps';

/** What the host can ask of the scene, and a highlight that waits for its model. */
export function useViewerHandle(
  ref: Ref<ModelViewerHandle> | undefined,
  {
    activeModelId,
    areas,
    areaLabels,
    highlight,
  }: {
    activeModelId: string | null;
    areas: readonly ViewerArea[];
    areaLabels: AreaLabels;
    highlight: ViewerArea | null | undefined;
  },
  { selectArea, pendingRef }: Pick<ReturnType<typeof useSceneSelection>, 'selectArea' | 'pendingRef'>,
  controller: ViewerController | null,
) {
  useImperativeHandle(
    ref,
    () => ({
      highlightArea(modelId, textureId, color) {
        if (modelId !== activeModelId) {
          pendingRef.current = { modelId, textureId, color };
          return false;
        }
        const area = resolveArea(visibleAreas(areas, areaLabels), { modelId, textureId, color });
        if (!area) return false;
        // #1001: the term of the area already chosen brings the camera back to it.
        if (area.textureId === highlight?.textureId && area.color === highlight.color)
          void controller?.focusSelectedArea();
        selectArea(area);
        return true;
      },
      focusSelectedArea: () => controller?.focusSelectedArea() ?? Promise.resolve(false),
      takePicture: (options) => controller?.takePicture(options) ?? Promise.resolve({ error: 'no-model' as const }),
      showView: (view) => void controller?.showView(view),
      showWholeModel() {
        selectArea(null);
        void controller?.viewDefault();
      },
    }),
    [activeModelId, areas, areaLabels, highlight, selectArea, pendingRef, controller],
  );

  // The host made the model of a waiting highlight active: apply it now.
  useEffect(() => {
    const pending = pendingRef.current;
    if (!pending || pending.modelId !== activeModelId) return;
    pendingRef.current = null;
    const area = resolveArea(visibleAreas(areas, areaLabels), pending);
    if (area) selectArea(area);
  }, [activeModelId, areas, areaLabels, selectArea, pendingRef]);
}
