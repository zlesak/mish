import { useState } from 'react';
import { getAccessToken } from '@mish/auth';
import { fromModelDetail, ModelViewer, type ModelDetailInput, type TextureChoice } from '@mish/3d-viewer';
import { useTranslation } from '@mish/i18n';
import styles from './ModelDetail.module.css';

/**
 * The model in the 3D viewer (#20, M2-6) with its texture switch (the viewer's texture combobox, VUI). Its own chunk,
 * so @mish/3d-viewer and three (shared singletons, the 250 kB scene row) load only on a route with a scene.
 */
export default function Scene({
  model,
  fileUrl,
}: {
  model: ModelDetailInput;
  /** Where the files come from; default the API (`downloadModelFile`). The form preview passes local files (#241). */
  fileUrl?: (modelId: string, fileId: string) => string;
}) {
  const { t } = useTranslation('models');
  const input = fromModelDetail(model, fileUrl ? { fileUrl } : {});
  const [active, setActive] = useState<string | null>(null);
  const choices: TextureChoice[] = [];
  if (model.mainTexture?.textureFileId)
    choices.push({ id: null, label: model.mainTexture.name || t('detail.mainTexture') });
  for (const texture of model.otherTextures ?? []) {
    const id = texture.id ?? texture.textureFileId;
    if (id) choices.push({ id, label: texture.name || t('detail.otherTexture', { n: choices.length }) });
  }
  return (
    <div className={styles.scene}>
      <ModelViewer
        models={input ? [input.model] : []}
        activeModelId={input?.model.id ?? null}
        activeTextureId={active}
        textures={choices}
        onTextureChange={setActive}
        areas={input?.areas ?? []}
        {...(input?.name ? { modelName: input.name } : {})}
        getToken={getAccessToken}
      />
    </div>
  );
}
