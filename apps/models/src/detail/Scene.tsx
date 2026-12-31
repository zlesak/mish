import { useEffect, useRef, useState } from 'react';
import { getAccessToken } from '@mish/auth';
import {
  fromModelDetail,
  ModelViewer,
  type ModelDetailInput,
  type ModelViewerHandle,
  type TextureChoice,
} from '@mish/3d-viewer';
import type { ModelOrientation } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import styles from './ModelDetail.module.css';
import { useModelLearning } from './useLearning';

/**
 * The model in the 3D viewer (#20, M2-6) with its texture switch (the viewer's texture choice, VUI). Its own chunk,
 * so @mish/3d-viewer and three (shared singletons, the 250 kB scene row) load only on a route with a scene.
 */
export default function Scene({
  model,
  fileUrl,
  areaName,
}: {
  /** PV-14: with the model's `orientation` (MOD-034) the viewer's view cube names the views anatomically. */
  model: ModelDetailInput & { orientation?: ModelOrientation | null };
  /** Where the files come from; default the API (`downloadModelFile`). The form preview passes local files (#241). */
  fileUrl?: (modelId: string, fileId: string) => string;
  /** #1001: the area a link asks for: shown on its texture, chosen. A name no area has does nothing. */
  areaName?: string | null | undefined;
}) {
  const { t } = useTranslation('models');
  const input = fromModelDetail(model, fileUrl ? { fileUrl } : {});
  const wanted = areaName ? input?.areas.find((area) => area.label === areaName) : undefined;
  const [active, setActive] = useState<string | null>(wanted?.textureId ?? null);
  const viewerRef = useRef<ModelViewerHandle>(null);
  const wantedId = wanted?.textureId;
  const wantedColor = wanted?.color;
  useEffect(() => {
    if (!model.id || !wantedId || !wantedColor) return;
    viewerRef.current?.highlightArea(model.id, wantedId, wantedColor);
  }, [model.id, wantedId, wantedColor]);
  // T2 (AN-7): view time, gesture counts and texture clicks of a student; never in the form's preview (fileUrl).
  const learning = useModelLearning(model.id ?? null, !fileUrl);
  const choices: TextureChoice[] = [];
  // Without a main texture the first choice is the model's own look (a GLB with its texture inside).
  if (model.mainTexture?.textureFileId)
    choices.push({ id: null, label: model.mainTexture.name || t('detail.mainTexture') });
  else choices.push({ id: null, label: t('detail.originalLook') });
  for (const texture of model.otherTextures ?? []) {
    const id = texture.id ?? texture.textureFileId;
    if (id) choices.push({ id, label: texture.name || t('detail.otherTexture', { n: choices.length }) });
  }
  // A texture that is gone (removed in the form) is no longer chosen: the model shows its main one (#795).
  if (active !== null && !choices.some((choice) => choice.id === active)) setActive(null);
  return (
    <div className={styles.scene} {...learning.surface}>
      <ModelViewer
        ref={viewerRef}
        models={input ? [input.model] : []}
        activeModelId={input?.model.id ?? null}
        activeTextureId={active}
        textures={choices}
        onTextureChange={(id) => {
          // T2: a texture switch is counted when the viewer's texture choice changes it (AN-7, R78).
          if (id !== active) learning.onTexture();
          setActive(id);
        }}
        areas={input?.areas ?? []}
        // #286: the detail has area callouts (MOD-024); the form's preview of local files (fileUrl) does not.
        areaCallouts={!fileUrl}
        {...(input?.name ? { modelName: input.name } : {})}
        {...(model.orientation ? { orientation: model.orientation } : {})}
        getToken={getAccessToken}
        onAreaSelect={learning.onAreaSelect}
      />
    </div>
  );
}
