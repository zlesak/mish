import { useMemo } from 'react';
import { getAccessToken } from '@mish/auth';
import { fromModelDetail, ModelViewer, type ModelDetailInput, type ViewerArea } from '@mish/3d-viewer';
import type { ModelOrientation } from '@mish/api-client/models';

export interface TextureSceneProps {
  /** The model as `getModel` returned it (textures with their CSVs). */
  model: ModelDetailInput & { orientation?: ModelOrientation | null };
  /** The texture whose areas are offered; its mask is what a click on the model is matched against. */
  textureId: string;
  /** The chosen area's colour, or '' for none. */
  areaColor: string;
  /** The author clicked the model or chose an area in the viewer's own list. */
  onSelect: (area: { textureId: string; color: string } | null) => void;
}

/**
 * The model of a texture question with its areas (#46, board KvizEditor): the author sees area names here, students
 * get letters (R50), so this is the viewer in `names` mode. Its own chunk together with the shared viewer and three,
 * loaded only when the author asks for the model (budget: editor route ≤ 600 kB with the viewer).
 */
export default function TextureScene({ model, textureId, areaColor, onSelect }: TextureSceneProps) {
  const input = useMemo(() => fromModelDetail(model), [model]);
  const areas = useMemo(() => (input?.areas ?? []).filter((a) => a.textureId === textureId), [input, textureId]);
  const selected: ViewerArea | null = areas.find((a) => a.color === areaColor) ?? null;
  return (
    <ModelViewer
      models={input ? [input.model] : []}
      activeModelId={input ? (model.id ?? null) : null}
      areas={areas}
      highlightedArea={selected}
      onAreaSelect={(area) => onSelect(area ? { textureId: area.textureId, color: area.color } : null)}
      areaList="collapsible"
      {...(input?.name ? { modelName: input.name } : {})}
      {...(model.orientation ? { orientation: model.orientation } : {})}
      getToken={getAccessToken}
    />
  );
}
