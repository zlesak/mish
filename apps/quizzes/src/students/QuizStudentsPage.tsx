// `/quizzes/:quizId/results/students` (#1000): one row for a student of the quiz, with the last and the best result and
// the number of attempts; the attempts themselves after opening the row. The server groups, searches, sorts and pages
// (`listQuizResultStudents`); who sees which attempt is its decision, the same as in the list of results.
import { Fragment, useId, useState, type ComponentType } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import {
  useListQuizResults,
  useListQuizResultStudents,
  type QuickQuizResult,
  type QuizResultStudent,
} from '@mish/api-client/assessment';
import { useFormat, useTranslation } from '@mish/i18n';
import { gradeOf, passPercentOf, type Grade } from '@mish/quiz-core';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { ListingBody } from '@mish/remote-kit/listing-body';
import { filterChips, useListing } from '@mish/remote-kit/use-listing';
import { Button, linkButtonClass } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { FilterBar, SearchNotice } from '@mish/ui/filter-bar';
import { LazySection, lazyRetry, Notification } from '@mish/ui/notification';
import { ScrollRegion } from '@mish/ui/scroll-region';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { useProblemText } from '../common/problem';
import { gradeTone } from '../common/grade';
import { useQuizNames } from '../common/useChapterNames';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { filterSchema, PAGE_SIZE, sorts, studentsParams, type StudentFilters } from './filters';
import styles from './Students.module.css';

const OverviewScope = lazyRetry(() => import('../overview/OverviewScope'));

const BASE_PATH = '/quizzes';

