import { type ComponentType } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link } from 'react-router';
import { isApiError } from '@mish/api-client';
import { useListQuizResults, type QuickQuizResult } from '@mish/api-client/assessment';
import { useFormat, useTranslation } from '@mish/i18n';
import { gradeOf, passPercentOf, type Grade } from '@mish/quiz-core';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { ListingBody } from '@mish/remote-kit/listing-body';
import { filterChips, useListing, useSeenAuthors } from '@mish/remote-kit/use-listing';
import { Button, linkButtonClass } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { FilterBar, SearchNotice } from '@mish/ui/filter-bar';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { StatusBadge } from '@mish/ui/status-badge';
import { useChapterNames, useQuizNames } from '../common/useChapterNames';
import { useViewer, type Viewer } from '../common/viewer';
import { hrefs } from '../routes';
import { gradeTone } from '../common/grade';
import { chapterHref } from '../common/chapter-link';
import {
  filterSchema,
  listParams,
  panelKeys,
  PAGE_SIZE,
  studentPanelKeys,
  type ResultFilters,
  type Sort,
} from './filters';
import { useScopeLists, type ScopeItem } from './scopeLists';
import { useProblemText } from '../common/problem';
import styles from './Results.module.css';

// The panel's fields (date fields, the quiz and chapter queries) load on the first open of "Filtry", never with the
// listing: the listing budget (nfr.md) holds only without them.
const FilterFields = lazyRetry(() => import('./FilterFields'));

/** The quizzes remote's base path (apps/shell/src/remotes.ts) when App.tsx does not pass it. */
const BASE_PATH = '/quizzes';

type Props = { Page: ComponentType<RemotePageProps>; basePath?: string };

/**
 * `/quizzes/results`: "Moje výsledky" of a student (#61, #91, board KvizVysledky) and, for a teacher, the results of the
 * quizzes they own with the Student column and filter (#56, R49); an admin reads all of them. Who sees what is the API's
 * decision (a filter, not an error); this page only asks and shows.
 */
export function MyResultsPage({ Page, basePath = BASE_PATH }: Props) {
  const { t } = useTranslation('quiz-results');
  const viewer = useViewer();
  const teacher = viewer.isTeacher || viewer.isAdmin;
  const title = teacher ? t('results.titleTeacher') : t('results.title');
  return (
    <Page title={title}>
      <Listing basePath={basePath} teacher={teacher} viewer={viewer} />
    </Page>
  );
}

