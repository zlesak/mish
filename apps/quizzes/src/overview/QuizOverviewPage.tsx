import { useId, type ComponentType } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { isApiError } from '@mish/api-client';
import {
  useGetQuizResultsOverview,
  type QuizResultsOverview,
  type QuizResultsOverviewQuestionsItem,
} from '@mish/api-client/assessment';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { Button, linkButtonClass } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { usePageRetryFocus, LazySection, lazyRetry } from '@mish/ui/notification';
import { ScrollRegion } from '@mish/ui/scroll-region';
import { Skeleton } from '@mish/ui/skeleton';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { useProblemText } from '../common/problem';
import { EarlierMark, StrictMark } from './EarlierMark';
import { numbered } from './quality';
import styles from './Overview.module.css';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';

// "Kvalita otázek" and "Studium a výsledek" (AN-5) are their own chunks: the overview's first load does not grow.
const QuestionQuality = lazyRetry(() => import('./QuestionQuality'));
const StudyImpact = lazyRetry(() => import('./StudyImpact'));
// PV-5: Skupina / Kurz (select and the two lists) in a chunk of their own as well.
const OverviewScope = lazyRetry(() => import('./OverviewScope'));

/** ASM-078: below this many students the numbers of the overview may speak of a particular person. */
const FEW_STUDENTS = 5;

/** The group / course of the overview from the URL (`?group=`, `?course=`, PV-5): the API's groupId / courseId. */
function scopeParams(params: URLSearchParams): { groupId?: string; courseId?: string } {
  const groupId = params.get('group') ?? '';
  const courseId = params.get('course') ?? '';
  return { ...(groupId ? { groupId } : {}), ...(courseId ? { courseId } : {}) };
}

/** The quizzes remote's base path (apps/shell/src/remotes.ts) when App.tsx does not pass it. */
const BASE_PATH = '/quizzes';

/** Whether asking again could help: a quiz that is not there or is not yours stays so. */
const retryable = (error: unknown) => !(isApiError(error) && [400, 403, 404, 410].includes(error.status));

/**
 * `/quizzes/:quizId/results`: the teacher's overview of one quiz (#56, R49, board KvizVysledky): attempts, students,
 * average, the distribution by tenths and the success of every question. Counted by the API from the results (ASM-060);
 * the owner of the quiz and an admin may ask, anyone else gets the error here (the API answers 403, not a filtered
 * list). Tables first: the bars are only an addition for the eye and carry no information of their own.
 */
