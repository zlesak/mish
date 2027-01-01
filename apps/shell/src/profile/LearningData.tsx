import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { failureOutcome } from '@mish/api-client';
import {
  getGetMyLearningDataQueryKey,
  getMyLearningData,
  useGetMyLearningData,
  useUpdateMyLearningPreferences,
  type LearningData as LearningDataBody,
} from '@mish/api-client/analytics';
import { useFormat, useTranslation } from '@mish/i18n';
import { announceLearningPreferences } from '@mish/learning/signal';
import { Checkbox } from '@mish/ui/checkbox';
import { Notification, useRetryFocus, type NotificationTone } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { ScrollRegion } from '@mish/ui/scroll-region';
import actions from '../layout/actions.module.css';
import { infoHref } from '../paths';
import styles from './MyStudy.module.css';

/**
 * "Data o mém učení" (AN-8, ADR 0008 R74; AN-050, AN-051): what MISH records about the student's use of it and why,
 * how many records of each kind there are, how long they are kept, whether collection is on, and the objection
 * (GDPR art. 21). The page holds no privacy logic: the server sends only the caller's own counts, stores the objection
 * and enforces it on every batch and in every aggregate. After the server saved a change the page announces it
 * (`@mish/learning/signal`), so the collectors of this page stop or start without a reload. The tone is factual: what
 * happens, what keeps working, that it can be taken back.
 */

/** The one request (`retry: false`: a failed section shows its error with a retry, like "Moje studium"). */
const useLearningData = () => useGetMyLearningData({ query: { retry: false } });

export default function LearningData() {
  const { t } = useTranslation('profile');
  const headingId = useId();
  const q = useLearningData();
  // #441: once a pressed "Zkusit znovu" has brought the data, the keyboard goes to the heading (after one that failed
  // again, to the new button), not to <body>; nothing moves while it is pending (useRetryFocus).
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryFocus = useRetryFocus(!q.isError && q.data !== undefined, q.isError, headingRef);
  let body: ReactNode;
  if (q.isError)
    body = (
      <Notification
        tone="danger"
        title={t('data.error.title')}
        action={
          <button
            type="button"
            className={`${actions.button} ${actions.secondary}`}
            id={retryFocus.retryId}
            onClick={(event) => retryFocus.arm(event.currentTarget, q.refetch())}
          >
            {t('data.error.retry')}
          </button>
        }
      >
        {t('data.error.text')}
      </Notification>
    );
  else if (q.data === undefined)
    body = (
      // Only the first time: asked again after an error, what is shown below stays.
      <div data-profile-waiting={q.errorUpdateCount === 0 || undefined}>
        <Skeleton label={t('data.loading')} rows={3} />
      </div>
    );
  else body = <DataFull data={q.data} />;
  return (
    <section className={styles.panel} aria-labelledby={headingId}>
      <h2 id={headingId} ref={headingRef} tabIndex={-1}>
        {t('data.title')}
      </h2>
      <p className={styles.lead}>{t('data.lead')}</p>
      <p className={styles.line}>
        <a href={infoHref('learning-analytics')}>{t('data.infoLink')}</a>
      </p>
      {body}
    </section>
  );
}

/** ICU select keys are identifiers: `chapter-opened` → `chapterOpened`. */
const selector = (category: string): string =>
  category.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

/**
 * Which collection state the text names (`other` = server and browser). A standing objection wins over the flags: the
 * browser of an objector sends nothing whatever `analytics.client` says (AN-050, DEVCR-AN-8 #2).
 */
function collectionState(data: LearningDataBody): 'off' | 'objection' | 'server' | 'all' | 'noReadingTime' {
  if (!data.collection.collect) return 'off';
  if (data.objection.objection) return 'objection';
  if (!data.collection.client) return 'server';
  return data.collection.readingTime ? 'all' : 'noReadingTime';
}