function Listing({ basePath, teacher, viewer }: { basePath: string; teacher: boolean; viewer: Viewer }) {
  const { t } = useTranslation('quiz-results');
  const problemText = useProblemText('quiz-results');
  const { filters, values, update, page, pageHref, searchNotice } = useListing(filterSchema, {
    // #764: without a criterion the first page is the results page itself, not the listing of the quizzes.
    path: `${basePath}/results`,
  });

  const query = useListQuizResults(listParams(values, { isTeacher: teacher }), {
    query: { placeholderData: keepPreviousData },
  });
  const total = query.data?.total ?? 0;
  // Names seen so far (the users directory and the quiz list are not asked for a chip): the Student select offers the
  // students of the pages shown, the chips show quiz, chapter and student by name.
  const students = useSeenAuthors(query.data, (result) => [result.userId, result.userName || undefined]);
  const quizzes = useSeenAuthors(query.data, (result) => [result.quizId, result.name || undefined]);
  const chapters = useSeenAuthors(query.data, (result) => [result.chapterId, result.chapterName || undefined]);

  const otherQuizName = useQuizNames(query.data ? values.quiz.filter((id) => !quizzes.has(id)) : []);
  const quizName = (id: string) => quizzes.get(id) ?? otherQuizName(id);
  const otherChapterName = useChapterNames(query.data ? values.chapter.filter((id) => !chapters.has(id)) : []);
  const chapterName = (id: string) => chapters.get(id) ?? otherChapterName(id);

  const scoped = teacher && (values.group !== '' || values.course !== '');
  const clearScope = () => update({ group: '', course: '' });

  const sortOptions = useSortOptions(teacher);

  const chips = useChips({ values, teacher, admin: viewer.isAdmin, students, quizName, chapterName, update });

  // A student's hidden teacher criterion (?student from a shared link) is never applied, so it does not count.
  const filtered = filters.activeCount(teacher ? ['q', ...panelKeys] : ['q', ...studentPanelKeys]) > 0;
  // R87: another teacher's group (404), course (403) or one that is gone – from an old or shared link. Shown instead of
  // the rows even when a refetch fails while rows are cached (the group was removed while the page was open).
  const scopeGone = query.isError && scoped && refusesScope(query.error);

  return (
    <>
      <FilterBar
        label={t('results.filters.label')}
        search={{
          label: t('results.filters.search'),
          placeholder: t('results.filters.searchPlaceholder'),
          value: values.q,
          // #253: one request per pause in typing, not per letter (the box itself shows every key at once).
          debounceMs: 300,
          onChange: (value) => update({ q: value }, true),
        }}
        panel={{
          buttonLabel: t('results.filters.panel'),
          activeCount: filters.activeCount(teacher ? panelKeys : studentPanelKeys),
          activeCountLabel: (count) => t('results.filters.activeCount', { count }),
          children: (
            <LazySection>
              <FilterFields
                values={values}
                teacher={teacher}
                admin={viewer.isAdmin}
                students={[...students].map(([id, label]) => ({ id, label }))}
                quizName={quizName}
                chapterName={chapterName}
                onChange={(patch) => update(patch)}
              />
            </LazySection>
          ),
        }}
        sort={{
          label: t('results.filters.sort.label'),
          options: sortOptions,
          value: values.sort === 'userName' && !teacher ? 'created' : values.sort,
          onChange: (id) => update({ sort: id as ResultFilters['sort'] }),
        }}
        resultCount={query.data ? t('results.count', { count: total }) : t('results.counting')}
        // #425 (as #391 in the chapters): after a failure the error below speaks, not "counting" next to it; nor a stale
        // count next to "cannot be used", which replaces cached rows too.
        failed={(query.isError && !query.data) || scopeGone}
        chips={chips}
        clearAll={{ label: t('results.filters.clearAll'), onClear: () => filters.clear() }}
      />
      <SearchNotice message={searchNotice} />
      <ListingBody
        query={query}
        page={page}
        pageSize={PAGE_SIZE}
        pageHref={pageHref}
        error={{ title: t('results.error'), retry: t('common.retry'), message: problemText }}
        loading={{ label: t('results.loading'), rows: 4, variant: 'row' }}
        pastEnd={{
          title: t('results.pastEnd.title'),
          text: t('results.pastEnd.text'),
          link: (last) => t('results.pastEnd.link', { page: last }),
        }}
        instead={
          scopeGone && (
            <EmptyState
              kind="no-match"
              title={t('results.scopeGone.title')}
              description={t('results.scopeGone.text')}
              action={
                <Button variant="secondary" onPress={clearScope}>
                  {t('results.scopeGone.clear')}
                </Button>
              }
            />
          )
        }
        empty={
          <ResultsEmpty
            scoped={scoped}
            filtered={filtered}
            teacher={teacher}
            basePath={basePath}
            onClearScope={clearScope}
            onClear={() => filters.clear()}
          />
        }
        range={(range) => t('results.range', range)}
        pagination={{
          navigation: t('results.pagination.label'),
          previous: t('results.pagination.previous'),
          next: t('results.pagination.next'),
          page: (n) => t('results.pagination.page', { page: n }),
        }}
      >
        <ul className={styles.rows} aria-busy={query.isFetching}>
          {query.data?.elements?.map((result) => (
            <ResultRow key={result.id} result={result} basePath={basePath} teacher={teacher} viewer={viewer} />
          ))}
        </ul>
      </ListingBody>
      <p className={styles.note}>
        {viewer.isAdmin ? t('results.noteAdmin') : teacher ? t('results.noteTeacher') : t('results.note')}
      </p>
    </>
  );
}

