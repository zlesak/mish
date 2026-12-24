import { useId, useRef, type ReactNode } from 'react';
import {
  useGetMyLearningSummary,
  type LearningRecommendation,
  type LearningSummary,
  type WeakSpot,
} from '@mish/api-client/analytics';
import { useFormat, useTranslation } from '@mish/i18n';
import { Notification, useRetryFocus } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { ScrollRegion } from '@mish/ui/scroll-region';
import actions from '../layout/actions.module.css';
import { Block, blockState, ButtonLink, Item } from '../dashboard/Block';
import dashboard from '../dashboard/Dashboard.module.css';
import { links } from '../dashboard/links';
import { paths } from '../paths';
import styles from './MyStudy.module.css';

/**
 * "Moje studium" of a student (AN-6, ADR 0008 R76): what they read, what to go back to, and how their latest results
 * compare with the quiz average. The page holds no privacy logic: the API sends only the caller's own data, names an area
 * only when the result may show the correct answers (AN-032) and sends an average only for at least 5 students, as a
 * 5-point band (AN-033) – this shows what it gets. The tone is a help to choose what to repeat, never a verdict: the
 * threshold is stated as a fact about the latest result and every list has a friendly empty state.
 */

/** The server's weak-spot threshold (AN-031), named in the texts only; the API decides who is below it. */
const WEAK_BELOW_PERCENT = 60;
/** Tips shown in the compact block of the overview. */
const COMPACT_TIPS = 3;

/** The one request (`retry: false`: a failed block shows its error with a retry, like the overview's blocks). */
export const useMyStudy = (enabled = true) => useGetMyLearningSummary({ query: { retry: false, enabled } });

/** The "Moje studium" section of the profile: its own heading, skeleton, error with a retry and the summary. */
export default function MyStudy() {
  const { t } = useTranslation('shell');
  const headingId = useId();
  const q = useMyStudy();
  // #441: once a pressed "Zkusit znovu" has brought the data, the keyboard goes to the heading (after one that failed
  // again, to the new button), not to <body>; nothing moves while it is pending (useRetryFocus).
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryFocus = useRetryFocus(!q.isError && q.data !== undefined, q.isError, headingRef);
  let body: ReactNode;
  if (q.isError)
    body = (
      <Notification
        tone="danger"
        title={t('profile.study.error.title')}
        action={
          <button
            type="button"
            className={`${actions.button} ${actions.secondary}`}
            id={retryFocus.retryId}
            onClick={(event) => retryFocus.arm(event.currentTarget, q.refetch())}
          >
            {t('profile.study.error.retry')}
          </button>
        }
      >
        {t('profile.study.error.text')}
      </Notification>
    );
  else if (q.data === undefined)
    body = (
      // Only the first time: asked again after an error, what is shown below stays.
      <div data-profile-waiting={q.errorUpdateCount === 0 || undefined}>
        <Skeleton label={t('profile.study.loading')} rows={3} />
      </div>
    );
  else body = <StudyFull summary={q.data} />;
  return (
    <section className={styles.panel} aria-labelledby={headingId}>
      <h2 id={headingId} ref={headingRef} tabIndex={-1}>
        {t('profile.study.title')}
      </h2>
      <p className={styles.lead}>{t('profile.study.lead')}</p>
      {body}
    </section>
  );
}

/** A recommendation as a row: what to do, and a link that says which row it belongs to. */
function Tip({ tip }: { tip: LearningRecommendation }) {
  const { t } = useTranslation('shell');
  if (tip.kind === 'chapter') {
    const action = t('profile.study.tips.chapterAction');
    return (
      <Item
        name={t('profile.study.tips.chapter', { name: tip.chapterName })}
        action={
          <ButtonLink
            href={links.chapter(tip.chapterId)}
            label={t('profile.study.tips.linkLabel', { action, name: tip.chapterName })}
          >
            {action}
          </ButtonLink>
        }
      />
    );
  }
  const action = t('profile.study.tips.areaAction');
  return (
    <Item
      name={t('profile.study.tips.area', { area: tip.area.areaName, model: tip.area.modelName })}
      action={
        <ButtonLink
          href={links.model(tip.area.modelId)}
          label={t('profile.study.tips.linkLabel', { action, name: tip.area.modelName })}
        >
          {action}
        </ButtonLink>
      }
    />
  );
}

