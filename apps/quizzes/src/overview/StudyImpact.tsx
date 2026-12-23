import { useId } from 'react';
import { useGetQuizStudyImpact, type StudyGroup } from '@mish/api-client/analytics';
import { isApiError } from '@mish/api-client';
import { useFormat, useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { ScrollRegion } from '@mish/ui/scroll-region';
import { useProblemText } from '../common/problem';
import styles from './Overview.module.css';

/**
 * "Studium a výsledek" of the quiz overview (AN-5, ADR 0008 R75 point 4; AN-029): the average of the first attempt of the
 * students who finished the quiz's chapter before it against the others, each average as a band of 5 points. The API
 * sends both groups or neither (each needs 5 students); here "neither" is the "Zatím málo dat" text. A table with the
 * bars as an `aria-hidden` addition; a trend of the group, not an assessment of a student.
 */
export default function StudyImpact({
  quizId,
  scoped = false,
}: {
  quizId: string;
  /**
   * The overview above is narrowed to a group / course (PV-5). Study impact never is (ADR 0009 R87 amendment, ADR 0008
   * R77: a group the teacher composes would difference one student's reading out), so it says it is the whole quiz.
   */
  scoped?: boolean;
}) {
  const { t } = useTranslation('quiz-results');
  const format = useFormat();
  const problemText = useProblemText('quiz-results');
  const captionId = useId();
  const query = useGetQuizStudyImpact(quizId, {
    // A secondary panel of the overview: any API answer (a 5xx too, never a 401) shows at once, only a network error is
    // asked again. Stricter than the shell default, so it cannot bring back a dismissed re-login (#410).
    // eslint-disable-next-line no-restricted-syntax -- stricter than retryUnlessRefused on purpose (see above)
    query: { retry: (count, error) => !isApiError(error) && count < 2 },
  });
  const data = query.data;
  const row = (label: string, group: StudyGroup) => (
    <tr>
      <th scope="row">{label}</th>
      <td className={styles.number}>{format.number(group.count)}</td>
      <td className={styles.number}>{t('overview.study.band', { from: group.average, to: group.average + 5 })}</td>
      <td className={styles.bar}>
        <meter min={0} max={100} value={group.average} aria-hidden="true" tabIndex={-1} />
      </td>
    </tr>
  );
  return (
    <section aria-labelledby="overview-study" className={styles.section}>
      <h2 id="overview-study" className={styles.h2}>
        {t('overview.study.title')}
      </h2>
      <p className={styles.note}>{t('overview.study.intro')}</p>
      {scoped && <p className={styles.note}>{t('overview.study.wholeQuiz')}</p>}
      {data ? (
        data.chapterId === null ? (
          <p className={styles.note}>{t('overview.study.noChapter')}</p>
        ) : data.readers === null || data.others === null ? (
          <Notification tone="info" title={t('overview.quality.notEnough')}>
            {t('overview.study.notEnough')}
          </Notification>
        ) : (
          <ScrollRegion className={styles.tableBox} aria-labelledby={captionId}>
            <table className={styles.table}>
              <caption id={captionId} className={styles.caption}>
                {t('overview.study.caption')}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{t('overview.study.group')}</th>
                  <th scope="col" className={styles.number}>
                    {t('overview.study.count')}
                  </th>
                  <th scope="col" className={styles.number}>
                    {t('overview.study.average')}
                  </th>
                  <th scope="col">
                    <span className={styles.visuallyHidden}>{t('overview.study.chart')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {row(t('overview.study.readers'), data.readers)}
                {row(t('overview.study.others'), data.others)}
              </tbody>
            </table>
          </ScrollRegion>
        )
      ) : query.isError ? (
        <Notification tone="danger" title={t('overview.study.error')}>
          {problemText(query.error)}
        </Notification>
      ) : (
        <Skeleton label={t('overview.study.loading')} rows={2} />
      )}
    </section>
  );
}
