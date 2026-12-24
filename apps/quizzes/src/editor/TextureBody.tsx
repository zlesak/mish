import { Component, useEffect, useId, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification, useRetryFocus, LazySection, lazyRetry } from '@mish/ui/notification';
import type { DraftQuestion } from './draft';
import { Field, FIELD_ATTRIBUTE, NativeSelect } from './fields';
import { textureAreas, type LoadedModel } from './useModels';
import styles from './Editor.module.css';

// The viewer (three, the scene) is a chunk of its own, fetched only when the author asks for the model (#46); the
// editor route stays within its budget without it and with it within the scene budget (nfr.md).
const TextureScene = lazyRetry(() => import('./TextureScene'));

/** A render error of the viewer must not take the editor down; what did not load is LazySection's. */
class SceneBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

type Texture = Extract<DraftQuestion, { type: 'TEXTURE_CLICK' }>;

export interface TextureBodyProps {
  question: Texture;
  pointer: string;
  onChange: (question: Texture) => void;
  messages: ReadonlyMap<string, string>;
  /** The model the question names, as the detail read it; absent while no model is chosen. */
  model: LoadedModel | undefined;
  /** Name from the picker, for the moment before the detail is read. */
  pickedName: string | undefined;
  onChoose: () => void;
  sceneOpen: boolean;
  onToggleScene: () => void;
}

/**
 * The texture question (R43, #46, board KvizEditor): model from the published ones, a texture that has areas, the
 * correct area by name in a list or by a click on the model. Students see the areas only as letters (#41, R50), so
 * the names shown here are the author's alone.
 */
export function TextureBody({
  question: q,
  pointer,
  onChange,
  messages,
  model,
  pickedName,
  onChoose,
  sceneOpen,
  onToggleScene,
}: TextureBodyProps) {
  const { t } = useTranslation('quiz-editor');
  const detail = model?.status === 'ready' ? model.model : undefined;
  const textures = detail ? textureAreas(detail) : [];
  const texture = textures.find((x) => x.textureId === q.textureId);
  const name = detail?.name?.trim() || pickedName || (q.modelId ? t('common.unnamed') : undefined);
  const fail = (path: string) => messages.get(`${pointer}/${path}`);
  const modelError = fail('modelId');
  const textureError = fail('textureId');
  const areaError = fail('key/areaId');
  // A model with one texture that has areas: nothing to choose, so the texture is taken at once.
  const onlyTexture = textures.length === 1 && q.textureId === '' ? textures[0]!.textureId : null;
  useEffect(() => {
    if (onlyTexture) onChange({ ...q, textureId: onlyTexture, areaId: '' });
  });
  // #443: after a pressed "Zkusit znovu" that brought the model, the keyboard goes to the control it enabled, the texture
  // select (the first choice the model offers; the area follows it); one that failed again: to the new button. Not to
  // <body>, and nothing moves while the model loads. When the select stays disabled (a model without textures with
  // areas) or the answer is "not there" (no retry button), to the model's "Změnit": the next thing to do.
  const changeId = useId();
  const retryFocus = useRetryFocus(
    model?.status === 'ready',
    model?.status === 'unknown' || model?.status === 'missing',
    () => {
      const select = document.querySelector<HTMLSelectElement>(`[${FIELD_ATTRIBUTE}="${pointer}/textureId"] select`);
      return select && !select.disabled ? select : document.getElementById(changeId);
    },
    { fallbackToTarget: true },
  );

  return (
    <>
      <div className={styles.grid2}>
        <Field pointer={`${pointer}/modelId`}>
          <div className={styles.fieldset}>
            <span className={styles.label}>{t('texture.model')}</span>
            <div className={styles.modelLine}>
              {name ? (
                <span className={styles.modelName}>{name}</span>
              ) : (
                <span className={styles.muted}>{t('texture.noModel')}</span>
              )}
              <Button id={changeId} variant="secondary" onPress={onChoose}>
                {q.modelId ? t('texture.change') : t('texture.choose')}
              </Button>
            </div>
            {modelError ? <p className={styles.error}>{modelError}</p> : null}
          </div>
        </Field>
        <NativeSelect
          pointer={`${pointer}/textureId`}
          label={t('texture.texture')}
          placeholder={t('texture.texturePlaceholder')}
          isDisabled={textures.length === 0}
          options={textures.map((x) => ({ id: x.textureId, label: x.name }))}
          value={texture ? q.textureId : ''}
          onChange={(id) => onChange({ ...q, textureId: id, areaId: '' })}
          errorMessage={textureError}
        />
      </div>

      {model?.status === 'loading' ? (
        <p role="status" className={styles.muted}>
          {t('texture.loading')}
        </p>
      ) : null}
      {model?.status === 'missing' ? <Notification tone="danger" title={t('texture.missing')} /> : null}
      {model?.status === 'unknown' ? (
        <Notification
          tone="warning"
          title={t('texture.failed')}
          action={
            <Button
              variant="secondary"
              id={retryFocus.retryId}
              onPress={(event) => model.refetch && retryFocus.arm(event.target, model.refetch())}
            >
              {t('common.retry')}
            </Button>
          }
        />
      ) : null}
      {detail && detail.state !== 'published' ? <Notification tone="warning" title={t('texture.draftModel')} /> : null}
      {detail && textures.length === 0 ? <Notification tone="warning" title={t('texture.noAreas')} /> : null}

      {detail && texture ? (
        <div className={styles.scene}>
          <div>
            <Button variant="secondary" aria-expanded={sceneOpen} onPress={onToggleScene}>
              {sceneOpen ? t('texture.hideScene') : t('texture.showScene')}
            </Button>
          </div>
          {sceneOpen ? (
            <section aria-label={t('texture.sceneLabel')}>
              <SceneBoundary fallback={<Notification tone="warning" title={t('texture.sceneFailed')} />}>
                <LazySection
                  name={t('texture.sceneLabel')}
                  fallback={
                    <div className={styles.sceneSlot}>
                      <p role="status">{t('texture.sceneLoading')}</p>
                    </div>
                  }
                >
                  <TextureScene
                    model={detail}
                    textureId={q.textureId}
                    areaColor={texture.areas.find((a) => a.areaId === q.areaId)?.color ?? ''}
                    onSelect={(area) => {
                      // The scene picks by colour (the texture mask); the key stores the area's stable id.
                      const picked = area
                        ? textures
                            .find((x) => x.textureId === area.textureId)
                            ?.areas.find((a) => a.color.toLowerCase() === area.color.toLowerCase())
                        : undefined;
                      onChange(
                        area && picked
                          ? { ...q, textureId: area.textureId, areaId: picked.areaId }
                          : { ...q, areaId: '' },
                      );
                    }}
                  />
                </LazySection>
              </SceneBoundary>
            </section>
          ) : null}
        </div>
      ) : null}

      <NativeSelect
        pointer={`${pointer}/key/areaId`}
        label={t('texture.area')}
        description={t('texture.areaHint')}
        placeholder={t('texture.areaPlaceholder')}
        isDisabled={!texture}
        options={(texture?.areas ?? []).map((a) => ({ id: a.areaId, label: a.name }))}
        value={texture?.areas.some((a) => a.areaId === q.areaId) ? q.areaId : ''}
        onChange={(areaId) => onChange({ ...q, areaId })}
        errorMessage={areaError}
      />
    </>
  );
}
