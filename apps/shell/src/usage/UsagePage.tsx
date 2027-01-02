import { useId, useRef, type ReactNode } from 'react';
import { useGetUseSummary, type UseSummary } from '@mish/api-client/analytics';
import { useFormat, useTranslation } from '@mish/i18n';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { ScrollRegion } from '@mish/ui/scroll-region';
import { Skeleton } from '@mish/ui/skeleton';
import actions from '../layout/actions.module.css';
import { ShellPage } from '../layout/ShellPage';
import { contentRows, csvFileName, downloadCsv, summaryCsv } from './csv';
import styles from './Usage.module.css';

/**
 * The administrator's summary of use (#1061, AN-071…AN-073): anonymous counts for the management, with the same numbers
 * as a CSV. A number about a group of fewer than `minStudents` students never arrives from the server.
 */
export function UsagePage() {
  const { t } = useTranslation('usage');
  const summary = useGetUseSummary({ query: { retry: false } });
  const headingRef = useRef<HTMLDivElement>(null);
  const retry = useRetryFocus(summary.data !== undefined, summary.isError, headingRef);
  return (
    <ShellPage title={t('title')}>
      <div ref={headingRef} tabIndex={-1} className={styles.page}>
        {summary.data ? (
          <Summary data={summary.data} />
        ) : summary.isError ? (
          <Notification
            tone="danger"
            title={t('error.title')}
            action={
              <button
                type="button"
                id={retry.retryId}
                className={`${actions.button} ${actions.secondary}`}
                onClick={(event) => retry.arm(event.currentTarget, summary.refetch())}
              >
                {t('error.retry')}
              </button>
            }
          >
            {t('error.text')}
          </Notification>
        ) : (
          <Skeleton label={t('loading')} rows={4} />
        )}
      </div>
    </ShellPage>
  );
}

/** A part of the summary under its heading; its table is named by that heading and scrolls if it must. */
function Part({ title, children }: { title: string; children: (headingId: string) => ReactNode }) {
  const headingId = useId();
  return (
    <div className={styles.part}>
      <h2 id={headingId}>{title}</h2>
      {children(headingId)}
    </div>
  );
}

function Table({ labelledBy, head, children }: { labelledBy: string; head: string[]; children: ReactNode }) {
  return (
    <ScrollRegion aria-labelledby={labelledBy}>
      <table className={styles.table} aria-labelledby={labelledBy}>
        <thead>
          <tr>
            {head.map((name, i) => (
              <th key={name} scope="col" className={i === 0 ? undefined : styles.number}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </ScrollRegion>
  );
}

function Summary({ data }: { data: UseSummary }) {
  const { t } = useTranslation('usage');
  const format = useFormat();
  const min = data.minStudents;
  const monthName = new Intl.DateTimeFormat(format.locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const month = (value: string) => monthName.format(new Date(`${value}-01T00:00:00Z`));
  const at = format.dateTime(data.computedAt);
  const { attempts, readChapters, courses } = data;
  const withheld = attempts.status === 'withheld' || courses.rows.some((c) => c.status === 'withheld');
  return (
    <>
      <div className={styles.part}>
        <p className={styles.text}>{t('period', { from: month(data.fromMonth), to: month(data.toMonth), at })}</p>
        <p className={styles.text}>{t('limit', { min })}</p>
        <p className={styles.text}>
          <button
            type="button"
            className={`${actions.button} ${actions.secondary}`}
            onClick={() => downloadCsv(csvFileName(t('fileName'), data.computedAt), summaryCsv(data, t, month, at))}
          >
            {t('download')}
          </button>
        </p>
      </div>
      <Part title={t('content.title')}>
        {(id) => (
          <Table labelledBy={id} head={[t('content.kind'), t('content.published'), t('content.drafts')]}>
            {contentRows(data.content, t).map((kind) => (
              <tr key={kind.name}>
                <th scope="row">{kind.name}</th>
                <td className={styles.number}>{format.number(kind.published)}</td>
                <td className={styles.number}>{format.number(kind.drafts)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Part>
      <Part title={t('months.title')}>
        {(id) => (
          <>
            <p className={styles.text}>{t('months.hint')}</p>
            <Table labelledBy={id} head={[t('months.month'), t('months.lastRequest'), t('months.quizStudents')]}>
              {data.months.map((m) => (
                <tr key={m.month}>
                  <th scope="row">{month(m.month)}</th>
                  <td className={styles.number}>{format.number(m.lastRequestPeople)}</td>
                  <td className={styles.number}>
                    {m.quizStudents === null ? t('fewer', { min }) : format.number(m.quizStudents)}
                  </td>
                </tr>
              ))}
            </Table>
          </>
        )}
      </Part>
      <Part title={t('attempts.title')}>
        {() => (
          <p className={styles.text}>
            {attempts.status === 'shown'
              ? format.number(attempts.count ?? 0)
              : attempts.status === 'few'
                ? t('fewerStudents', { min })
                : t('withheldHint', { min })}
          </p>
        )}
      </Part>
      <Part title={t('chapters.title')}>
        {(id) => (
          <>
            <p className={styles.text}>{t('chapters.hint')}</p>
            {readChapters.recording ? null : <p className={styles.text}>{t('chapters.off')}</p>}
            {readChapters.chapters.length === 0 ? (
              <p className={styles.text}>{t('chapters.empty', { min })}</p>
            ) : (
              <Table labelledBy={id} head={[t('chapters.name'), t('chapters.students')]}>
                {readChapters.chapters.map((c) => (
                  <tr key={c.chapterId}>
                    <th scope="row">{c.name}</th>
                    <td className={styles.number}>{format.number(c.students)}</td>
                  </tr>
                ))}
              </Table>
            )}
          </>
        )}
      </Part>
      <Part title={t('courses.title')}>
        {(id) => (
          <>
            <p className={styles.text}>{t('courses.hint')}</p>
            {courses.truncated ? <p className={styles.text}>{t('courses.truncated')}</p> : null}
            {withheld ? <p className={styles.text}>{t('withheldHint', { min })}</p> : null}
            {courses.rows.length === 0 ? (
              <p className={styles.text}>{t('courses.empty')}</p>
            ) : (
              <Table
                labelledBy={id}
                head={[t('courses.name'), t('courses.students'), t('courses.attempts'), t('courses.average')]}
              >
                {courses.rows.map((c) => (
                  <tr key={c.courseId}>
                    <th scope="row">{c.name}</th>
                    {c.status === 'shown' ? (
                      <>
                        <td className={styles.number}>{format.number(c.students ?? 0)}</td>
                        <td className={styles.number}>{format.number(c.attempts ?? 0)}</td>
                        <td className={styles.number}>{format.percentage(c.averagePercent ?? 0)}</td>
                      </>
                    ) : (
                      <td colSpan={3} className={styles.number}>
                        {c.status === 'few' ? t('fewerStudents', { min }) : t('withheld')}
                      </td>
                    )}
                  </tr>
                ))}
              </Table>
            )}
          </>
        )}
      </Part>
    </>
  );
}
