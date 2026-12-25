import { useMemo } from 'react';
import { getAccessToken } from '@mish/auth';
import { fromModelDetail, ModelViewer, type ModelDetailInput, type ViewerArea } from '@mish/3d-viewer';
import type { ModelOrientation } from '@mish/api-client/models';

export interface TextureSceneProps {
  /** The model as `getModel` returned it (textures with their CSVs). */
  model: ModelDetailInput & { orientation?: ModelOrientation | null };
  /** The question's texture: the one on screen; its mask is what a click on the model is matched against. */
  textureId: string;
  /** The chosen area's colour, or '' for none. */
  areaColor: string;
  /** The author clicked an area on the model. */
  onSelect: (color: string) => void;
}

/**
 * The model of a texture question as the student who answers sees it: the question's texture from the first frame, the
 * selection drawn on it. The author sees area names, students get letters (R50). The list of areas is the form's own.
 * Its own chunk together with the shared viewer and three, loaded only when the author asks for the model (budget:
 * editor route ≤ 600 kB with the viewer).
 */
export default function TextureScene({ model, textureId, areaColor, onSelect }: TextureSceneProps) {
  const input = useMemo(() => fromModelDetail(model), [model]);
  const own = input?.model.textures?.find((t) => t.id === textureId);
  const areas = useMemo(() => (input?.areas ?? []).filter((a) => a.textureId === textureId), [input, textureId]);
  const color = areaColor.toLowerCase();
  const selected: ViewerArea | null = areas.find((a) => a.color.toLowerCase() === color) ?? null;
  return (
    <ModelViewer
      // Only the question's texture, as in an attempt: no frame of the main one.
      models={input ? [own ? { ...input.model, mainTextureUrl: own.url, textures: [own] } : input.model] : []}
      activeModelId={input ? (model.id ?? null) : null}
      activeTextureId={own ? textureId : null}
      areas={areas}
      highlightOn="shown"
      highlightedArea={selected}
      // Only a click on an area says anything: nothing the scene does by itself clears the key.
      onAreaSelect={(area) => area && onSelect(area.color)}
      areaList="hidden"
      {...(input?.name ? { modelName: input.name } : {})}
      {...(model.orientation ? { orientation: model.orientation } : {})}
      getToken={getAccessToken}
    />
  );
}
