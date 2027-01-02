// The editors of the answer part of each question type (#90): what changes with the type, under the shared text and
// points of the card. Each edits its own variant of the draft and nothing else; whether the result is valid is the
// check's business (check.ts), shown by the card.
import { QUIZ_LIMITS } from '@mish/quiz-core';
import { useTranslation } from '@mish/i18n';
import { Checkbox } from '@mish/ui/checkbox';
import { TextField } from '@mish/ui/text-field';
import { newItem, newPair, type DraftItem, type DraftPair, type DraftQuestion } from './draft';
import { Field } from './fields';
import { RowInput } from './RowInput';
import { RowList } from './RowList';
import styles from './Editor.module.css';

type Of<T extends DraftQuestion['type']> = Extract<DraftQuestion, { type: T }>;

export interface BodyProps<Q extends DraftQuestion> {
  question: Q;
  /** Pointer of the question in the body (`/questions/2`). */
  pointer: string;
  onChange: (question: Q) => void;
  announce: (message: string) => void;
  /** Finding sentences by pointer, for the fields at fault. */
  messages: ReadonlyMap<string, string>;
}

const L = QUIZ_LIMITS;

export function ChoiceBody({
  question: q,
  pointer,
  onChange,
  announce,
  messages,
}: BodyProps<Of<'SINGLE_CHOICE'> | Of<'MULTIPLE_CHOICE'>>) {
  const { t } = useTranslation('quiz-editor');
  const single = q.type === 'SINGLE_CHOICE';
  const setOptions = (options: DraftItem[]) => {
    const ids = new Set(options.map((o) => o.id));
    if (q.type === 'SINGLE_CHOICE')
      onChange({ ...q, options, correct: q.correct !== null && ids.has(q.correct) ? q.correct : null });
    else onChange({ ...q, options, correct: q.correct.filter((id) => ids.has(id)) });
  };
  const setText = (index: number, text: string) =>
    setOptions(q.options.map((o, i) => (i === index ? { ...o, text } : o)));
  return (
    <fieldset className={styles.fieldset}>
      <legend className={styles.legend}>{single ? t('choice.single') : t('choice.multiple')}</legend>
      <Field pointer={`${pointer}/options`}>
        <Field pointer={single ? `${pointer}/key/correctItemId` : `${pointer}/key/correctItemIds`}>
          <RowList
            kind="option"
            items={q.options}
            min={L.itemsMin}
            max={L.itemsMax}
            movable
            create={newItem}
            onChange={setOptions}
            announce={announce}
            lead={(item, index) =>
              q.type === 'SINGLE_CHOICE' ? (
                <input
                  type="radio"
                  className={styles.radio}
                  name={q.uid}
                  checked={q.correct === item.id}
                  aria-label={t('choice.correctSingle', { n: index + 1 })}
                  onChange={() => onChange({ ...q, correct: item.id })}
                />
              ) : (
                <input
                  type="checkbox"
                  className={styles.check}
                  checked={q.correct.includes(item.id)}
                  aria-label={t('choice.correctMultiple', { n: index + 1 })}
                  onChange={(event) =>
                    onChange({
                      ...q,
                      correct: event.currentTarget.checked
                        ? [...q.correct, item.id]
                        : q.correct.filter((id) => id !== item.id),
                    })
                  }
                />
              )
            }
            renderRow={(item, index) => (
              <RowInput
                pointer={`${pointer}/options/${index}/text`}
                label={t('choice.option', { n: index + 1 })}
                value={item.text}
                maxLength={L.itemTextMax}
                errorMessage={messages.get(`${pointer}/options/${index}/text`)}
                onChange={(text) => setText(index, text)}
              />
            )}
          />
        </Field>
      </Field>
    </fieldset>
  );
}

