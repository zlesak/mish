import { useCallback, useState } from 'react';
import type { ViewerArea } from '@mish/3d-viewer';
import type { AreaRef } from '@mish/content';
import { shownAreaColor, type ColoredAreaModel } from './areaColor';

/**
 * Which area link of the text is the one the scene has selected (#613). `onViewerSelect` is the viewer's
 * `onAreaSelect` and passes on to `next`.
 */
export function useAreaMarks(
  models: readonly ColoredAreaModel[] | undefined,
  modelId: string | null,
  areas: readonly ViewerArea[],
  next: (area: ViewerArea | null) => void,
) {
  const [chosen, setChosen] = useState<{ modelId: string | null; area: ViewerArea } | null>(null);
  const area = chosen !== null && chosen.modelId === modelId ? chosen.area : null;
  const onViewerSelect = useCallback(
    (selected: ViewerArea | null) => {
      setChosen(selected && { modelId, area: selected });
      next(selected);
    },
    [modelId, next],
  );
  const selected = useCallback(
    (link: AreaRef) =>
      area !== null &&
      link.textureId === area.textureId &&
      shownAreaColor(models, { modelId, areas }, link)?.toLowerCase() === area.color.toLowerCase(),
    [area, models, modelId, areas],
  );
  return { selected, onViewerSelect };
}
