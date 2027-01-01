// What the section "Obrázek modelu" shows in each state of the picture. The states keep their state in PictureSection.
//
// A state without a picture is a text in the picture's place, with its actions in the same row.
// React keeps an element across two states only where both have the same component at the same place: one place for
// those states, one row of buttons.
import type { ReactNode, Ref } from 'react';
import type { PictureResult } from '@mish/3d-viewer';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import type { ModelPicture, PictureSource } from './useModelPicture';
import styles from './ModelForm.module.css';

/** The two pages the lists are shown on. */
const MODES = ['light', 'dark'] as const;
const PictureScene = lazyRetry(() => import('./PictureScene'));

/** The viewer off screen, there only while it draws. A chunk that does not arrive leaves the job to its time limit. */
export function Drawing({ picture }: { picture: ModelPicture }) {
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

/** The teacher turns the model for a view of their own. */
function ViewingPicture({
  source,
  view,
  onTaken,
  onCancel,
}: {
  source: PictureSource;
  view: ModelPicture['view'];
  onTaken: (result: PictureResult) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('models');
  return (
    <LazySection fallback={<Skeleton label={t('form.preview.loading')} rows={3} />}>
      <PictureScene source={source} view={view} edit={{ onTaken, onCancel }} />
    </LazySection>
  );
}

/** The place of the picture while there is none to show. */
const PicturePlace = ({ children }: { children: ReactNode }) => <div className={styles.picturePlace}>{children}</div>;

/** A state that is a sentence. `marked`: it says which picture the model has. */
const PictureText = ({ marked, children }: { marked?: boolean; children: ReactNode }) => (
  <p className={styles.placeText} data-picture-state={marked}>
    {children}
  </p>
);

/** What went wrong, and what it means. */
const PictureTrouble = ({ title, text }: { title: string; text: string }) => (
  <div className={styles.placeText}>
    <p className={styles.placeTitle}>{title}</p>
    <p className={styles.hint}>{text}</p>
  </div>
);

/** The picture on a light and on a dark page, and what is known about it. */
function DrawnPicture({
  picture: { view, note, ready, needed, storedId },
  name,
  src,
  unsaved,
  takeFailed,
  onBroken,
}: {
  picture: ModelPicture;
  name: string;
  src: string | undefined;
  unsaved: string | null;
  takeFailed: boolean;
  onBroken: (src: string | undefined) => void;
}) {
  const { t } = useTranslation('models');
  /** It is a picture the model has or gets, not one on its way. */
  const shown = !!ready || (!needed && !!storedId);
  return (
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
                  onError={() => onBroken(src)}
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
        <p className={styles.hint}>{note === 'newModel' ? t('form.picture.newModel') : t('form.picture.newTexture')}</p>
      ) : null}
      {unsaved ? <p className={styles.hint}>{unsaved}</p> : null}
      {takeFailed ? <p className={styles.hint}>{t('form.picture.failed')}</p> : null}
    </>
  );
}

const PictureButtons = ({ ref, children }: { ref?: Ref<HTMLDivElement>; children: ReactNode }) => (
  <div ref={ref} className={styles.pictureActions}>
    {children}
  </div>
);

export interface PictureBodyProps {
  picture: ModelPicture;
  name: string;
  src: string | undefined;
  making: boolean;
  unreadable: boolean;
  unsaved: string | null;
  takeFailed: boolean;
  actionsRef: Ref<HTMLDivElement>;
  /** A button that goes away with its press leaves the keyboard on the heading. */
  keepKeyboard: () => void;
  onTaken: (result: PictureResult) => void;
  onViewCancelled: () => void;
  onChangeView: () => void;
  onRestored: () => void;
  onRetryStored: () => void;
  onBroken: (src: string | undefined) => void;
}

/** The state of the picture decides what there is. */
export function PictureBody(props: PictureBodyProps) {
  const { actionsRef, ...rest } = props;
  const { picture, making, unreadable, keepKeyboard } = rest;
  const { webgl, needed, view } = picture;
  const { t } = useTranslation('models');
  if (picture.viewing && picture.viewSource)
    return (
      <ViewingPicture source={picture.viewSource} view={view} onTaken={rest.onTaken} onCancel={rest.onViewCancelled} />
    );
  if (!picture.drawable || (picture.processing && !picture.storedId))
    return (
      <PicturePlace>
        <PictureText>{picture.drawable ? t('form.picture.processing') : t('form.picture.waiting')}</PictureText>
      </PicturePlace>
    );
  // Without WebGL 2 nothing is drawn: what there is stays, what would be drawn is said.
  if (!webgl && !picture.storedId)
    return (
      <PicturePlace>
        <div role="status" className={styles.placeText}>
          <p className={styles.placeTitle}>{t('form.picture.noWebglNew.title')}</p>
          <p className={styles.hint}>{t('form.picture.noWebglNew.text')}</p>
        </div>
      </PicturePlace>
    );
  const retryButton = (retry: () => void) => (
    <Button
      variant="secondary"
      onPress={() => {
        keepKeyboard();
        retry();
      }}
    >
      {t('common.retry')}
    </Button>
  );
  if (needed && picture.failed)
    return (
      <PicturePlace>
        <PictureTrouble title={t('form.picture.failed')} text={t('form.picture.failedText')} />
        <PictureButtons>{retryButton(picture.retry)}</PictureButtons>
      </PicturePlace>
    );
  if (!needed && !picture.storedId)
    return (
      <PicturePlace>
        <PictureText marked>{t('form.picture.none')}</PictureText>
        {webgl ? (
          <PictureButtons>
            <Button
              variant="secondary"
              onPress={() => {
                keepKeyboard();
                picture.create();
              }}
            >
              {t('form.picture.create')}
            </Button>
          </PictureButtons>
        ) : (
          <p className={styles.hint}>{t('form.picture.noWebgl')}</p>
        )}
      </PicturePlace>
    );
  const offered = webgl && !picture.processing && picture.drawable;
  return (
    // One element in every state, so that the buttons stay; it looks like the picture's place only without a picture.
    <div className={making || unreadable ? styles.picturePlace : styles.contents}>
      {making ? (
        <PictureText>{t('form.picture.creating')}</PictureText>
      ) : unreadable ? (
        <PictureTrouble title={t('form.picture.unreadable')} text={t('form.picture.unreadableText')} />
      ) : (
        <DrawnPicture {...rest} />
      )}
      {!webgl ? <p className={styles.hint}>{t('form.picture.noWebgl')}</p> : null}
      {offered || unreadable ? (
        <PictureButtons ref={actionsRef}>
          {offered ? (
            <Button variant="quiet" isDisabled={making} onPress={rest.onChangeView}>
              {t('form.picture.change')}
            </Button>
          ) : null}
          {offered && view ? (
            <Button
              variant="quiet"
              onPress={() => {
                // "Změnit záběr" may be waiting for the drawing by then: the heading keeps the keyboard.
                keepKeyboard();
                picture.restore();
                rest.onRestored();
              }}
            >
              {t('form.picture.restore')}
            </Button>
          ) : null}
          {unreadable ? retryButton(rest.onRetryStored) : null}
        </PictureButtons>
      ) : null}
    </div>
  );
}
