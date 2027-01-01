import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { startDrag } from '@mish/remote-kit/drag-order';
import { QUESTION_TYPES, QUIZ_LIMITS, type QuestionType } from '@mish/quiz-core';
import { Button } from '@mish/ui/button';
import { questionOf, type EditorFinding } from './check';
import { Field, NativeSelect } from './fields';
import { typeLabel } from './findingText';
import { FIELD_POINTER, QuestionCard } from './QuestionCard';
import type { useEditorFocus } from './useEditorFocus';
import type { LoadedModel } from './useModels';
import type { useQuizDraft } from './useQuizDraft';
import styles from './Editor.module.css';

/** Where the keyboard goes when no question is left to take it. */
export const ADD_ANCHOR = 'add-question';

export interface QuestionsPanelProps {
  form: ReturnType<typeof useQuizDraft>;
  /** The changes that are announced and move the keyboard. */
  actions: Pick<
    ReturnType<typeof useEditorFocus>,
    'announce' | 'addQuestion' | 'removeQuestion' | 'duplicateQuestion' | 'moveQuestion' | 'undo' | 'undoChange'
  >;
  points: number;
  /** The questions Kontrola says something about, by position: true for wrong, false for only not filled in yet. */
  marks: ReadonlyMap<number, boolean>;
  /** Findings shown after a refused save: all of them, and their texts by pointer. */
  shown: readonly EditorFinding[];
  messages: ReadonlyMap<string, string>;
  models: ReadonlyMap<string, LoadedModel>;
  onChooseModel: (uid: string) => void;
}

/** The questions of the quiz: a card for each, and the way to add one. */
export function QuestionsPanel(props: QuestionsPanelProps) {
  const { form, actions, marks, shown, messages, models } = props;
  const { questions } = form.draft;
  const { expanded, scenes, pickedNames } = form;
  const { t } = useTranslation('quiz-editor');
  const titleId = `${useId()}-questions`;
  const [newType, setNewType] = useState<QuestionType>('SINGLE_CHOICE');
  const total = questions.length;
  const cardFindings = (index: number) =>
    shown.filter((f) => questionOf(f.pointer) === index && !FIELD_POINTER.test(f.pointer));
  const questionsError = messages.get('/questions');
  const listRef = useRef<HTMLElement>(null);
  const cards = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-question]') ?? []);
  // A drag outlasts the render it started in: at the release the question is found again by its id.
  const latestRef = useRef({ questions, actions });
  useLayoutEffect(() => {
    latestRef.current = { questions, actions };
  });
  const dropQuestion = (uid: string, to: number) => {
    const now = latestRef.current;
    const from = now.questions.findIndex((q) => q.uid === uid);
    if (from >= 0) now.actions.moveQuestion(from, to, 'title');
  };
  const { undo } = actions;
  // Where the question was taken from, or where the moved one is now.
  const undoAt = !undo
    ? -1
    : undo.kind === 'removed'
      ? Math.min(undo.index, total)
      : questions.findIndex((q) => q.uid === undo.uid);
  const undoNotice = (
    <p className={styles.undo}>
      {undo?.kind === 'removed'
        ? t('announce.removed', { n: undo.index + 1 })
        : t('announce.moved', { n: undoAt + 1, total })}{' '}
      <Button variant="quiet" onPress={actions.undoChange}>
        {t('questions.undo')}
      </Button>
    </p>
  );
  return (
    <section ref={listRef} className={styles.questions} aria-labelledby={titleId}>
      <div className={styles.panelHead}>
        <h2 id={titleId} className={styles.panelTitle}>
          {t('questions.title')}
        </h2>
        <span className={styles.muted}>{t('bar.summary', { questions: total, points: props.points })}</span>
      </div>
      {questionsError ? <p className={styles.error}>{questionsError}</p> : null}
      {total === 0 ? <p className={styles.muted}>{t('questions.empty')}</p> : null}
      {questions.map((question, index) => (
        <Fragment key={question.uid}>
          {index === undoAt ? undoNotice : null}
          <QuestionCard
            question={question}
            index={index}
            total={total}
            expanded={expanded.has(question.uid)}
            mark={marks.get(index)}
            messages={messages}
            cardFindings={cardFindings(index)}
            model={question.type === 'TEXTURE_CLICK' ? models.get(question.modelId) : undefined}
            pickedName={question.type === 'TEXTURE_CLICK' ? pickedNames[question.modelId] : undefined}
            sceneOpen={scenes.includes(question.uid)}
            announce={actions.announce}
            onChange={(next) => form.changeQuestion(question.uid, next)}
            onToggle={() => form.toggleCard(question.uid)}
            onRemove={() => actions.removeQuestion(index)}
            onDuplicate={() => actions.duplicateQuestion(index)}
            areaCleared={form.cleared.includes(question.uid)}
            onMove={(to, control) => actions.moveQuestion(index, to, control)}
            onDrag={(event) => startDrag(event, cards, index, (to) => dropQuestion(question.uid, to))}
            onChooseModel={() => props.onChooseModel(question.uid)}
            onToggleScene={() => form.toggleScene(question.uid)}
          />
        </Fragment>
      ))}
      {undoAt === total ? undoNotice : null}
      <Field pointer={ADD_ANCHOR}>
        <div className={styles.addPanel}>
          <div className={styles.addType}>
            <NativeSelect
              pointer="add-question-type"
              label={t('questions.add.type')}
              options={QUESTION_TYPES.map((type) => ({ id: type, label: typeLabel(t, type) }))}
              value={newType}
              onChange={(id) => setNewType(id as QuestionType)}
            />
          </div>
          <Button
            variant="secondary"
            isDisabled={total >= QUIZ_LIMITS.questionsMax}
            onPress={() => actions.addQuestion(newType)}
          >
            {t('questions.add.button')}
          </Button>
        </div>
      </Field>
    </section>
  );
}
