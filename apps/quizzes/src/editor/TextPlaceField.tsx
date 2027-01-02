import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import type { DraftQuestion } from './draft';
import { Field, FIELD_ATTRIBUTE, NativeSelect } from './fields';
import { placeGone, type Subchapters } from './useSubchapters';
import styles from './Editor.module.css';

/** "Vysvětlení v textu" of one question (QZ-094): a subchapter of the quiz's chapter, or why none can be chosen. */
export function TextPlaceField({
  question,
  pointer,
  places,
  onChange,
}: {
  question: DraftQuestion;
  pointer: string;
  places: Subchapters;
  onChange: (question: DraftQuestion) => void;
}) {
  const { t } = useTranslation('quiz-editor');
  const field = `${pointer}/subchapterId`;
  const ready = places.status === 'ready';
  const failed = places.status === 'failed';
  // A pressed "Zkusit znovu" takes the keyboard to the choice it brought, a failed one to its new button.
  const retry = useRetryFocus(ready, failed, () => document.querySelector(`[${FIELD_ATTRIBUTE}="${field}"] select`), {
    fallbackToTarget: true,
  });
  const chosen = question.subchapterId;
  const why =
    places.status === 'noChapter'
      ? t('place.noChapter')
      : places.status === 'ready' && places.list.length === 0 && !chosen
        ? t('place.noSubchapters')
        : null;
  if (why !== null)
    return (
      <Field pointer={field}>
        <p className={styles.hint}>{why}</p>
      </Field>
    );
  const gone = placeGone(places, chosen);
  const options = places.status === 'ready' ? places.list.map((s) => ({ id: s.id, label: s.title })) : [];
  // A choice the list cannot name (gone, or the list is not read) stays chosen until the author takes another: "none" is
  // then a change the list can tell.
  const unnamed = gone ? t('place.goneOption') : failed ? t('place.chosenFailed') : t('place.chosenLoading');
  if (chosen && (gone || !ready)) options.unshift({ id: chosen, label: unnamed });
  return (
    <>
      <NativeSelect
        pointer={field}
        label={t('place.label')}
        description={t('place.hint')}
        placeholder={places.status === 'loading' && !chosen ? t('place.loading') : t('place.none')}
        isDisabled={!ready && !chosen}
        options={options}
        value={chosen ?? ''}
        onChange={(id) => {
          const { subchapterId: _was, ...rest } = question;
          onChange((id ? { ...rest, subchapterId: id } : rest) as DraftQuestion);
        }}
      />
      {gone ? <Notification tone="warning" live="off" title={t('place.gone')} /> : null}
      {places.status === 'failed' ? (
        // Not a live region: every question's card has one.
        <Notification
          tone="warning"
          live="off"
          title={t('place.failed')}
          action={
            <Button variant="secondary" id={retry.retryId} onPress={(event) => retry.arm(event.target, places.retry())}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : null}
    </>
  );
}
