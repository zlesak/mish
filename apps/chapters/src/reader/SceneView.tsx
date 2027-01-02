import { useEffect, useMemo, type Ref } from 'react';
import { getAccessToken } from '@mish/auth';
import {
  fromModelDetail,
  ModelViewer,
  type ModelDetailInput,
  type ModelViewerHandle,
  type ViewerArea,
} from '@mish/3d-viewer';
import type { ModelOrientation } from '@mish/api-client/models';

export interface SceneViewProps {
  /** Models of the chapter as `listModelsByIds` returned them (R25). */
  models: readonly (ModelDetailInput & { orientation?: ModelOrientation | null })[];
  /** The step's model; one missing from `models` (a draft for a student, deleted) shows "Model teď není dostupný". */
  activeModelId: string;
  viewerRef: Ref<ModelViewerHandle>;
  /** The areas of the model on screen, for the area links in the text. */
  onAreas: (modelId: string, areas: readonly ViewerArea[]) => void;
  /** Every selection of an area in the viewer, and its drop (CH-053). */
  onAreaSelect?: (area: ViewerArea | null) => void;
  /**
   * Area callouts (#286): the reader and the student preview offer them (MOD-024); the model panel of the editor keeps
   * the default, off.
   */
  areaCallouts?: boolean;
  /** The public sample (CH-078): the files from its public addresses, without a token. */
  publicFiles?: boolean;
}

const publicFileUrl = (modelId: string, fileId: string) =>
  `/api/public-sample/models/${encodeURIComponent(modelId)}/files/${encodeURIComponent(fileId)}`;

/**
 * The viewer with the chapter's models (its own chunk with the shared viewer, so the text renders before three is
 * downloaded: LCP of the reader is the text, nfr.md).
 */
export default function SceneView({
  models,
  activeModelId,
  viewerRef,
  onAreas,
  onAreaSelect,
  areaCallouts,
  publicFiles,
}: SceneViewProps) {
  const inputs = useMemo(
    () => models.flatMap((m) => fromModelDetail(m, publicFiles ? { fileUrl: publicFileUrl } : {}) ?? []),
    [models, publicFiles],
  );
  const active = inputs.find((input) => input.model.id === activeModelId);
  const areas = active?.areas;
  // PV-14 (MOD-034): the view cube names the views by the shown model's orientation.
  const orientation = models.find((m) => m.id === activeModelId)?.orientation;
  useEffect(() => onAreas(activeModelId, areas ?? []), [activeModelId, areas, onAreas]);
  return (
    <ModelViewer
      ref={viewerRef}
      models={inputs.map((input) => input.model)}
      activeModelId={activeModelId}
      areas={areas ?? []}
      areaList="collapsible"
      {...(onAreaSelect ? { onAreaSelect } : {})}
      {...(areaCallouts ? { areaCallouts } : {})}
      {...(active?.name ? { modelName: active.name } : {})}
      {...(orientation ? { orientation } : {})}
      {...(publicFiles ? {} : { getToken: getAccessToken })}
    />
  );
}
