// The summary before handing in: what has no answer yet, with the way to each of those questions (ASM-024/025).
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import type { AttemptQuestion } from '@mish/api-client/assessment';
import styles from './Player.module.css';

export function AttemptSummary({
  questions,
  missing,
  onGo,
}: {
  questions: readonly AttemptQuestion[];
  /** The questions without an answer. */
  missing: readonly AttemptQuestion[];
  onGo: (index: number) => void;
}) {
  const { t } = useTranslation('quiz-player');
  return (
    <section className={styles.card} data-tone={missing.length > 0 ? 'warning' : 'success'} aria-labelledby="quiz-step">
      <h2 id="quiz-step" tabIndex={-1} className={styles.h2}>
        {missing.length > 0
          ? t('player.summary.missingTitle', { count: missing.length })
          : t('player.summary.doneTitle', { count: questions.length })}
      </h2>
      <p className={styles.text}>
        {missing.length > 0 ? t('player.summary.missingText') : t('player.summary.doneText')}
      </p>
      {missing.length > 0 ? (
        <ul className={styles.missing}>
          {missing.map((q) => (
            <li key={q.questionId} className={styles.missingRow}>
              <Button variant="secondary" onPress={() => onGo(questions.indexOf(q))}>
                {t('player.summary.goTo', { n: q.number })}
              </Button>
              <span className={styles.missingText}>{q.questionText}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
