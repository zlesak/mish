// "Obrázek modelu" (#674): the picture the chapters of the model show, as it will look on a light and on a dark page,
// with the teacher's own view of it.
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { downloadModelPicture, getDownloadModelPictureQueryKey } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazySection, lazyRetry, Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { KeepFocus } from './KeepFocus';
import type { ModelPicture } from './useModelPicture';
import { useObjectUrls } from './useObjectUrls';
import styles from './ModelForm.module.css';

/** The two pages the lists are shown on. */
const MODES = ['light', 'dark'] as const;
const PictureScene = lazyRetry(() => import('./PictureScene'));

/** The viewer off screen, there only while it draws. A chunk that does not arrive leaves the job to its time limit. */
function Drawing({ picture }: { picture: ModelPicture }) {
  const { job } = picture;
  if (!job) return null;
  return (
    <div className={styles.offscreen} inert aria-hidden="true">
      <LazySection fallback={null}>
        <PictureScene
          key={job.key}
          source={job.source}
          view={job.view}
          onDrawn={(result) => picture.drawn(job, result)}
        />
      </LazySection>
    </div>
  );
}

export function PictureSection({
  baseId,
  picture,
  modelId,
  name,
}: {
  baseId: string;
  picture: ModelPicture;
  modelId: string | undefined;
  name: string;
}) {
  const { t } = useTranslation('models');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  /** The button of the view takes the focus back once the scene is closed, or after "Vrátit automatický obrázek". */
  const [returned, setReturned] = useState<object>();
  useEffect(() => {
    // The first button: "Změnit záběr".
    if (returned) actionsRef.current?.querySelector('button')?.focus();
  }, [returned]);
  /** The picture that stayed when "Použít záběr" failed: said until another one takes its place. */
  const [failedOver, setFailedOver] = useState<Blob | null>();
  /** A button that goes away with its press leaves the keyboard on the heading. */
  const keepKeyboard = () => headingRef.current?.focus();

  const stored = useQuery({
    queryKey: getDownloadModelPictureQueryKey(modelId ?? '', picture.storedId ?? ''),
    queryFn: ({ signal }) => downloadModelPicture(modelId!, picture.storedId!, { signal }),
    enabled: !!modelId && !!picture.storedId,
    staleTime: Infinity,
  });
  const blob = picture.ready?.blob ?? (picture.storedId ? stored.data : undefined);
  const urlOf = useObjectUrls(blob ? [blob] : []);
  let src: string | undefined;
  try {
    src = blob ? urlOf(blob) : undefined;
  } catch (error) {
    // An answer that is no picture: said in the section, never an error of the page.
    console.warn('[models] the model picture cannot be shown', (error as Error).name);
  }
  /** The address whose bytes the browser could not show. */
  const [broken, setBroken] = useState<string>();
  const unreadable =
    !picture.ready && !!picture.storedId && (stored.isError || (blob !== undefined && (!src || src === broken)));

  const takeFailed = failedOver !== undefined && failedOver === (blob ?? null);
  const { webgl, needed, view, note } = picture;
  const making = needed && !picture.ready && !picture.failed;
  const shown = !!picture.ready || (!needed && !!picture.storedId);
  const unsaved = !picture.ready
    ? null
    : picture.viewChanged
      ? view
        ? t('form.picture.applied')
        : t('form.picture.restored')
      : t('form.picture.saveWith');
  /** Said here alone: the notices and the placeholder below are silent. */
  const announced = picture.viewing
    ? ''
    : making
      ? t('form.picture.creating')
      : picture.failed || takeFailed
        ? t('form.picture.failed')
        : unreadable
          ? t('form.picture.unreadable')
          : (unsaved ?? '');
  // Without WebGL 2 nothing is drawn: what there is stays, what would be drawn is said.
  const cannot = !webgl && !picture.storedId && picture.drawable;
  const noneYet = !needed && !picture.storedId;

  let body;
  if (picture.viewing && picture.viewSource)
    body = (
      <LazySection fallback={<Skeleton label={t('form.preview.loading')} rows={3} />}>
        <PictureScene
          source={picture.viewSource}
          view={picture.view}
          edit={{
            onTaken: (result) => {
              setFailedOver('error' in result || !result.view ? (blob ?? null) : undefined);
              if ('error' in result || !result.view) picture.closeView();
              else picture.applyView(result.picture, result.view);
              setReturned({});
            },
            onCancel: () => {
              picture.closeView();
              setReturned({});
            },
          }}
        />
      </LazySection>
    );
  else if (!picture.drawable) body = <p className={styles.hint}>{t('form.picture.waiting')}</p>;
  else if (picture.processing && !picture.storedId)
    body = <p className={styles.hint}>{t('form.picture.processing')}</p>;
  else if (cannot)
    body = (
      <Notification tone="info" title={t('form.picture.noWebglNew.title')}>
        {t('form.picture.noWebglNew.text')}
      </Notification>
    );
  else if (needed && picture.failed)
    body = (
      <Notification
        tone="warning"
        live="off"
        title={t('form.picture.failed')}
        action={
          <Button
            variant="secondary"
            onPress={() => {
              keepKeyboard();
              picture.retry();
            }}
          >
            {t('common.retry')}
          </Button>
        }
      >
        {t('form.picture.failedText')}
      </Notification>
    );
  else if (noneYet)
    body = (
      <>
        <p className={styles.hint} data-picture-state>
          {t('form.picture.none')}
        </p>
        {webgl ? (
          <div className={styles.pictureActions}>
            <Button
              variant="secondary"
              onPress={() => {
                keepKeyboard();
                picture.create();
              }}
            >
              {t('form.picture.create')}
            </Button>
          </div>
        ) : (
          <p className={styles.hint}>{t('form.picture.noWebgl')}</p>
        )}
      </>
    );
  else
    body = (
      <>
        {making ? (
          <Skeleton rows={3} />
        ) : unreadable ? (
          <Notification
            tone="warning"
            live="off"
            title={t('form.picture.unreadable')}
            action={
              <Button
                variant="secondary"
                onPress={() => {
                  keepKeyboard();
                  setBroken(undefined);
                  void stored.refetch();
                }}
              >
                {t('common.retry')}
              </Button>
            }
          >
            {t('form.picture.unreadableText')}
          </Notification>
        ) : (
          <>
            <div className={styles.pictures}>
              {MODES.map((mode) => (
                <figure key={mode} className={styles.pictureFigure}>
                  <div className={mode === 'light' ? styles.pictureLight : styles.pictureDark}>
                    {src ? (
                      <img
                        className={styles.pictureImage}
                        src={src}
                        width={780}
                        height={540}
                        // Once for a screen reader: the second is the same picture on another background.
                        alt={mode === 'light' ? t('form.picture.alt', { name }) : ''}
                        aria-hidden={mode === 'light' ? undefined : true}
                        onError={() => setBroken(src)}
                      />
                    ) : null}
                  </div>
                  <figcaption className={styles.hint}>
                    {mode === 'light' ? t('form.picture.light') : t('form.picture.dark')}
                  </figcaption>
                </figure>
              ))}
            </div>
            {shown && src ? (
              <p className={styles.pictureState} data-picture-state>
                {view ? t('form.picture.own') : t('form.picture.automatic')}
              </p>
            ) : null}
            {note ? (
              <p className={styles.hint}>
                {note === 'newModel' ? t('form.picture.newModel') : t('form.picture.newTexture')}
              </p>
            ) : null}
            {unsaved ? <p className={styles.hint}>{unsaved}</p> : null}
            {takeFailed ? <p className={styles.hint}>{t('form.picture.failed')}</p> : null}
          </>
        )}
        {!webgl ? (
          <p className={styles.hint}>{t('form.picture.noWebgl')}</p>
        ) : picture.processing || !picture.drawable ? null : (
          <div ref={actionsRef} className={styles.pictureActions}>
            <Button
              variant="secondary"
              isDisabled={making}
              onPress={() => {
                setFailedOver(undefined);
                picture.openView();
              }}
            >
              {t('form.picture.change')}
            </Button>
            {view ? (
              <Button
                variant="quiet"
                onPress={() => {
                  // "Změnit záběr" may be waiting for the drawing by then: the heading keeps the keyboard.
                  keepKeyboard();
                  picture.restore();
                  setReturned({});
                }}
              >
                {t('form.picture.restore')}
              </Button>
            ) : null}
          </div>
        )}
      </>
    );

  return (
    <section aria-labelledby={`${baseId}-picture`} className={styles.panel}>
      <h2 id={`${baseId}-picture`} ref={headingRef} tabIndex={-1} className={styles.h2}>
        {t('form.picture.title')}
      </h2>
      <p className={styles.hint}>{t('form.picture.intro')}</p>
      <KeepFocus fallbackRef={headingRef}>{body}</KeepFocus>
      <p aria-live="polite" className={styles.visuallyHidden}>
        {announced}
      </p>
      <Drawing picture={picture} />
    </section>
  );
}