export function QuizOverviewPage({
  Page,
  basePath = BASE_PATH,
}: {
  Page: ComponentType<RemotePageProps>;
  basePath?: string;
}) {
  const { t } = useTranslation('quiz-results');
  const problemText = useProblemText('quiz-results');
  const { quizId = '' } = useParams();
  const viewer = useViewer();
  const [params, setParams] = useSearchParams();
  const scope = scopeParams(params);
  const scoped = scope.groupId !== undefined || scope.courseId !== undefined;
  const setScope = ({ group, course }: { group: string; course: string }) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of [
          ['group', group],
          ['course', course],
        ] as const)
          if (value) next.set(key, value);
          else next.delete(key);
        return next;
      },
      { replace: true },
    );
  const query = useGetQuizResultsOverview({ quizId, ...scope });
  // MINOR-4: a 403 / 404 with a filter is the filter's only if the quiz itself answers without it; otherwise (another
  // teacher's quiz, a deleted one) it is the quiz's own error. One request more, only on that refusal.
  const refusedWithScope =
    scoped && query.isError && isApiError(query.error) && [403, 404].includes(query.error.status);
  const unscoped = useGetQuizResultsOverview({ quizId }, { query: { enabled: refusedWithScope } });
  const overview = query.data;
  // #443: after a pressed "Zkusit znovu" that brought the data, the keyboard goes to the page's h1 (one that failed
  // again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(overview !== undefined, query.isError && !overview);
  const name = overview?.quizName?.trim() || undefined;
  const scopeBar = (
    <LazySection name={t('overview.scope.label')}>
      <OverviewScope
        value={{ group: scope.groupId ?? '', course: scope.courseId ?? '' }}
        admin={viewer.isAdmin}
        onChange={setScope}
      />
    </LazySection>
  );

  if (!overview) {
    // R87: another teacher's group (404) or course (403), or one that is gone, while the quiz itself answers: the
    // filter stays on screen to be changed or cleared. The quiz refused or gone too: its own error, as without a filter.
    const scopeRefused = refusedWithScope && unscoped.isSuccess;
    const checking = refusedWithScope && unscoped.isPending;
    const error = refusedWithScope && unscoped.isError ? unscoped.error : query.error;
    if (query.isError && !checking && !scopeRefused) {
      // Not there or not for this teacher (D7): the same page as everywhere.
      if (!retryable(error))
        return (
          <UnavailablePage
            Page={Page}
            error={error}
            focusHeading
            classes={{ primary: linkButtonClass('primary'), secondary: linkButtonClass('secondary') }}
            back={[{ to: hrefs.list(basePath), label: t('overview.crumbQuizzes') }]}
          />
        );
      return (
        <StatePage
          Page={Page}
          kind={failureKind(error)}
          title={t('overview.error')}
          text={problemText(error)}
          alert
          actions={
            <Button id={retryFocus.retryId} onPress={(event) => retryFocus.arm(event.target, query.refetch())}>
              {t('common.retry')}
            </Button>
          }
          error={error}
        />
      );
    }
    return (
      <Page title={t('overview.title')}>
        {scopeRefused ? (
          <>
            {scopeBar}
            <EmptyState
              kind="no-match"
              title={t('results.scopeGone.title')}
              description={t('results.scopeGone.text')}
              action={
                <Button variant="secondary" onPress={() => setScope({ group: '', course: '' })}>
                  {t('results.scopeGone.clear')}
                </Button>
              }
            />
          </>
        ) : (
          <Skeleton label={t('overview.loading')} rows={4} />
        )}
      </Page>
    );
  }

  return (
    <Page title={name ? t('overview.heading', { name }) : t('overview.title')}>
      <nav aria-label={t('overview.breadcrumb')} className={styles.crumbs}>
        <Link to={hrefs.list(basePath)}>{t('overview.crumbQuizzes')}</Link>
        <span aria-hidden="true">/</span>
        <Link to={hrefs.detail(basePath, quizId)}>{name ?? t('overview.crumbQuiz')}</Link>
      </nav>
      {scopeBar}
      {overview.attemptCount === 0 && scoped ? (
        <EmptyState
          kind="no-match"
          title={t('overview.scopeEmpty.title')}
          description={t('overview.scopeEmpty.text')}
          action={
            <Button variant="secondary" onPress={() => setScope({ group: '', course: '' })}>
              {t('overview.scope.clear')}
            </Button>
          }
        />
      ) : overview.attemptCount === 0 ? (
        <EmptyState
          kind="no-content"
          title={t('overview.empty.title')}
          description={t('overview.empty.text')}
          action={<Link to={hrefs.detail(basePath, quizId)}>{t('overview.empty.link')}</Link>}
        />
      ) : (
        <Overview overview={overview} basePath={basePath} quizId={quizId} scope={scope} />
      )}
    </Page>
  );
}

