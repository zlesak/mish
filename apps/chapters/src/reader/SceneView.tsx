import { useEffect, useMemo, type Ref } from 'react';
import { getAccessToken } from '@mish/auth';
import {
  fromModelDetail,
  ModelViewer,
  type ModelDetailInput,
  type ModelViewerHandle,
  type ViewerArea,
} from '@mish/3d-viewer';

export interface SceneViewProps {
  /** Models of the chapter as `listModelsByIds` returned them (R25). */
  models: readonly ModelDetailInput[];
  /** The step's model; one missing from `models` (a draft for a student, deleted) shows "Model teď není dostupný". */
  activeModelId: string;
  viewerRef: Ref<ModelViewerHandle>;
  /** The areas of the model on screen, for the area links in the text. */
  onAreas: (modelId: string, areas: readonly ViewerArea[]) => void;
  /**
   * Area callouts (#286): the reader and the student preview offer them (MOD-024); the model panel of the editor keeps
   * the default, off.
   */
  areaCallouts?: boolean;
}

/**
 * The viewer with the chapter's models (its own chunk with the shared viewer, so the text renders before three is
 * downloaded: LCP of the reader is the text, nfr.md).
 */
export default function SceneView({ models, activeModelId, viewerRef, onAreas, areaCallouts }: SceneViewProps) {
  const inputs = useMemo(() => models.flatMap((m) => fromModelDetail(m) ?? []), [models]);
  const active = inputs.find((input) => input.model.id === activeModelId);
  const areas = active?.areas;
  useEffect(() => onAreas(activeModelId, areas ?? []), [activeModelId, areas, onAreas]);
  return (
    <ModelViewer
      ref={viewerRef}
      models={inputs.map((input) => input.model)}
      activeModelId={activeModelId}
      areas={areas ?? []}
      areaList="collapsible"
      {...(areaCallouts ? { areaCallouts } : {})}
      {...(active?.name ? { modelName: active.name } : {})}
      getToken={getAccessToken}
    />
  );
}
