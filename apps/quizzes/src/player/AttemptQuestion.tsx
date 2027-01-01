// The question on screen: its number, type, points and state, what is asked and the controls of its type (questions.tsx).
import type { ReactNode } from 'react';
import { useTranslation, type TFunction } from '@mish/i18n';
import type { AttemptQuestion as Question, StudentAnswer } from '@mish/api-client/assessment';
import { useTypeLabel } from './labels';
import { QuestionInput } from './questions';
import type { AnswerSaver } from './saves';
import { reachScrolled } from './sceneStage';
import styles from './Player.module.css';

/** Matching answered in part ("Rozpracováno 2 ze 3"): pairs chosen of left items. */
function partial(question: Question, answer: StudentAnswer | undefined): { done: number; total: number } | null {
  if (question.type !== 'MATCHING' || answer?.type !== 'MATCHING') return null;
  const done = Object.keys(answer.matches).length;
  const total = question.leftItems.length;
  return done > 0 && done < total ? { done, total } : null;
}

function stateTag(t: TFunction<'quiz-player'>, saver: AnswerSaver, question: Question) {
  const id = question.questionId;
  if (!saver.isAnswered(id)) return { text: t('player.state.unanswered'), tone: 'none' as const };
  if (saver.isRefused(id)) return { text: t('player.state.refused'), tone: 'todo' as const };
  const p = partial(question, saver.answer(id));
  return p
    ? { text: t('player.state.partial', p), tone: 'todo' as const }
    : { text: t('player.state.answered'), tone: 'done' as const };
}

export function AttemptQuestion({
  question,
  total,
  saver,
  disabled,
  saveState,
}: {
  question: Question;
  total: number;
  saver: AnswerSaver;
  /** The quiz is being handed in, or is over. */
  disabled: boolean;
  /** Stands here unless the bar or the foot has it. */
  saveState: ReactNode;
}) {
  const { t } = useTranslation('quiz-player');
  const typeLabel = useTypeLabel();
  const tag = stateTag(t, saver, question);
  const id = question.questionId;
  return (
    <fieldset data-question="" className={styles.card} disabled={disabled}>
      <legend data-head="" id="quiz-step" tabIndex={-1} className={styles.legend}>
        <span className={styles.meta}>
          <span>{t('player.heading', { n: question.number, total })}</span>
          <span>{typeLabel(question.type)}</span>
          <span>{t('points', { count: question.points })}</span>
          <span className={styles.spacer} />
          <span className={styles.tag} data-tone={tag.tone}>
            {tag.text}
          </span>
        </span>
        <span key={id} ref={reachScrolled} className={styles.prompt} data-prompt="">
          {question.questionText}
        </span>
      </legend>
      {question.type === 'SINGLE_CHOICE' ? <p className={styles.hint}>{t('player.single.hint')}</p> : null}
      {question.type === 'MULTIPLE_CHOICE' ? <p className={styles.hint}>{t('player.multiple.hint')}</p> : null}
      {question.type === 'MATCHING' ? <p className={styles.hint}>{t('player.matching.hint')}</p> : null}
      {question.type === 'ORDERING' ? <p className={styles.hint}>{t('player.ordering.hint')}</p> : null}
      <QuestionInput
        question={question}
        answer={saver.answer(id)}
        onChange={(answer) => saver.set(id, answer)}
        onDraft={(answer) => saver.draft(id, answer)}
        onFlush={() => saver.flush(id)}
        disabled={disabled}
      />
      {saveState}
    </fieldset>
  );
}
