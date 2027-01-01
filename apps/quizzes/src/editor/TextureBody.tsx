import { Component, useCallback, useEffect, useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { ModelControl } from '@mish/remote-kit/model-control';
import { Button } from '@mish/ui/button';
import { Notification, useRetryFocus, LazySection, lazyRetry } from '@mish/ui/notification';
import { AreaChoice } from './AreaChoice';
import type { DraftQuestion } from './draft';
import { findingText } from './findingText';
import { Field, FIELD_ATTRIBUTE, NativeSelect } from './fields';
import { textureAreas, type LoadedModel } from './useModels';
import { useWideEditor } from './useWideEditor';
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

/** Whether the scene has its row of the selection: not while its chunk loads, nor where it or the viewer failed. */
function useSceneRow(scene: HTMLElement | null): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const observer = new MutationObserver(onChange);
      if (scene) observer.observe(scene, { childList: true, subtree: true });
      return () => observer.disconnect();
    },
    [scene],
  );
  return useSyncExternalStore(subscribe, () => !!scene?.querySelector('[data-selection-row]'));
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
  /** Another model took the correct area away: said until one is chosen. */
  areaCleared?: boolean;
}

/**
 * The texture question (R43, #46, board KvizEditor): model from the published ones, a texture that has areas, the
 * correct area by name in a list beside the scene, connected with a click on the model. Students see the areas only as
 * letters (#41, R50), so the names shown here are the author's alone.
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
  areaCleared,
}: TextureBodyProps) {
  const { t } = useTranslation('quiz-editor');
  const n = Number(pointer.split('/')[2]) + 1;
  const detail = model?.status === 'ready' ? model.model : undefined;
  const textures = detail ? textureAreas(detail) : [];
  const texture = textures.find((x) => x.textureId === q.textureId);
  const name = detail?.name?.trim() || pickedName || (q.modelId ? t('common.unnamed') : undefined);
  const fail = (path: string) => messages.get(`${pointer}/${path}`);
  const modelError = fail('modelId');
  const textureError = fail('textureId');
  // A stored texture or area the model has no more is said at once, not only after a refused save: the key stays as it
  // is until the author chooses another.
  const lost = (code: 'TEXTURE_NOT_FOUND' | 'AREA_NOT_FOUND') => findingText(t, { code, params: { question: n } });
  const area = texture?.areas.find((a) => a.areaId === q.areaId);
  const textureShownError = textureError ?? (detail && q.textureId && !texture ? lost('TEXTURE_NOT_FOUND') : undefined);
  // Of a texture that is gone, only the texture is said (as Kontrola does).
  const areaError = fail('key/areaId') ?? (texture && q.areaId && !area ? lost('AREA_NOT_FOUND') : undefined);
  const wide = useWideEditor();
  const sceneShown = !!(detail && texture && sceneOpen);
  const [sceneElement, setSceneElement] = useState<HTMLElement | null>(null);
  const saidByScene = useSceneRow(sceneElement);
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
              <div className={styles.modelSlot}>
                <ModelControl
                  id={changeId}
                  label={
                    q.modelId
                      ? t('texture.changeOf', { name: name ?? t('common.unnamed'), n })
                      : t('texture.chooseOf', { n })
                  }
                  model={
                    q.modelId
                      ? { id: q.modelId, name: name ?? t('common.unnamed'), pictureId: detail?.pictureId }
                      : undefined
                  }
                  empty={t('texture.choose')}
                  hint={t('texture.noModel')}
                  invalid={!!modelError}
                  actions={[{ label: q.modelId ? t('texture.change') : t('texture.choose'), run: onChoose }]}
                />
              </div>
              {/* One press, not an item of a menu: the area is picked in the model, and the menu's code has no room
                  beside the scene (the edit route's budget, nfr.md). */}
              {detail && texture ? (
                <Button variant="quiet" onPress={onToggleScene}>
                  {sceneOpen ? t('texture.hideScene') : t('texture.showScene')}
                </Button>
              ) : null}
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
          errorMessage={textureShownError}
        />
      </div>

      {areaCleared && !q.areaId ? (
        // Said once by the editor's announcements as the model is chosen, so not as a live region here.
        <Notification tone="warning" live="off" title={t('texture.areaCleared')} />
      ) : null}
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

      {/* The order follows the layout (useWideEditor): the list first beside the scene, the scene first above it. */}
      <div className={sceneShown ? styles.areaLayout : undefined}>
        {(() => {
          const list = (
            <AreaChoice
              key="list"
              pointer={`${pointer}/key/areaId`}
              areas={texture?.areas ?? []}
              value={q.areaId}
              onChange={(areaId) => {
                if (areaId !== q.areaId) onChange({ ...q, areaId });
              }}
              errorMessage={areaError}
              saidByScene={saidByScene}
              wide={wide}
            />
          );
          const scene =
            detail && texture && sceneOpen ? (
              <section key="scene" ref={setSceneElement} className={styles.scene} aria-label={t('texture.sceneLabel')}>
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
                      areaColor={area?.color ?? ''}
                      onSelect={(color) => {
                        // The scene picks by colour (the texture mask); the key stores the area's stable id.
                        // Two areas may share a colour: the one the key names stays.
                        const clicked = color.toLowerCase();
                        if (area?.color.toLowerCase() === clicked) return;
                        const picked = texture.areas.find((a) => a.color.toLowerCase() === clicked);
                        if (picked) onChange({ ...q, areaId: picked.areaId });
                      }}
                    />
                  </LazySection>
                </SceneBoundary>
              </section>
            ) : null;
          return wide ? [list, scene] : [scene, list];
        })()}
      </div>
    </>
  );
}