export function DataFull({ data }: { data: LearningDataBody }) {
  const { t } = useTranslation('profile');
  const format = useFormat();
  const recordsId = useId();
  const captionId = useId();
  const objectionId = useId();
  return (
    <div className={styles.sections}>
      <p className={styles.line}>{t('data.collection', { state: collectionState(data) })}</p>

      <section aria-labelledby={recordsId} className={`${styles.section} ${styles.results}`}>
        <h3 id={recordsId} className={styles.heading}>
          {t('data.records.title')}
        </h3>
        <ScrollRegion aria-labelledby={captionId}>
          {/* The roles are named: a narrow window draws the table as blocks, which drops them in some browsers. */}
          <table role="table" className={`${styles.table} ${styles.pairs}`}>
            <caption id={captionId} className={styles.caption}>
              {t('data.records.caption')}
            </caption>
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">
                  {t('data.records.kind')}
                </th>
                <th role="columnheader" scope="col">
                  {t('data.records.source')}
                </th>
                <th role="columnheader" scope="col" className={styles.number}>
                  {t('data.records.count')}
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {data.categories.map((row) => (
                <tr role="row" key={row.category}>
                  <th role="rowheader" scope="row">
                    {t('data.category', { category: selector(row.category) })}
                  </th>
                  <td role="cell">
                    <span aria-hidden="true" className={styles.cellLabel}>
                      {t('data.records.source')}
                    </span>
                    {t('data.tier', { tier: row.tier })}
                  </td>
                  <td role="cell" className={styles.number}>
                    <span aria-hidden="true" className={styles.cellLabel}>
                      {t('data.records.count')}
                    </span>
                    {/* AN-047: not measured is not "0 records"; older records are still counted. */}
                    {row.category === 'subchapter-dwell' && row.count === 0 && !data.collection.readingTime
                      ? t('data.records.notMeasured')
                      : format.number(row.count)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
        <p className={styles.hint}>
          {data.oldestRecord === null
            ? t('data.records.none')
            : t('data.records.oldest', { date: format.date(data.oldestRecord) })}{' '}
          {t('data.records.retention', { days: data.retentionDays })}
        </p>
      </section>

      <section aria-labelledby={objectionId} className={`${styles.section} ${styles.objection}`}>
        <h3 id={objectionId} className={styles.heading}>
          {t('data.objection.title')}
        </h3>
        <Objection state={data.objection} />
      </section>
    </div>
  );
}

/**
 * The objection as a checkbox that saves at once. Controlled by what the server answered: while saving, a further click
 * is ignored (the box is not disabled, which would drop the keyboard focus), after a failure it stays as it was. Saving,
 * saved and failed are said in one message between the box and its long description (no toast as well: it would be read
 * out twice). The message is one polite region that is always there, unseen while it says nothing.
 */
function Objection({ state }: { state: LearningDataBody['objection'] }) {
  const { t } = useTranslation('profile');
  const format = useFormat();
  const queryClient = useQueryClient();
  const mutation = useUpdateMyLearningPreferences();
  const [said, setSaid] = useState<{ text: string; tone: NotificationTone }>({ text: '', tone: 'info' });
  const say = (tone: NotificationTone, text: string) => setSaid({ tone, text });
  // The first sentence is the title of the message, the others are its text.
  const [title = '', ...rest] = said.text.split(/(?<=\.) /);
  /** #679: the data is being read after a lost answer: still saving, so nothing else is sent. */
  const readingRef = useRef(false);
  const offline = t('data.objection.offline');
  useEffect(() => {
    const back = () => setSaid((now) => (now.text === offline ? { text: '', tone: 'info' } : now));
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [offline]);
  const change = (objection: boolean) => {
    if (mutation.isPending || readingRef.current) return;
    // Offline before anything is sent: React Query would hold the change and send it on its own later.
    if (!navigator.onLine) return say('danger', offline);
    say('info', t('data.objection.saving'));
    const done = (saved: LearningDataBody['objection']) => {
      queryClient.setQueryData<LearningDataBody>(getGetMyLearningDataQueryKey(), (old) =>
        old === undefined ? old : { ...old, objection: saved },
      );
      announceLearningPreferences(saved.objection);
      say('success', saved.objection ? t('data.objection.saved') : t('data.objection.withdrawn'));
    };
    mutation.mutate(
      { data: { objection } },
      {
        onSuccess: done,
        onError: (error) => {
          if (failureOutcome(error) !== 'unanswered') return say('danger', t('data.objection.failed'));
          // #679: the change may be saved all the same; the server's data tells.
          readingRef.current = true;
          void getMyLearningData()
            // eslint-disable-next-line mish/no-dropped-rejection -- no data is the unknown outcome said below
            .catch(() => undefined)
            .then((now) => {
              readingRef.current = false;
              if (now?.objection.objection === objection) done(now.objection);
              else say('danger', t('data.objection.unknown'));
            });
        },
      },
    );
  };
  return (
    <>
      <Checkbox
        label={t('data.objection.label')}
        description={t('data.objection.effect')}
        checked={state.objection}
        onChange={change}
        note={
          <div className={said.text ? undefined : styles.unsaid}>
            <Notification tone={said.tone} live="polite" title={title}>
              {rest.join(' ')}
            </Notification>
          </div>
        }
      />
      {state.objection && state.since !== null ? (
        <p className={styles.hint}>{t('data.objection.since', { date: format.date(state.since) })}</p>
      ) : null}
    </>
  );
}
