// "Obrázek modelu" (#674): the picture the chapters of the model show, as it will look on a light and on a dark page,
// with the teacher's own view of it.
import { useEffect, useRef, useState } from 'react';
import type { PictureResult } from '@mish/3d-viewer';
import { useTranslation, type TFunction } from '@mish/i18n';
import { useKeptFocus } from './KeepFocus';
import { Drawing, PictureBody } from './PictureStates';
import type { ModelPicture } from './useModelPicture';
import { useStoredPicture } from './useStoredPicture';
import styles from './ModelForm.module.css';

/** What a drawn picture still needs to reach the model. */
function unsavedText(t: TFunction<'models'>, { ready, viewChanged, view }: ModelPicture): string | null {
  if (!ready) return null;
  if (!viewChanged) return t('form.picture.saveWith');
  return view ? t('form.picture.applied') : t('form.picture.restored');
}

/** Said by the live region alone: the notices and the placeholder of the section are silent. */
function announcedText(
  t: TFunction<'models'>,
  picture: ModelPicture,
  said: { making: boolean; takeFailed: boolean; unreadable: boolean },
): string {
  if (picture.viewing) return '';
  if (said.making) return t('form.picture.creating');
  if (picture.failed || said.takeFailed) return t('form.picture.failed');
  if (said.unreadable) return t('form.picture.unreadable');
  return unsavedText(t, picture) ?? '';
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
  const kept = useKeptFocus(headingRef);
  /** The button of the view takes the focus back once the scene is closed, or after "Vrátit automatický obrázek". */
  const [returned, setReturned] = useState<object>();
  useEffect(() => {
    // The first button: "Změnit záběr".
    if (returned) actionsRef.current?.querySelector('button')?.focus();
  }, [returned]);
  /** The picture that stayed when "Použít záběr" failed: said until another one takes its place. */
  const [failedOver, setFailedOver] = useState<Blob | null>();
  const { blob, src, unreadable, setBroken, retry } = useStoredPicture(picture, modelId);

  const takeFailed = failedOver !== undefined && failedOver === (blob ?? null);
  const making = picture.needed && !picture.ready && !picture.failed;
  const onTaken = (result: PictureResult) => {
    setFailedOver('error' in result || !result.view ? (blob ?? null) : undefined);
    if ('error' in result || !result.view) picture.closeView();
    else picture.applyView(result.picture, result.view);
    setReturned({});
  };

  return (
    <section
      aria-labelledby={`${baseId}-picture`}
      className={styles.lookColumn}
      // Turning the model for a view takes the whole row: the edges of the scene are the edges of the picture.
      data-viewing={picture.viewing || undefined}
      {...kept}
    >
      <h3 id={`${baseId}-picture`} ref={headingRef} tabIndex={-1} className={styles.label}>
        {t('form.picture.title')}
      </h3>
      <p className={styles.hint}>{t('form.picture.intro')}</p>
      <PictureBody
        picture={picture}
        name={name}
        src={src}
        making={making}
        unreadable={unreadable}
        unsaved={unsavedText(t, picture)}
        takeFailed={takeFailed}
        actionsRef={actionsRef}
        keepKeyboard={() => headingRef.current?.focus()}
        onTaken={onTaken}
        onViewCancelled={() => {
          picture.closeView();
          setReturned({});
        }}
        onChangeView={() => {
          setFailedOver(undefined);
          picture.openView();
        }}
        onRestored={() => setReturned({})}
        onRetryStored={retry}
        onBroken={setBroken}
      />
      <p aria-live="polite" className={styles.visuallyHidden}>
        {announcedText(t, picture, { making, takeFailed, unreadable })}
      </p>
      <Drawing picture={picture} />
    </section>
  );
}
