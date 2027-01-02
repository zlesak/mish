// A scored quiz step by step: the score first, then question after question with the outcome. For the result of an
// attempt (QuizResultPage) and of a trial (trial/TrialPage).
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { gradeOf, passPercentOf } from '@mish/quiz-core';
import { useFormat, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import type { RemotePageProps } from '@mish/mf-config/contract';
import type { QuizResult } from '@mish/api-client/assessment';
import { chapterHref } from '../common/chapter-link';
import { AttemptColumns } from '../player/AttemptColumns';
import { ResultItem } from './ResultItem';
import styles from '../player/Player.module.css';

type Scored = Pick<
  QuizResult,
  | 'items'
  | 'percentage'
  | 'totalScore'
  | 'maxScore'
  | 'passPercent'
  | 'chapterId'
  | 'chapterName'
  | 'showsCorrectAnswers'
>;

export function ResultScreen({
  Page,
  title,
  resultKey,
  stepInAddress = false,
  result,
  note,
  submittedAt,
  attemptNumber,
  notes,
  actions,
}: {
  Page: ComponentType<RemotePageProps>;
  title: string;
  /** Another result in the same place starts at its summary. */
  resultKey: string;
  /** The place is kept as `?question=`, so browser Back from a link leads to the same question. */
  stepInAddress?: boolean;
  result: Scored;
  /** Stands under the name, at every step. */
  note: ReactNode;
  submittedAt?: string | undefined;
  attemptNumber?: number | undefined;
  /** Below the score. */
  notes: ReactNode;
  /** The links and buttons at the end of the summary. */
  actions: ReactNode;
}) {
  const { t } = useTranslation('quiz-player');
  const format = useFormat();
  const [shown, setShown] = useState({ resultKey, step: 0 });
  const [params, setParams] = useSearchParams();
  const asked = Number(params.get('question'));
  const step = stepInAddress
    ? Number.isInteger(asked) && asked > 0 && asked <= result.items.length
      ? asked
      : 0
    : shown.resultKey === resultKey
      ? shown.step
      : 0;
  const focusStepRef = useRef(false);
  const numbersRef = useRef<HTMLElement>(null);
  useEffect(() => {
    // The current number in sight, where the numbers scroll sideways.
    const current = numbersRef.current?.querySelector<HTMLElement>('[aria-current="step"]');
    const list = numbersRef.current;
    if (current && list) list.scrollLeft = current.offsetLeft - list.clientWidth / 2 + current.offsetWidth / 2;
    if (!focusStepRef.current) return;
    focusStepRef.current = false;
    document.getElementById('quiz-step')?.focus();
  }, [step]);

  const items = result.items;
  const total = items.length;
  const correctCount = items.filter((i) => i.outcome === 'correct').length;
  const toPractice = items.map((item, index) => ({ item, index })).filter(({ item }) => item.outcome !== 'correct');
  const passPercent = passPercentOf(result.passPercent);
  const grade = gradeOf(result, passPercent);
  const gradeText =
    grade === 'excellent'
      ? t('result.grade.excellent')
      : grade === 'good'
        ? t('result.grade.good')
        : grade === 'passed'
          ? t('result.grade.passed')
          : t('result.grade.failed');
  const goTo = (index: number) => {
    focusStepRef.current = true;
    if (!stepInAddress) return setShown({ resultKey, step: index });
    const next = new URLSearchParams(params);
    if (index === 0) next.delete('question');
    else next.set('question', String(index));
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const stepLabel = (outcome: string, n: number) =>
    outcome === 'correct'
      ? t('result.stepCorrect', { n })
      : outcome === 'incorrect'
        ? t('result.stepIncorrect', { n })
        : t('result.stepUnanswered', { n });
  const mark = (outcome: string) => (outcome === 'correct' ? '✓' : outcome === 'incorrect' ? '✗' : '–');
  const item = step === 0 ? undefined : items[step - 1];

  return (
    <Page
      title={title}
      sceneContent={(heading) => (
        <AttemptColumns
          bar={
            <>
              <div className={styles.barName}>
                {heading}
                {note}
              </div>
              <nav ref={numbersRef} aria-label={t('result.parts')} className={styles.barNumbers}>
                <ol className={styles.steps}>
                  <li>
                    <button
                      type="button"
                      className={styles.step}
                      aria-current={step === 0 ? 'step' : undefined}
                      aria-label={t('result.summaryStep')}
                      onClick={() => goTo(0)}
                    >
                      {t('result.summaryShort')}
                    </button>
                  </li>
                  {items.map((item, index) => (
                    <li key={item.questionId}>
                      <button
                        type="button"
                        className={styles.step}
                        data-outcome={item.outcome}
                        aria-current={step === index + 1 ? 'step' : undefined}
                        aria-label={stepLabel(item.outcome, index + 1)}
                        onClick={() => goTo(index + 1)}
                      >
                        <span className={styles.stepNumber}>{index + 1}</span>
                        <span className={styles.stepMark}>{mark(item.outcome)}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </nav>
              {/* The summary has the score large. */}
              {item ? (
                <div className={styles.barActions}>
                  <p className={styles.barScore}>
                    <strong>{format.percentage(result.percentage, { score: { passPercent } })}</strong>{' '}
                    <span>{t('result.totalScoreValue', { score: result.totalScore, max: result.maxScore })}</span>
                  </p>
                </div>
              ) : null}
            </>
          }
          messages={null}
          model={item?.question.type === 'TEXTURE_CLICK' ? item.questionId : null}
          quizModel={items.some((i) => i.question.type === 'TEXTURE_CLICK')}
          foot={
            <div className={styles.stepButtons}>
              <Button variant="secondary" isDisabled={step === 0} onPress={() => goTo(step - 1)}>
                {t('result.previous')}
              </Button>
              <span className={styles.muted}>
                {step === 0 ? t('result.summaryShort') : t('result.position', { n: step, total })}
              </span>
              <Button isDisabled={step === total} onPress={() => goTo(step + 1)}>
                {t('result.next')}
              </Button>
            </div>
          }
        >
          {step === 0 ? (
            <section className={styles.card} aria-labelledby="quiz-step">
              <h2 id="quiz-step" tabIndex={-1} className={styles.h2}>
                {t('result.score')}
              </h2>
              <div className={styles.score}>
                <span className={styles.scoreBig}>
                  {format.percentage(result.percentage, { score: { passPercent } })}
                </span>
                <span className={styles.prompt}>{gradeText}</span>
                <span className={styles.muted}>
                  {t('result.passMark', { percent: format.percentage(passPercent) })}
                </span>
                <dl className={styles.params}>
                  <div>
                    <dt>{t('result.totalScore')}</dt>
                    <dd>{t('result.totalScoreValue', { score: result.totalScore, max: result.maxScore })}</dd>
                  </div>
                  <div>
                    <dt>{t('result.correctCount')}</dt>
                    <dd>{t('result.correctCountValue', { correct: correctCount, total })}</dd>
                  </div>
                  {submittedAt ? (
                    <div>
                      <dt>{t('result.submittedAt')}</dt>
                      <dd>{format.dateTime(submittedAt)}</dd>
                    </div>
                  ) : null}
                  {result.chapterName ? (
                    <div>
                      <dt>{t('result.chapter')}</dt>
                      <dd>
                        {result.chapterId ? (
                          <Link to={chapterHref(result.chapterId)}>{result.chapterName}</Link>
                        ) : (
                          result.chapterName
                        )}
                      </dd>
                    </div>
                  ) : null}
                  {attemptNumber ? (
                    <div>
                      <dt>{t('result.attempt')}</dt>
                      <dd>{attemptNumber}</dd>
                    </div>
                  ) : null}
                </dl>
              </div>
              {notes}
              {!result.showsCorrectAnswers ? (
                <Notification tone="info" live="off" title={t('result.hiddenTitle')}>
                  {t('result.hiddenText')}
                </Notification>
              ) : null}
              {toPractice.length > 0 ? (
                <>
                  <h3 className={styles.h2}>{t('result.practice')}</h3>
                  <ul className={styles.missing}>
                    {toPractice.map(({ item, index }) => (
                      <li key={item.questionId} className={styles.missingRow}>
                        <Button variant="secondary" onPress={() => goTo(index + 1)}>
                          {t('player.summary.goTo', { n: index + 1 })}
                        </Button>
                        <span className={styles.missingText}>{item.question.questionText}</span>
                        <span className={styles.tag} data-tone={item.outcome}>
                          {item.outcome === 'incorrect'
                            ? t('result.outcome.incorrect')
                            : t('result.outcome.unanswered')}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              <div className={styles.actionsRow}>{actions}</div>
            </section>
          ) : (
            <ResultItem
              item={items[step - 1]!}
              number={step}
              total={total}
              chapter={result.chapterId ? { id: result.chapterId, name: result.chapterName ?? '' } : undefined}
            />
          )}
        </AttemptColumns>
      )}
    />
  );
}
