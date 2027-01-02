import { useId, useRef } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { AddQuestion } from './AddQuestion';
import { questionOf, type EditorFinding } from './check';
import type { DraftQuestion } from './draft';
import { ADD_ANCHOR, Field } from './fields';
import { FIELD_POINTER, QuestionCard } from './QuestionCard';
import type { useEditorFocus } from './useEditorFocus';
import type { LoadedModel } from './useModels';
import type { useQuizDraft } from './useQuizDraft';
import type { Subchapters } from './useSubchapters';
import styles from './Editor.module.css';

export interface QuestionsPanelProps {
  form: ReturnType<typeof useQuizDraft>;
  /** The changes that are announced and move the keyboard. */
  actions: Pick<
    ReturnType<typeof useEditorFocus>,
    'announce' | 'removeQuestion' | 'duplicateQuestion' | 'moveQuestion' | 'addQuestion' | 'undoChange' | 'open'
  >;
  /** Every question, or only the chosen one. */
  whole: boolean;
  /** The outline is a panel one press away: its ways of taking back and adding are not in sight. */
  narrow: boolean;
  outlineOpen: boolean;
  /** What the check says of each question, by position. */
  faulty: ReadonlySet<number>;
  /** Findings shown after a refused save: all of them, and their texts by pointer. */
  shown: readonly EditorFinding[];
  messages: ReadonlyMap<string, string>;
  models: ReadonlyMap<string, LoadedModel>;
  /** The subchapters of the quiz's chapter, for "Vysvětlení v textu". */
  places: Subchapters;
  onChooseModel: (uid: string) => void;
}

/** The questions of the quiz beside its outline: the chosen one, or all of them. */
export function QuestionsPanel(props: QuestionsPanelProps) {
  const { form, actions, whole, narrow, faulty, shown, messages, models } = props;
  const { questions } = form.draft;
  const { current, undo, scenes, pickedNames } = form;
  const { t } = useTranslation('quiz-editor');
  const titleId = `${useId()}-questions`;
  const total = questions.length;
  const cardFindings = (index: number) =>
    shown.filter((f) => questionOf(f.pointer) === index && !FIELD_POINTER.test(f.pointer));
  const questionsError = messages.get('/questions');
  // Where the question was taken from, or where the moved one is now.
  const undoAt = !undo
    ? -1
    : undo.kind === 'removed'
      ? Math.min(undo.index, total)
      : questions.findIndex((q) => q.uid === undo.uid);
  // With the outline out of sight the way back stands here; else at its row there.
  const undoNotice =
    undo && narrow && !props.outlineOpen ? (
      <p className={styles.undo}>
        {undo.kind === 'removed'
          ? t('announce.removed', { n: undo.index + 1 })
          : t('announce.moved', { n: undoAt + 1, total })}{' '}
        <Button variant="quiet" onPress={() => actions.undoChange('card')}>
          {t('questions.undo')}
        </Button>
      </p>
    ) : null;

  const card = (question: DraftQuestion, index: number) => (
    <QuestionCard
      question={question}
      index={index}
      total={total}
      faulty={faulty.has(index)}
      messages={messages}
      places={props.places}
      cardFindings={cardFindings(index)}
      model={question.type === 'TEXTURE_CLICK' ? models.get(question.modelId) : undefined}
      pickedName={question.type === 'TEXTURE_CLICK' ? pickedNames[question.modelId] : undefined}
      sceneOpen={scenes.includes(question.uid)}
      announce={actions.announce}
      onChange={(next) => form.changeQuestion(question.uid, next)}
      onRemove={() => actions.removeQuestion(index, 'card')}
      onDuplicate={() => actions.duplicateQuestion(index)}
      areaCleared={form.cleared.includes(question.uid)}
      onMove={(to, control) => actions.moveQuestion(index, to, 'card', control)}
      onChooseModel={() => props.onChooseModel(question.uid)}
      onToggleScene={() => form.toggleScene(question.uid)}
    />
  );
  const at = questions.findIndex((q) => q.uid === current);

  return (
    <section className={styles.questions} aria-labelledby={titleId}>
      <h2 id={titleId} className={styles.visuallyHidden}>
        {t('questions.title')}
      </h2>
      {questionsError ? <p className={styles.error}>{questionsError}</p> : null}
      {total === 0 ? <p className={styles.muted}>{t('questions.empty')}</p> : null}
      {whole ? (
        <>
          {questions.map((question, index) => (
            // The question the keyboard is in is the one marked in the outline.
            <div key={question.uid} className={styles.questions} onFocus={() => form.show(question.uid)}>
              {index === undoAt ? undoNotice : null}
              {card(question, index)}
            </div>
          ))}
          {undoAt === total ? undoNotice : null}
        </>
      ) : (
        <>
          {undoNotice}
          {at < 0 ? null : <div key={current}>{card(questions[at]!, at)}</div>}
        </>
      )}
      {narrow && total === 0 ? (
        <Field pointer={ADD_ANCHOR}>
          <AddQuestion total={total} onAdd={actions.addQuestion} />
        </Field>
      ) : null}
      {whole ? null : <Steps questions={questions} at={at} onOpen={actions.open} />}
    </section>
  );
}

/** "Předchozí" and "Další" under the chosen question; before the first stand the name and the settings. */
function Steps({
  questions,
  at,
  onOpen,
}: {
  questions: readonly DraftQuestion[];
  /** -1: the name and the settings. */
  at: number;
  onOpen: (uid: string | null, stay: boolean) => void;
}) {
  const { t } = useTranslation('quiz-editor');
  const rootRef = useRef<HTMLDivElement>(null);
  const step = (by: -1 | 1) => {
    const to = at + by;
    if (to < -1 || to >= questions.length) return <span />;
    const name = to < 0 ? t('basics.title') : t('card.label', { n: to + 1 });
    return (
      <Button
        variant="quiet"
        data-step={by}
        aria-label={by < 0 ? t('steps.previousOf', { name }) : t('steps.nextOf', { name })}
        onPress={() => {
          onOpen(to < 0 ? null : questions[to]!.uid, true);
          // At an end the button is gone: the keyboard goes to the other one.
          requestAnimationFrame(() => {
            const find = (step: number) => rootRef.current?.querySelector<HTMLElement>(`[data-step="${step}"]`);
            (find(by) ?? find(-by))?.focus();
          });
        }}
      >
        <span aria-hidden="true">{by < 0 ? '‹ ' : ''}</span>
        {name}
        <span aria-hidden="true">{by > 0 ? ' ›' : ''}</span>
      </Button>
    );
  };
  return (
    <div ref={rootRef} className={styles.steps}>
      {step(-1)}
      {step(1)}
    </div>
  );
}