function WeakSpotItem({ spot }: { spot: WeakSpot }) {
  const { t } = useTranslation('shell');
  const format = useFormat();
  const action = t('profile.study.weak.action');
  const areas = spot.areas?.map((a) => t('profile.study.weak.area', { area: a.areaName, model: a.modelName }));
  return (
    <Item
      name={spot.quizName}
      meta={[
        t('profile.study.weak.result', { percentage: format.percentage(spot.percentage, { wholeDown: true }) }),
        areas && areas.length > 0 ? t('profile.study.weak.areas', { areas: areas.join(', ') }) : null,
      ]
        .filter(Boolean)
        .join(' · ')}
      action={
        <ButtonLink
          href={links.quiz(spot.quizId)}
          label={t('profile.study.weak.linkLabel', { action, name: spot.quizName })}
        >
          {action}
        </ButtonLink>
      }
    />
  );
}

/** The whole summary, as sections with headings and tables (nothing is only a picture). */
export function StudyFull({ summary }: { summary: LearningSummary }) {
  const { t } = useTranslation('shell');
  const format = useFormat();
  const threshold = format.percentage(WEAK_BELOW_PERCENT);
  const readingId = useId();
  const tipsId = useId();
  const weakId = useId();
  const resultsId = useId();
  const captionId = useId();
  const { chapters, weakSpots, recommendations, quizAverages } = summary;
  const noChapters = chapters.inProgress === 0 && chapters.completed === 0;
  const tipsEmpty =
    quizAverages.length === 0
      ? t('profile.study.tips.emptyNone')
      : weakSpots.length === 0
        ? t('profile.study.tips.emptyGood', { threshold })
        : t('profile.study.tips.emptyNoTip');
  return (
    <div className={styles.sections}>
      <section aria-labelledby={tipsId} className={styles.section}>
        <h3 id={tipsId} className={styles.heading}>
          {t('profile.study.tips.title')}
        </h3>
        <p className={styles.hint}>{t('profile.study.tips.intro')}</p>
        {recommendations.length === 0 ? (
          <p className={styles.empty}>{tipsEmpty}</p>
        ) : (
          <ul className={dashboard.list}>
            {recommendations.map((tip) => (
              <Tip key={tipKey(tip)} tip={tip} />
            ))}
          </ul>
        )}
      </section>

      {weakSpots.length > 0 ? (
        <section aria-labelledby={weakId} className={styles.section}>
          <h3 id={weakId} className={styles.heading}>
            {t('profile.study.weak.title')}
          </h3>
          <p className={styles.hint}>{t('profile.study.weak.intro', { threshold })}</p>
          <ul className={dashboard.list}>
            {weakSpots.map((spot) => (
              <WeakSpotItem key={spot.quizId} spot={spot} />
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby={readingId} className={styles.section}>
        <h3 id={readingId} className={styles.heading}>
          {t('profile.study.reading.title')}
        </h3>
        {noChapters ? (
          <div className={styles.empty}>
            <p>{t('profile.study.reading.empty')}</p>
            <ButtonLink href={links.chapters}>{t('profile.study.reading.emptyAction')}</ButtonLink>
          </div>
        ) : (
          <dl className={styles.counts}>
            <div>
              <dt>{t('profile.study.reading.inProgress')}</dt>
              <dd>{chapters.inProgress}</dd>
            </div>
            <div>
              <dt>{t('profile.study.reading.completed')}</dt>
              <dd>{chapters.completed}</dd>
            </div>
          </dl>
        )}
      </section>

      <section aria-labelledby={resultsId} className={`${styles.section} ${styles.results}`}>
        <h3 id={resultsId} className={styles.heading}>
          {t('profile.study.results.title')}
        </h3>
        {quizAverages.length === 0 ? (
          <div className={styles.empty}>
            <p>{t('profile.study.results.empty')}</p>
            <ButtonLink href={links.quizzes}>{t('profile.study.results.emptyAction')}</ButtonLink>
          </div>
        ) : (
          <>
            <ScrollRegion aria-labelledby={captionId}>
              {/* The roles are named: a narrow window draws the table as blocks, which drops them in some browsers. */}
              <table role="table" className={`${styles.table} ${styles.pairs}`}>
                <caption id={captionId} className={styles.caption}>
                  {t('profile.study.results.caption')}
                </caption>
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      {t('profile.study.results.quiz')}
                    </th>
                    <th role="columnheader" scope="col" className={styles.number}>
                      {t('profile.study.results.own')}
                    </th>
                    <th role="columnheader" scope="col" className={styles.number}>
                      {t('profile.study.results.cohort')}
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {quizAverages.map((row) => (
                    <tr role="row" key={row.quizId}>
                      <th role="rowheader" scope="row">
                        {row.quizName}
                      </th>
                      <td role="cell" className={styles.number}>
                        <span aria-hidden="true" className={styles.cellLabel}>
                          {t('profile.study.results.own')}
                        </span>
                        <span>{format.percentage(row.own, { wholeDown: true })}</span>
                      </td>
                      <td role="cell" className={styles.number}>
                        <span aria-hidden="true" className={styles.cellLabel}>
                          {t('profile.study.results.cohort')}
                        </span>
                        <span>
                          {row.cohort === null
                            ? t('profile.study.results.fewData')
                            : t('profile.study.results.band', { from: row.cohort, to: row.cohort + 5 })}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollRegion>
            <p className={styles.hint}>{t('profile.study.results.hint')}</p>
          </>
        )}
      </section>
    </div>
  );
}

/** The short form for the overview (`/dashboard`): the two counts, the first tips and a link to the whole of it. */
export function StudyCompact({ summary }: { summary: LearningSummary }) {
  const { t } = useTranslation('shell');
  const tips = summary.recommendations.slice(0, COMPACT_TIPS);
  return (
    <>
      <p className={styles.line}>
        {t('profile.study.compact.counts', {
          inProgress: summary.chapters.inProgress,
          completed: summary.chapters.completed,
        })}
      </p>
      {tips.length > 0 ? (
        <ul className={dashboard.list}>
          {tips.map((tip) => (
            <Tip key={tipKey(tip)} tip={tip} />
          ))}
        </ul>
      ) : null}
      <a className={dashboard.more} href={paths.profile}>
        {t('profile.study.compact.more')}
      </a>
    </>
  );
}

/** Nothing to show yet: no chapter read and no quiz finished. */
export const studyIsEmpty = (s: LearningSummary): boolean =>
  s.chapters.inProgress === 0 && s.chapters.completed === 0 && s.quizAverages.length === 0;

/**
 * A tip is told apart by what it points to (a chapter, or an area of a model), never by its place in the list. The API
 * gives each chapter and each area of a model at most one tip (AN-031), so the key is unique; `:` cannot occur in an
 * id, so a model id with `-` never runs into the area name.
 */
const tipKey = (tip: LearningRecommendation): string =>
  tip.kind === 'chapter' ? `chapter:${tip.chapterId}` : `area:${tip.area.modelId}:${tip.area.areaName}`;

/** The block of the overview: its own state (R55), the compact summary, an encouraging empty state. */
export function StudyBlock({ query }: { query: ReturnType<typeof useMyStudy> }) {
  const { t } = useTranslation('shell');
  return (
    <Block
      title={t('profile.study.compact.title')}
      state={blockState([query], () => query.data!)}
      isEmpty={studyIsEmpty}
      empty={
        <>
          <p>{t('profile.study.compact.empty')}</p>
          <ButtonLink href={links.chapters}>{t('profile.study.reading.emptyAction')}</ButtonLink>
        </>
      }
    >
      {(summary) => <StudyCompact summary={summary} />}
    </Block>
  );
}
