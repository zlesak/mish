// The viewer a model's picture is drawn by (#674): off screen for a picture that makes itself, on screen where the
// teacher turns the model for a view of their own. Its own chunk, with @mish/3d-viewer; unmounted, it frees the scene.
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  defaultFileUrl,
  ModelViewer,
  type ModelViewerHandle,
  type PictureOptions,
  type PictureResult,
} from '@mish/3d-viewer';
import { getAccessToken } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import type { PictureJob, PictureSource } from './useModelPicture';
import { useObjectUrls } from './useObjectUrls';
import styles from './ModelForm.module.css';

/** The id of the model in this viewer. */
const ID = 'obrazek';
const TAKE_MS = 15_000;

interface Props {
  source: PictureSource;
  /** `view`: what `onDrawn` draws, or where the scene of `edit` opens (`null`: the automatic one). */
  onDrawn?: (result: PictureResult) => void;
  view?: PictureJob['view'];
  /** The teacher turns the model; "Použít záběr" takes the camera as it looks. */
  edit?: { onTaken: (result: PictureResult) => void; onCancel: () => void };
}

export default function PictureScene({ source, onDrawn, view = null, edit }: Props) {
  const { t } = useTranslation('models');
  const viewerRef = useRef<ModelViewerHandle>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [rendered, setRendered] = useState(false);
  const [taking, setTaking] = useState(false);
  const { modelId, version } = source;
  const { id: modelFile, file: modelBlob } = source.model;
  const mainFile = source.main?.id;
  const mainBlob = source.main?.file;
  const blobs = useMemo(() => [modelBlob, mainBlob].filter((b): b is Blob => !!b), [modelBlob, mainBlob]);
  const urlOf = useObjectUrls(blobs);
  const url = modelBlob ? urlOf(modelBlob) : defaultFileUrl(modelId!, modelFile);
  const mainUrl = mainBlob ? urlOf(mainBlob) : mainFile ? defaultFileUrl(modelId!, mainFile) : null;
  const models = useMemo(
    () => [{ id: ID, url, version, mainTextureUrl: mainUrl, textures: [] }],
    [url, version, mainUrl],
  );
  const take = (asked: 'shown' | PictureJob['view'], signal: AbortSignal) =>
    viewerRef.current!.takePicture!({
      // The API's points are lists of three numbers.
      view: asked as PictureOptions['view'],
      signal: AbortSignal.any([signal, AbortSignal.timeout(TAKE_MS)]),
    });

  const doneRef = useRef(onDrawn);
  const takeRef = useRef(take);
  useEffect(() => {
    doneRef.current = onDrawn;
    takeRef.current = take;
  });
  const automatic = !edit;
  useEffect(() => {
    if (!automatic || !rendered) return;
    const controller = new AbortController();
    void takeRef.current(view, controller.signal).then((result) => {
      if (!controller.signal.aborted) doneRef.current?.(result);
    });
    return () => controller.abort();
    // `view` belongs to the job: another one is another instance.
  }, [automatic, rendered, view, url, mainUrl]);

  /** The view being taken for "Použít záběr": gone with the scene, so "Zrušit" (or a save) cancels it. */
  const takingRef = useRef<AbortController>(null);
  useEffect(() => () => takingRef.current?.abort(), []);

  const editing = !!edit;
  // A view of one's own is where the scene opens, to be fine-tuned.
  useEffect(() => {
    if (editing && rendered && view)
      viewerRef.current?.showView?.(view as Exclude<PictureOptions['view'], 'shown' | null | undefined>);
  }, [editing, rendered, view]);

  // The keyboard goes to the model, which the arrows turn.
  useEffect(() => {
    if (!editing) return;
    if (rendered) boxRef.current?.querySelector('canvas')?.focus();
    // The last button of the row: "Zrušit", while the other one waits for the model.
    else actionsRef.current?.querySelector<HTMLElement>('button:last-of-type')?.focus();
  }, [editing, rendered]);

  const viewer = (
    <ModelViewer
      ref={viewerRef}
      models={models}
      activeModelId={ID}
      areaList="hidden"
      getToken={getAccessToken}
      onModelRendered={() => setRendered(true)}
      onUnavailable={() => onDrawn?.({ error: 'failed' })}
      onError={() => onDrawn?.({ error: 'failed' })}
    />
  );
  if (!edit) return viewer;
  return (
    <div className={styles.contents}>
      <p className={styles.hint}>{t('form.picture.hint')}</p>
      <div ref={boxRef} className={styles.pictureStage}>
        {viewer}
      </div>
      <div ref={actionsRef} className={styles.pictureActions}>
        <Button
          variant="secondary"
          isDisabled={!rendered && !taking}
          isPending={taking}
          pendingLabel={t('form.picture.creating')}
          onPress={() => {
            setTaking(true);
            const controller = (takingRef.current = new AbortController());
            void take('shown', controller.signal).then((result) => {
              if (controller.signal.aborted) return;
              setTaking(false);
              edit.onTaken(result);
            });
          }}
        >
          {t('form.picture.apply')}
        </Button>
        <Button variant="quiet" onPress={edit.onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
}
