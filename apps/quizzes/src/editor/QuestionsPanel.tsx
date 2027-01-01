import { useId, useState } from 'react';
import { useTranslation } from '@mish/i18n';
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
    'announce' | 'addQuestion' | 'removeQuestion' | 'duplicateQuestion' | 'moveQuestion'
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
  return (
    <section className={styles.questions} aria-labelledby={titleId}>
      <div className={styles.panelHead}>
        <h2 id={titleId} className={styles.panelTitle}>
          {t('questions.title')}
        </h2>
        <span className={styles.muted}>{t('bar.summary', { questions: total, points: props.points })}</span>
      </div>
      {questionsError ? <p className={styles.error}>{questionsError}</p> : null}
      {total === 0 ? <p className={styles.muted}>{t('questions.empty')}</p> : null}
      {questions.map((question, index) => (
        <QuestionCard
          key={question.uid}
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
          onMove={(to) => actions.moveQuestion(index, to)}
          onChooseModel={() => props.onChooseModel(question.uid)}
          onToggleScene={() => form.toggleScene(question.uid)}
        />
      ))}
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