interface ChipSources {
  values: ResultFilters;
  teacher: boolean;
  admin: boolean;
  students: ReadonlyMap<string, string>;
  quizName: (id: string) => string | undefined;
  chapterName: (id: string) => string | undefined;
  update: (patch: Partial<ResultFilters>) => void;
}

function useChips({ values, teacher, admin, students, quizName, chapterName, update }: ChipSources) {
  const { t } = useTranslation('quiz-results');
  const format = useFormat();
  // PV-5 (R87): Skupina / Kurz. Their names for the chips come from the same lists the panel offers (one request
  // each, only while the criterion is set; shared with the panel through the query cache).
  const scopeNames = useScopeLists({
    admin,
    groups: teacher && values.group !== '',
    courses: teacher && values.course !== '',
  });
  const nameIn = (list: readonly ScopeItem[], id: string) => list.find((item) => item.id === id)?.name ?? id;
  const day = (value: string) => format.date(`${value}T12:00:00Z`);
  return filterChips<ResultFilters>(
    [
      values.q && { id: 'q', label: t('results.filters.chip.search', { text: values.q }) },
      { id: 'quiz', label: (id) => t('results.filters.chip.quiz', { name: quizName(id) ?? id }) },
      { id: 'chapter', label: (id) => t('results.filters.chip.chapter', { name: chapterName(id) ?? id }) },
      teacher && {
        id: 'student',
        label: (id) => t('results.filters.chip.student', { name: students.get(id) ?? id }),
      },
      teacher &&
        values.group && {
          id: 'group',
          label: t('results.filters.chip.group', { name: nameIn(scopeNames.groups, values.group) }),
        },
      teacher &&
        values.course && {
          id: 'course',
          label: t('results.filters.chip.course', { name: nameIn(scopeNames.courses, values.course) }),
        },
      values.from && { id: 'from', label: t('results.filters.chip.from', { date: day(values.from) }) },
      values.to && { id: 'to', label: t('results.filters.chip.to', { date: day(values.to) }) },
    ],
    values,
    { update, removeLabel: (label) => t('results.filters.remove', { label }) },
  );
}

const refusesScope = (error: unknown) => isApiError(error) && [403, 404].includes(error.status);

function useSortOptions(teacher: boolean) {
  const { t } = useTranslation('quiz-results');
  const sortLabels: Record<Sort, string> = {
    created: t('results.filters.sort.created'),
    percentage: t('results.filters.sort.percentage'),
    name: t('results.filters.sort.name'),
    userName: t('results.filters.sort.userName'),
  };
  const sorts = teacher
    ? (['created', 'percentage', 'name', 'userName'] as const)
    : (['created', 'percentage', 'name'] as const);
  return sorts.map((id) => ({ id, label: sortLabels[id] }));
}

function ResultsEmpty({
  scoped,
  filtered,
  teacher,
  basePath,
  onClearScope,
  onClear,
}: {
  scoped: boolean;
  filtered: boolean;
  teacher: boolean;
  basePath: string;
  onClearScope: () => void;
  onClear: () => void;
}) {
  const { t } = useTranslation('quiz-results');
  // PV-5: nobody of the group / course has a result of the teacher's quizzes (yet).
  if (scoped)
    return (
      <EmptyState
        kind="no-match"
        title={t('results.noScopeMatch.title')}
        description={t('results.noScopeMatch.text')}
        action={
          <Button variant="secondary" onPress={onClearScope}>
            {t('results.scopeGone.clear')}
          </Button>
        }
      />
    );
  return filtered ? (
    <EmptyState
      kind="no-match"
      title={t('results.noMatch.title')}
      description={t('results.noMatch.text')}
      action={
        <Button variant="secondary" onPress={onClear}>
          {t('results.filters.clearAll')}
        </Button>
      }
    />
  ) : (
    <EmptyState
      kind="no-content"
      title={t('results.empty.title')}
      description={teacher ? t('results.empty.teacher') : t('results.empty.student')}
      action={<Link to={hrefs.list(basePath)}>{t('results.empty.link')}</Link>}
    />
  );
}