export function OpenBody({ question: q, pointer, onChange, announce, messages }: BodyProps<Of<'OPEN_TEXT'>>) {
  const { t } = useTranslation('quiz-editor');
  return (
    <>
      <Field pointer={`${pointer}/placeholder`}>
        <TextField
          label={t('open.placeholder')}
          description={t('open.placeholderHint')}
          value={q.placeholder}
          maxLength={500}
          onChange={(placeholder) => onChange({ ...q, placeholder })}
        />
      </Field>
      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>{t('open.answers')}</legend>
        <Field pointer={`${pointer}/key/acceptableAnswers`}>
          <RowList
            kind="answer"
            items={q.answers}
            min={1}
            max={L.acceptableAnswersMax}
            movable={false}
            create={newItem}
            onChange={(answers) => onChange({ ...q, answers })}
            announce={announce}
            lead={(_, index) => <span className={styles.rowNumber}>{`${index + 1}.`}</span>}
            renderRow={(item, index) => (
              <RowInput
                pointer={`${pointer}/key/acceptableAnswers/${index}`}
                label={t('open.answer', { n: index + 1 })}
                value={item.text}
                maxLength={L.acceptableAnswerMax}
                errorMessage={messages.get(`${pointer}/key/acceptableAnswers/${index}`)}
                onChange={(text) =>
                  onChange({ ...q, answers: q.answers.map((a, i) => (i === index ? { ...a, text } : a)) })
                }
              />
            )}
          />
        </Field>
        <Field pointer={`${pointer}/key/exactMatch`}>
          <Checkbox
            label={t('open.exact')}
            description={t('open.exactHint')}
            checked={q.exactMatch}
            onChange={(exactMatch) => onChange({ ...q, exactMatch })}
          />
        </Field>
        <Field pointer={`${pointer}/requireDiacritics`}>
          <Checkbox
            label={t('open.diacritics')}
            description={t('open.diacriticsHint')}
            checked={q.requireDiacritics === true}
            onChange={(requireDiacritics) => onChange({ ...q, requireDiacritics })}
          />
        </Field>
      </fieldset>
    </>
  );
}

export function MatchingBody({ question: q, pointer, onChange, announce, messages }: BodyProps<Of<'MATCHING'>>) {
  const { t } = useTranslation('quiz-editor');
  const setSide = (index: number, side: 'left' | 'right', text: string) =>
    onChange({
      ...q,
      pairs: q.pairs.map((p, i): DraftPair => (i === index ? { ...p, [side]: { ...p[side], text } } : p)),
    });
  return (
    <fieldset className={styles.fieldset}>
      <legend className={styles.legend}>{t('matching.legend')}</legend>
      <p className={styles.hint}>{t('matching.hint')}</p>
      <Field pointer={`${pointer}/key/correctMatches`}>
        <Field pointer={`${pointer}/leftItems`}>
          <RowList
            kind="pair"
            items={q.pairs}
            min={L.itemsMin}
            max={L.itemsMax}
            movable
            create={newPair}
            onChange={(pairs) => onChange({ ...q, pairs })}
            announce={announce}
            lead={(_, index) => <span className={styles.rowNumber}>{`${index + 1}.`}</span>}
            renderRow={(pair, index) => (
              <div className={styles.pair}>
                <RowInput
                  pointer={`${pointer}/leftItems/${index}/text`}
                  label={t('matching.left', { n: index + 1 })}
                  value={pair.left.text}
                  maxLength={L.itemTextMax}
                  errorMessage={messages.get(`${pointer}/leftItems/${index}/text`)}
                  onChange={(text) => setSide(index, 'left', text)}
                />
                <RowInput
                  pointer={`${pointer}/rightItems/${index}/text`}
                  label={t('matching.right', { n: index + 1 })}
                  value={pair.right.text}
                  maxLength={L.itemTextMax}
                  errorMessage={messages.get(`${pointer}/rightItems/${index}/text`)}
                  onChange={(text) => setSide(index, 'right', text)}
                />
              </div>
            )}
          />
        </Field>
      </Field>
      {q.extraRight.length > 0 ? (
        <p className={styles.hint}>{t('matching.extra', { count: q.extraRight.length })}</p>
      ) : null}
    </fieldset>
  );
}

export function OrderingBody({ question: q, pointer, onChange, announce, messages }: BodyProps<Of<'ORDERING'>>) {
  const { t } = useTranslation('quiz-editor');
  return (
    <fieldset className={styles.fieldset}>
      <legend className={styles.legend}>{t('ordering.legend')}</legend>
      <p className={styles.hint}>{t('ordering.hint')}</p>
      <Field pointer={`${pointer}/items`}>
        <Field pointer={`${pointer}/key/correctOrder`}>
          <RowList
            kind="item"
            items={q.items}
            min={L.itemsMin}
            max={L.itemsMax}
            movable
            create={newItem}
            onChange={(items) => onChange({ ...q, items })}
            announce={announce}
            lead={(_, index) => <span className={styles.rowNumber}>{`${index + 1}.`}</span>}
            renderRow={(item, index) => (
              <RowInput
                pointer={`${pointer}/items/${index}/text`}
                label={t('ordering.item', { n: index + 1 })}
                value={item.text}
                maxLength={L.itemTextMax}
                errorMessage={messages.get(`${pointer}/items/${index}/text`)}
                onChange={(text) =>
                  onChange({ ...q, items: q.items.map((it, i) => (i === index ? { ...it, text } : it)) })
                }
              />
            )}
          />
        </Field>
      </Field>
    </fieldset>
  );
}
