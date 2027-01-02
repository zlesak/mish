import { useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';
import type { DraftQuestion } from './draft';
import { Field, NativeSelect } from './fields';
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
  const why =
    places.status === 'noChapter'
      ? t('place.noChapter')
      : places.status === 'failed'
        ? t('place.failed')
        : places.status === 'ready' && places.list.length === 0 && !question.subchapterId
          ? t('place.noSubchapters')
          : null;
  if (why !== null)
    return (
      <Field pointer={field}>
        <p className={styles.hint}>{why}</p>
      </Field>
    );
  const list = places.status === 'ready' ? places.list : [];
  const gone = placeGone(places, question.subchapterId);
  const options = list.map((s) => ({ id: s.id, label: s.title || t('common.unnamed') }));
  // The one that is gone stays chosen until the author takes another: "none" is then a change the list can tell.
  if (gone) options.unshift({ id: question.subchapterId!, label: t('place.goneOption') });
  return (
    <>
      <NativeSelect
        pointer={field}
        label={t('place.label')}
        description={t('place.hint')}
        placeholder={t('place.none')}
        isDisabled={places.status === 'loading'}
        options={options}
        value={places.status === 'ready' ? (question.subchapterId ?? '') : ''}
        onChange={(id) => {
          const { subchapterId: _was, ...rest } = question;
          onChange((id ? { ...rest, subchapterId: id } : rest) as DraftQuestion);
        }}
      />
      {gone ? <Notification tone="warning" live="off" title={t('place.gone')} /> : null}
    </>
  );
}
