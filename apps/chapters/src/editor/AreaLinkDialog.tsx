import { useId, useState } from 'react';
import type { AreaRef } from '@mish/content';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazyDialog } from '@mish/ui/notification';
import type { AreaChoice } from './adapter';
import styles from './Editor.module.css';

export interface AreaLinkDialogProps {
  /** Open with the link the caret is in (null for a new link); closed when undefined. */
  request: { current: AreaRef | null } | undefined;
  choices: readonly AreaChoice[];
  /** The choices are of the chapter's models of now, not kept from before a change of them. */
  fresh: boolean;
  /**
   * The main area of a subchapter (CH-050): the choices are of the one model it shows, so only the texture and the
   * area are asked, under a title and a confirm button of their own.
   */
  oneModel?: { title: string; confirm: string };
  onConfirm: (area: AreaRef) => void;
  onClose: () => void;
}

/**
 * "Propojit text s oblastí modelu" (textureColorLinkTool of the old editor, #48, board KEditor): model, texture and
 * area of the chapter's models, three native selects, so the whole choice works by keyboard and screen reader. Only
 * areas that exist can be chosen, so a new link never becomes AREA_LINK_MISSING.
 */
export function AreaLinkDialog({ request, ...props }: AreaLinkDialogProps) {
  if (!request) return null;
  return <AreaForm current={request.current} {...props} />;
}

const unique = <T,>(items: readonly T[], key: (item: T) => string) => {
  const seen = new Set<string>();
  return items.filter((item) => (seen.has(key(item)) ? false : (seen.add(key(item)), true)));
};

function AreaForm({
  current,
  choices,
  fresh,
  oneModel,
  onConfirm,
  onClose,
}: Omit<AreaLinkDialogProps, 'request'> & { current: AreaRef | null }) {
  const { t } = useTranslation('chapters');
  const id = useId();
  const known = current
    ? choices.find(
        (c) => c.modelId === current.modelId && c.textureId === current.textureId && c.areaId === current.areaId,
      )
    : undefined;
  const [pickedModel, setPickedModel] = useState(known?.modelId ?? '');
  const [pickedTexture, setPickedTexture] = useState(known?.textureId ?? '');
  const [areaId, setAreaId] = useState(known?.areaId ?? '');
  const models = unique(choices, (c) => c.modelId);
  // The only one there is, is chosen (derived: the choices may come after the dialog).
  const modelId = pickedModel || (oneModel || (fresh && models.length === 1) ? (models[0]?.modelId ?? '') : '');
  const textures = unique(
    choices.filter((c) => c.modelId === modelId),
    (c) => c.textureId,
  );
  const textureId = pickedTexture || (fresh && textures.length === 1 ? textures[0]!.textureId : '');
  const areas = choices.filter((c) => c.modelId === modelId && c.textureId === textureId);
  const chosen = areas.find((c) => c.areaId === areaId);

  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={oneModel?.title ?? t('editor.area.title')}
      closeLabel={t('editor.area.close')}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {t('editor.area.cancel')}
          </Button>
          <Button
            isDisabled={!chosen}
            onPress={() => {
              if (!chosen) return;
              onConfirm({ modelId: chosen.modelId, textureId: chosen.textureId, areaId: chosen.areaId });
              close();
            }}
          >
            {oneModel?.confirm ?? t('editor.area.confirm')}
          </Button>
        </>
      )}
    >
      {choices.length === 0 ? (
        <p>{t('editor.area.none')}</p>
      ) : (
        <div className={styles.areaForm}>
          {oneModel ? null : (
            <label className={styles.selectField} htmlFor={`${id}-model`}>
              {t('editor.area.model')}
              <select
                id={`${id}-model`}
                autoFocus={!modelId}
                value={modelId}
                onChange={(event) => {
                  setPickedModel(event.currentTarget.value);
                  setPickedTexture('');
                  setAreaId('');
                }}
              >
                <option value="">{t('editor.area.choose')}</option>
                {models.map((c) => (
                  <option key={c.modelId} value={c.modelId}>
                    {c.modelName || c.modelId}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className={styles.selectField} htmlFor={`${id}-texture`}>
            {t('editor.area.texture')}
            <select
              id={`${id}-texture`}
              autoFocus={modelId !== '' && !textureId}
              value={textureId}
              disabled={!modelId}
              onChange={(event) => {
                setPickedTexture(event.currentTarget.value);
                setAreaId('');
              }}
            >
              <option value="">{t('editor.area.choose')}</option>
              {textures.map((c) => (
                <option key={c.textureId} value={c.textureId}>
                  {c.textureName || c.textureId}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.selectField} htmlFor={`${id}-area`}>
            {t('editor.area.area')}
            <select
              id={`${id}-area`}
              autoFocus={textureId !== ''}
              value={areaId}
              disabled={!textureId}
              onChange={(event) => setAreaId(event.currentTarget.value)}
            >
              <option value="">{t('editor.area.choose')}</option>
              {areas.map((c) => (
                <option key={c.areaId} value={c.areaId}>
                  {c.areaName}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </LazyDialog>
  );
}