export function QuizStudentsPage({
  Page,
  basePath = BASE_PATH,
}: {
  Page: ComponentType<RemotePageProps>;
  basePath?: string;
}) {
  const { t } = useTranslation('quiz-results');
  const problemText = useProblemText('quiz-results');
  const viewer = useViewer();
  const captionId = useId();
  const { quizId = '' } = useParams();
  const { filters, values, update, page, pageHref, searchNotice } = useListing(filterSchema, {
    path: hrefs.students(basePath, quizId),
  });
  const query = useListQuizResultStudents(studentsParams(quizId, values), {
    query: { placeholderData: keepPreviousData },
  });
  const name = useQuizNames([quizId])(quizId);

  const total = query.data?.total ?? 0;
  // The group or course of the table without a search: nothing is filtered, there is just no attempt of theirs.
  const scope = values.group && values.course ? 'both' : values.group ? 'group' : values.course ? 'course' : null;
  const sortLabels = {
    userName: t('students.sort.userName'),
    lastSubmitted: t('students.sort.lastSubmitted'),
    bestPercentage: t('students.sort.bestPercentage'),
    lastPercentage: t('students.sort.lastPercentage'),
  };

  const chips = filterChips<StudentFilters>(
    [values.q && { id: 'q', label: t('results.filters.chip.search', { text: values.q }) }],
    values,
    { update, removeLabel: (label) => t('results.filters.remove', { label }) },
  );

  return (
    <Page title={name ? t('students.heading', { name }) : t('students.title')}>
      <p>
        <Link className={linkButtonClass('secondary')} to={hrefs.overview(basePath, quizId)}>
          {t('results.overviewLink')}
        </Link>
      </p>
      <LazySection name={t('overview.scope.label')}>
        <OverviewScope
          value={{ group: values.group, course: values.course }}
          admin={viewer.isAdmin}
          onChange={({ group, course }) => update({ group, course })}
        />
      </LazySection>
      <FilterBar
        label={t('students.label')}
        search={{
          label: t('students.search'),
          placeholder: t('students.searchPlaceholder'),
          value: values.q,
          debounceMs: 300,
          onChange: (value) => update({ q: value }, true),
        }}
        sort={{
          label: t('students.sort.label'),
          options: sorts.map((id) => ({ id, label: sortLabels[id] })),
          value: values.sort,
          onChange: (id) => update({ sort: id as StudentFilters['sort'] }),
        }}
        resultCount={query.data ? t('students.count', { count: total }) : t('students.counting')}
        failed={query.isError && !query.data}
        chips={chips}
        clearAll={{ label: t('results.filters.clearAll'), onClear: () => filters.clear() }}
      />
      <SearchNotice message={searchNotice} />
      <ListingBody
        query={query}
        page={page}
        pageSize={PAGE_SIZE}
        pageHref={pageHref}
        error={{ title: t('students.error'), retry: t('common.retry'), message: problemText }}
        loading={{ label: t('students.loading'), rows: 4, variant: 'row' }}
        pastEnd={{
          title: t('results.pastEnd.title'),
          text: t('results.pastEnd.text'),
          link: (last) => t('results.pastEnd.link', { page: last }),
        }}
        empty={
          values.q ? (
            <EmptyState
              kind="no-match"
              title={t('students.noMatch.title')}
              description={t('students.noMatch.text')}
              action={
                <Button variant="secondary" onPress={() => filters.clear()}>
                  {t('results.filters.clearAll')}
                </Button>
              }
            />
          ) : scope ? (
            <EmptyState
              kind="no-match"
              title={t('students.noScope.title', { scope })}
              description={t('students.noScope.text')}
            />
          ) : (
            <EmptyState kind="no-content" title={t('students.empty.title')} description={t('students.empty.text')} />
          )
        }
        range={(range) => t('results.range', range)}
        pagination={{
          navigation: t('results.pagination.label'),
          previous: t('results.pagination.previous'),
          next: t('results.pagination.next'),
          page: (n) => t('results.pagination.page', { page: n }),
        }}
      >
        <ScrollRegion aria-labelledby={captionId}>
          {/* Narrow, a row is a block (CSS): the roles keep the table a table, the labels say the columns there. */}
          <table className={styles.table} role="table" aria-busy={query.isFetching}>
            <caption id={captionId} className={styles.visuallyHidden}>
              {t('students.caption')}
            </caption>
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">
                  {t('students.student')}
                </th>
                <th role="columnheader" scope="col">
                  {t('students.last')}
                </th>
                <th role="columnheader" scope="col">
                  {t('students.best')}
                </th>
                <th role="columnheader" scope="col">
                  {t('students.attempts')}
                </th>
                <th role="columnheader" scope="col">
                  {t('students.submitted')}
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {query.data?.elements?.map((row) => (
                <StudentRow key={row.userId} row={row} quizId={quizId} basePath={basePath} />
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      </ListingBody>
      <p className={styles.note}>{t('students.note')}</p>
    </Page>
  );
}

function StudentRow({ row, quizId, basePath }: { row: QuizResultStudent; quizId: string; basePath: string }) {
  const { t } = useTranslation('quiz-results');
  const format = useFormat();
  const viewer = useViewer();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const name =
    viewer.user && row.userId === viewer.user.id
      ? t('results.meta.you')
      : (row.userName ?? t('results.meta.unknownStudent'));
  return (
    <Fragment>
      <tr role="row">
        <th role="rowheader" scope="row">
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            onClick={() => setOpen(!open)}
          >
            <span className={styles.chevron} aria-hidden="true" />
            <bdi>{name}</bdi>
          </button>
        </th>
        <td role="cell">
          <span className={styles.cellLabel} aria-hidden="true">
            {t('students.last')}
          </span>
          <Score result={row.last} />
        </td>
        <td role="cell">
          <span className={styles.cellLabel} aria-hidden="true">
            {t('students.best')}
          </span>
          <Score result={row.best} />
        </td>
        <td role="cell">
          <span className={styles.cellLabel} aria-hidden="true">
            {t('students.attempts')}
          </span>
          {format.number(row.attemptCount)}
        </td>
        <td role="cell">
          <span className={styles.cellLabel} aria-hidden="true">
            {t('students.submitted')}
          </span>
          {format.dateTime(row.last.created)}
        </td>
      </tr>
      {open ? (
        <tr role="row" id={panelId}>
          <td role="cell" colSpan={5} className={styles.detail}>
            <Attempts userId={row.userId} name={name} quizId={quizId} basePath={basePath} />
          </td>
        </tr>
      ) : null}
    </Fragment>
  );
}

/** The student's attempts, newest first: the list of results narrowed to this quiz and student. */
function Attempts({
  userId,
  name,
  quizId,
  basePath,
}: {
  userId: QuizResultStudent['userId'];
  name: string;
  quizId: string;
  basePath: string;
}) {
  const { t } = useTranslation('quiz-results');
  const format = useFormat();
  const problemText = useProblemText('quiz-results');
  const query = useListQuizResults({
    quizId: [quizId],
    userId: [userId],
    learnersOnly: true,
    sortBy: 'created',
    sortDir: 'desc',
    size: 100,
  });
  if (query.isError && !query.data)
    return (
      <Notification
        tone="danger"
        title={t('results.error')}
        action={
          <Button variant="secondary" onPress={() => void query.refetch()}>
            {t('common.retry')}
          </Button>
        }
      >
        {problemText(query.error)}
      </Notification>
    );
  if (!query.data) return <Skeleton label={t('results.loading')} rows={2} variant="text" />;
  const { elements, total } = query.data;
  return (
    <>
      <ul className={styles.attempts} aria-label={t('students.attemptList', { name })}>
        {elements.map((result) => (
          <li key={result.id}>
            <Link to={hrefs.result(basePath, result.id ?? '')}>
              {t('students.attempt', { number: result.attemptNumber })}
            </Link>
            {result.created ? <span>{format.dateTime(result.created)}</span> : null}
            <span>{t('results.meta.scoreValue', { score: result.totalScore, max: result.maxScore })}</span>
            <Score result={result} />
            {result.completion === 'expired' ? <span>{t('results.meta.expired')}</span> : null}
          </li>
        ))}
      </ul>
      {total > elements.length ? (
        <Link
          className={linkButtonClass('secondary')}
          to={`${hrefs.results(basePath)}?${new URLSearchParams({ quiz: quizId, student: userId }).toString()}`}
        >
          {t('students.more')}
        </Link>
      ) : null}
    </>
  );
}

function Score({ result }: { result: QuizResultStudent['last'] | QuickQuizResult }) {
  const { t } = useTranslation('quiz-results');
  const format = useFormat();
  const passPercent = passPercentOf(result.passPercent);
  const grade: Grade = gradeOf(result, passPercent);
  const words = {
    excellent: t('results.grade.excellent'),
    good: t('results.grade.good'),
    passed: t('results.grade.passed'),
    failed: t('results.grade.failed'),
  };
  return (
    <span className={styles.score}>
      <span>{format.percentage(result.percentage, { score: { passPercent } })}</span>
      <StatusBadge tone={gradeTone[grade]} label={words[grade]} />
      {result.missedDueAt ? <StatusBadge tone="warning" label={t('results.meta.late')} /> : null}
    </span>
  );
}