function ResultRow({
  result,
  basePath,
  teacher,
  viewer,
}: {
  result: QuickQuizResult;
  basePath: string;
  teacher: boolean;
  viewer: Viewer;
}) {
  const { t } = useTranslation('quiz-results');
  const format = useFormat();
  const passPercent = passPercentOf(result.passPercent);
  const grade = gradeOf(result, passPercent);
  // The name is the quiz's name at the time of the attempt (snapshot, ASM-042); plain text, never markup.
  const name = result.name ?? t('results.unnamed');
  const open = hrefs.result(basePath, result.id ?? '');
  return (
    <li className={styles.row}>
      <div className={`${styles.score} ${styles[grade]}`} aria-hidden="true">
        {format.percentage(result.percentage, { score: { passPercent } })}
      </div>
      <div className={styles.main}>
        <h2 className={styles.title}>
          <Link to={open}>{name}</Link>
          <StatusBadge tone={gradeTone[grade]} label={gradeLabel(grade, t)} />
        </h2>
        <dl className={styles.meta}>
          {teacher ? (
            <div>
              <dt>{t('results.meta.student')}</dt>
              <dd>{studentText(result, viewer, t)}</dd>
            </div>
          ) : null}
          {result.created ? (
            <div>
              <dt>{t('results.meta.submitted')}</dt>
              <dd>{format.dateTime(result.created)}</dd>
            </div>
          ) : null}
          <div>
            <dt>{t('results.meta.score')}</dt>
            <dd>{t('results.meta.scoreValue', { score: result.totalScore, max: result.maxScore })}</dd>
          </div>
          <div>
            <dt>{t('results.meta.attempt')}</dt>
            <dd>{format.number(result.attemptNumber)}</dd>
          </div>
          <div>
            <dt>{t('results.meta.chapter')}</dt>
            <dd>
              {result.chapterId && result.chapterName ? (
                <Link to={chapterHref(result.chapterId)}>{result.chapterName}</Link>
              ) : (
                (result.chapterName ?? t('results.meta.noChapter'))
              )}
            </dd>
          </div>
          {result.missedDueAt ? (
            <div>
              <dd>{t('results.meta.late')}</dd>
            </div>
          ) : null}
          {result.completion === 'expired' ? (
            <div>
              <dd>{t('results.meta.expired')}</dd>
            </div>
          ) : null}
        </dl>
      </div>
      <div className={styles.actions}>
        {teacher && result.quizId && overviewReachable(result, viewer) ? (
          <Link className={linkButtonClass('secondary')} to={hrefs.overview(basePath, result.quizId)}>
            {t('results.overviewLink')}
          </Link>
        ) : null}
        <Link className={linkButtonClass('secondary')} to={open}>
          {t('results.open')}
        </Link>
      </div>
    </li>
  );
}

function gradeLabel(grade: Grade, t: (key: string) => string): string {
  switch (grade) {
    case 'excellent':
      return t('results.grade.excellent');
    case 'good':
      return t('results.grade.good');
    case 'passed':
      return t('results.grade.passed');
    case 'failed':
      return t('results.grade.failed');
  }
}

/**
 * The student of a row by who it is, not by whether a name came (DEVCR-M3-10 NIT-1): "vy" only for the viewer's own
 * result; another user without a name (erased, missing in users) is "neznámý student", never "vy".
 */
function studentText(result: QuickQuizResult, viewer: Viewer, t: (key: string) => string): string {
  if (viewer.user && result.userId === viewer.user.id) return t('results.meta.you');
  return result.userName ?? t('results.meta.unknownStudent');
}

/**
 * The quiz overview opens for the quiz's owner and the admin (R49). A teacher's listing holds the results of the quizzes
 * they own (those link to the overview) and their own results of anyone's quiz – the owner of that quiz is not in the
 * row, so the link is left out there rather than leading to a 403 page (DEVCR-M3-10 NIT-4). The admin sees every one.
 */
function overviewReachable(result: QuickQuizResult, viewer: Viewer): boolean {
  if (viewer.isAdmin) return true;
  return viewer.user !== undefined && result.userId !== viewer.user.id;
}