function Overview({
  overview,
  basePath,
  quizId,
  scope,
}: {
  overview: QuizResultsOverview;
  basePath: string;
  quizId: string;
  scope: { groupId?: string; courseId?: string };
}) {
  const { t } = useTranslation('quiz-results');
  const distributionId = useId();
  const questionsId = useId();
  const format = useFormat();
  const percent = (value: number) => format.percentage(value, { maximumFractionDigits: 0 });
  const peak = Math.max(1, ...overview.distribution.map((band) => band.count));
  return (
    <div className={styles.overview}>
      {overview.studentCount < FEW_STUDENTS ? (
        <p className={styles.note}>{t('overview.fewStudents', { count: overview.studentCount })}</p>
      ) : null}
      <dl className={styles.summary}>
        <div className={styles.stat}>
          <dt>{t('overview.summary.attempts')}</dt>
          <dd>{format.number(overview.attemptCount)}</dd>
        </div>
        <div className={styles.stat}>
          <dt>{t('overview.summary.students')}</dt>
          <dd>{format.number(overview.studentCount)}</dd>
        </div>
        {overview.lateCount ? (
          <div className={styles.stat}>
            <dt>{t('overview.summary.late')}</dt>
            <dd>{format.number(overview.lateCount)}</dd>
          </div>
        ) : null}
        <div className={styles.stat}>
          <dt>{t('overview.summary.average')}</dt>
          <dd>
            {overview.averagePercentage === null ? '–' : format.percentage(overview.averagePercentage, { score: {} })}
          </dd>
        </div>
      </dl>
      <p>
        <Link
          className={linkButtonClass('secondary')}
          to={`${hrefs.students(basePath, quizId)}${studentsQuery(scope)}`}
        >
          {t('overview.studentsLink')}
        </Link>
      </p>

      <section aria-labelledby="overview-distribution" className={styles.section}>
        <h2 id="overview-distribution" className={styles.h2}>
          {t('overview.distribution.title')}
        </h2>
        {/* On a 320 px screen the table is wider than the page: it scrolls itself, not the page, and the keyboard reaches it (#320). */}
        <ScrollRegion className={styles.tableBox} aria-labelledby={distributionId}>
          <table className={styles.table}>
            <caption id={distributionId} className={styles.caption}>
              {t('overview.distribution.caption')}
            </caption>
            <thead>
              <tr>
                <th scope="col">{t('overview.distribution.band')}</th>
                <th scope="col" className={styles.number}>
                  {t('overview.distribution.count')}
                </th>
                <th scope="col">
                  <span className={styles.visuallyHidden}>{t('overview.distribution.chart')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {overview.distribution.map((band) => (
                <tr key={band.fromPercent}>
                  <th scope="row">
                    {/* The upper bound of a band is the next one's first: said as the last whole percent in it. */}
                    {t('overview.distribution.range', {
                      from: band.fromPercent,
                      to: band.toPercent === 100 ? 100 : band.toPercent - 1,
                    })}
                  </th>
                  <td className={styles.number}>{format.number(band.count)}</td>
                  <td className={styles.bar}>
                    {/* The number beside it says it all: the bar is for the eye only. */}
                    <meter min={0} max={peak} value={band.count} aria-hidden="true" tabIndex={-1} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      </section>

      <section aria-labelledby="overview-questions" className={styles.section}>
        <h2 id="overview-questions" className={styles.h2}>
          {t('overview.questions.title')}
        </h2>
        <p className={styles.note}>{t('overview.questions.basis')}</p>
        {overview.questions.some((q) => q.earlierWording) ? (
          <p className={styles.note}>{t('overview.questions.changed')}</p>
        ) : null}
        <ScrollRegion className={styles.tableBox} aria-labelledby={questionsId}>
          {/* Narrow, a question is a block (CSS): the roles keep the table, the labels say the columns there. */}
          <table className={`${styles.table} ${styles.blocks}`} role="table">
            <caption id={questionsId} className={styles.caption}>
              {t('overview.questions.caption')}
            </caption>
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">
                  {t('overview.questions.question')}
                </th>
                <th role="columnheader" scope="col">
                  {t('overview.questions.type')}
                </th>
                <th role="columnheader" scope="col" className={styles.number}>
                  {t('overview.questions.results')}
                </th>
                <th role="columnheader" scope="col" className={styles.number}>
                  {t('overview.questions.correct')}
                </th>
                <th role="columnheader" scope="col" className={styles.number}>
                  {t('overview.questions.unanswered')}
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {numbered(overview.questions).map(({ question, key, earlier, version }) => (
                <tr role="row" key={key}>
                  <th role="rowheader" scope="row">
                    <span className={styles.questionNumber}>{question.number}.</span> {question.questionText}
                    {earlier ? (
                      <EarlierMark
                        name={
                          version
                            ? t('overview.questions.earlierNumbered', { version })
                            : t('overview.questions.earlier')
                        }
                        changed={question.changed}
                      />
                    ) : null}
                    {question.requireDiacritics ? <StrictMark /> : null}
                  </th>
                  <td role="cell">{typeLabel(question.type, t)}</td>
                  <td role="cell" className={styles.number}>
                    <span className={styles.cellLabel} aria-hidden="true">
                      {t('overview.questions.results')}
                    </span>
                    {format.number(question.resultCount)}
                  </td>
                  <td role="cell" className={styles.number}>
                    <span className={styles.cellLabel} aria-hidden="true">
                      {t('overview.questions.correct')}
                    </span>
                    <span>{percent(question.correctShare * 100)}</span>{' '}
                    <meter min={0} max={1} value={question.correctShare} aria-hidden="true" tabIndex={-1} />
                  </td>
                  <td role="cell" className={styles.number}>
                    <span className={styles.cellLabel} aria-hidden="true">
                      {t('overview.questions.unanswered')}
                    </span>
                    {percent(question.unansweredShare * 100)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      </section>

      <LazySection name={t('overview.quality.title')}>
        <QuestionQuality overview={overview} />
      </LazySection>
      <LazySection name={t('overview.study.title')}>
        <StudyImpact quizId={quizId} scoped={scope.groupId !== undefined || scope.courseId !== undefined} />
      </LazySection>
    </div>
  );
}

/** The table of students narrowed like the overview (PV-5: the same group / course). */
function studentsQuery(scope: { groupId?: string; courseId?: string }): string {
  const query = new URLSearchParams();
  if (scope.groupId) query.set('group', scope.groupId);
  if (scope.courseId) query.set('course', scope.courseId);
  return query.size > 0 ? `?${query.toString()}` : '';
}

function typeLabel(type: QuizResultsOverviewQuestionsItem['type'], t: (key: string) => string): string {
  switch (type) {
    case 'SINGLE_CHOICE':
      return t('overview.questions.types.SINGLE_CHOICE');
    case 'MULTIPLE_CHOICE':
      return t('overview.questions.types.MULTIPLE_CHOICE');
    case 'OPEN_TEXT':
      return t('overview.questions.types.OPEN_TEXT');
    case 'MATCHING':
      return t('overview.questions.types.MATCHING');
    case 'ORDERING':
      return t('overview.questions.types.ORDERING');
    case 'TEXTURE_CLICK':
      return t('overview.questions.types.TEXTURE_CLICK');
  }
}
