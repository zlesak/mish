import { useId } from 'react';
import { useGetChapterReach, type ChapterReachSubchaptersItem } from '@mish/api-client/analytics';
import { useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { ScrollRegion } from '@mish/ui/scroll-region';
import { useProblemText } from '../common/problem';
import styles from './ReachPanel.module.css';

/**
 * "Dosah kapitoly" under the text for whoever manages the chapter (AN-5, ADR 0008 R75 point 3): how many students opened
 * and finished each subchapter and the median reading time (with the time not measured only who finished, AN-047). The page holds no privacy logic: the API sends nothing below
 * 5 students (not even the count, R91) and a `null` for any figure that would identify someone (AN-026), and this shows
 * what it gets, as a table first (the bars are only for the eye, `aria-hidden`). It is a group trend, not an assessment
 * of a student.
 */
export default function ReachPanel({ chapterId }: { chapterId: string }) {
  const { t } = useTranslation('analytics');
  const problemText = useProblemText();
  const captionId = useId();
  const reach = useGetChapterReach(chapterId, { query: { enabled: chapterId !== '', retry: false } });
  const data = reach.data;
  // Below 5 students the API sends no count at all, 0 included (R91): then there is nothing to show but "Zatím málo dat".
  const learners = data?.sufficient ? data.learnerCount : null;
  return (
    <section aria-labelledby="reach-title" className={styles.panel}>
      <h2 id="reach-title" className={styles.title}>
        {t('reach.title')}
      </h2>
      <p className={styles.intro}>
        {data?.readingTimeMeasured === false ? t('reach.introWithoutTime') : t('reach.intro')}
      </p>
      {data ? (
        <>
          {learners === null ? null : <p className={styles.count}>{t('reach.learners', { count: learners })}</p>}
          {learners === null ? (
            <Notification tone="info" title={t('reach.insufficient.title')}>
              {t('reach.insufficient.text')}
            </Notification>
          ) : data.subchapters.length === 0 ? (
            <p>{t('reach.noSubchapters')}</p>
          ) : (
            <ScrollRegion aria-labelledby={captionId}>
              <table className={styles.table}>
                <caption id={captionId} className={styles.caption}>
                  {data.readingTimeMeasured ? t('reach.caption') : t('reach.captionWithoutTime')}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{t('reach.subchapter')}</th>
                    {data.readingTimeMeasured ? (
                      <th scope="col" className={styles.number}>
                        {t('reach.opened')}
                      </th>
                    ) : null}
                    <th scope="col" className={styles.number}>
                      {t('reach.completed')}
                    </th>
                    <th scope="col">
                      <span className={styles.visuallyHidden}>{t('reach.chart')}</span>
                    </th>
                    {data.readingTimeMeasured ? (
                      <th scope="col" className={styles.number}>
                        {t('reach.median')}
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {data.subchapters.map((s) => (
                    <SubchapterRow key={s.subchapterId} s={s} total={learners} timed={data.readingTimeMeasured} />
                  ))}
                </tbody>
              </table>
            </ScrollRegion>
          )}
          {data.readingTimeMeasured ? null : <p>{t('reach.timeNotMeasured')}</p>}
        </>
      ) : reach.isError ? (
        <Notification tone="danger" title={t('reach.error')}>
          {problemText(reach.error)}
        </Notification>
      ) : (
        <Skeleton label={t('reach.loading')} rows={3} />
      )}
    </section>
  );
}

function SubchapterRow({ s, total, timed }: { s: ChapterReachSubchaptersItem; total: number; timed: boolean }) {
  const { t } = useTranslation('analytics');
  const hidden = (
    <>
      <span aria-hidden="true">{t('reach.hidden')}</span>
      <span className={styles.visuallyHidden}>{t('reach.hiddenText')}</span>
    </>
  );
  // The reading time as a person reads it: seconds under a minute, else minutes and seconds.
  const seconds = s.medianDwellMs === null ? 0 : Math.round(s.medianDwellMs / 1000);
  const dwell =
    seconds < 60
      ? t('reach.durationSeconds', { seconds })
      : t('reach.durationMinutes', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 });
  return (
    <tr>
      <th scope="row">{s.title}</th>
      {timed ? (
        <td className={styles.number}>{s.opened === null ? hidden : t('reach.share', { count: s.opened, total })}</td>
      ) : null}
      <td className={styles.number}>
        {s.completed === null ? hidden : t('reach.share', { count: s.completed, total })}
      </td>
      <td className={styles.bar}>
        {s.completed === null ? null : (
          // The numbers beside it say it all: the bar is for the eye only.
          <meter min={0} max={total} value={s.completed} aria-hidden="true" tabIndex={-1} />
        )}
      </td>
      {timed ? <td className={styles.number}>{s.medianDwellMs === null ? hidden : dwell}</td> : null}
    </tr>
  );
}
