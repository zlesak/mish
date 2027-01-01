import { useState, type ComponentType, type ReactNode } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { isApiError, MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { useListQuizResults, type QuickQuizResult } from '@mish/api-client/assessment';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { Button, linkButtonClass } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import {
  FilterBar,
  SearchNotice,
  useFilterState,
  useSearchShortenedText,
  writeFilters,
  type FilterChip,
} from '@mish/ui/filter-bar';
import { Notification, usePageRetryFocus, LazySection, lazyRetry } from '@mish/ui/notification';
import { Pagination } from '@mish/ui/pagination';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { useChapterNames, useQuizNames } from '../common/useChapterNames';
import { useViewer, type Viewer } from '../common/viewer';
import { hrefs } from '../routes';
import { gradeOf, gradeTone, type Grade } from '../common/grade';
import { chapterHref } from '../common/chapter-link';
import {
  filterSchema,
  listParams,
  pageOf,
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
  const format = useFormat();
  const problemText = useProblemText('quiz-results');
  const [params, setParams] = useSearchParams();
  const filters = useFilterState(filterSchema, [params, setParams]);
  const { values } = filters;

  const query = useListQuizResults(listParams(values, { isTeacher: teacher }), {
    query: { placeholderData: keepPreviousData },
  });
  const page = pageOf(values);
  // #409: the request's `name` carries at most MAX_SEARCH_TEXT characters (listParams); the box and the link keep all.
  const searchShortened = shortenQuery(values.q, MAX_SEARCH_TEXT).shortened;
  const shortenedText = useSearchShortenedText();
  const total = query.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const elements = query.data?.elements ?? [];
  // #443: the h1 names the listing: after a pressed "Zkusit znovu" that brought the data, the keyboard goes there (one
  // that failed again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(query.data !== undefined, query.isError && !query.data);

  // Names seen so far (the users directory and the quiz list are not asked for a chip): the Student select offers the
  // students of the pages shown, the chips show quiz, chapter and student by name. Collected while rendering a new
  // answer (React's "adjust state on a prop change" pattern).
  const [seen, setSeen] = useState<{
    from: unknown;
    students: ReadonlyMap<string, string>;
    quizzes: ReadonlyMap<string, string>;
    chapters: ReadonlyMap<string, string>;
  }>(() => ({ from: null, students: new Map(), quizzes: new Map(), chapters: new Map() }));
  if (query.data && seen.from !== query.data) {
    const students = new Map(seen.students);
    const quizzes = new Map(seen.quizzes);
    const chapters = new Map(seen.chapters);
    for (const result of elements) {
      if (result.userName) students.set(result.userId, result.userName);
      if (result.name) quizzes.set(result.quizId, result.name);
      if (result.chapterId && result.chapterName) chapters.set(result.chapterId, result.chapterName);
    }
    setSeen({ from: query.data, students, quizzes, chapters });
  }

  const otherQuizName = useQuizNames(query.data ? values.quiz.filter((id) => !seen.quizzes.has(id)) : []);
  const quizName = (id: string) => seen.quizzes.get(id) ?? otherQuizName(id);
  const otherChapterName = useChapterNames(query.data ? values.chapter.filter((id) => !seen.chapters.has(id)) : []);
  const chapterName = (id: string) => seen.chapters.get(id) ?? otherChapterName(id);

  const update = (patch: Partial<ResultFilters>, typing = false) => filters.update({ ...patch, page: '' }, { typing });

  // PV-5 (R87): Skupina / Kurz. Their names for the chips come from the same lists the panel offers (one request
  // each, only while the criterion is set; shared with the panel through the query cache).
  const scoped = teacher && (values.group !== '' || values.course !== '');
  const scopeNames = useScopeLists({
    admin: viewer.isAdmin,
    groups: teacher && values.group !== '',
    courses: teacher && values.course !== '',
  });
  const nameIn = (list: readonly ScopeItem[], id: string) => list.find((item) => item.id === id)?.name ?? id;
  const clearScope = () => update({ group: '', course: '' });

  const sortLabels: Record<Sort, string> = {
    created: t('results.filters.sort.created'),
    percentage: t('results.filters.sort.percentage'),
    name: t('results.filters.sort.name'),
    userName: t('results.filters.sort.userName'),
  };

  const chips: FilterChip[] = [];
  const chip = (id: string, label: string, onRemove = () => update({ [id]: '' })) =>
    chips.push({ id, label, removeLabel: t('results.filters.remove', { label }), onRemove });
  // #253: one chip per value of a multi-value criterion; removing it keeps the other values.
  const valueChips = (key: 'quiz' | 'chapter' | 'student', label: (id: string) => string) => {
    for (const id of values[key])
      chip(`${key}:${id}`, label(id), () => update({ [key]: values[key].filter((v) => v !== id) }));
  };
  if (values.q) chip('q', t('results.filters.chip.search', { text: values.q }));
  valueChips('quiz', (id) => t('results.filters.chip.quiz', { name: quizName(id) ?? id }));
  valueChips('chapter', (id) => t('results.filters.chip.chapter', { name: chapterName(id) ?? id }));
  if (teacher) valueChips('student', (id) => t('results.filters.chip.student', { name: seen.students.get(id) ?? id }));
  if (teacher && values.group)
    chip('group', t('results.filters.chip.group', { name: nameIn(scopeNames.groups, values.group) }));
  if (teacher && values.course)
    chip('course', t('results.filters.chip.course', { name: nameIn(scopeNames.courses, values.course) }));
  if (values.from) chip('from', t('results.filters.chip.from', { date: format.date(`${values.from}T12:00:00Z`) }));
  if (values.to) chip('to', t('results.filters.chip.to', { date: format.date(`${values.to}T12:00:00Z`) }));

  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);
  // A student's hidden teacher criterion (?student from a shared link) is never applied, so it does not count.
  const filtered = filters.activeCount(teacher ? ['q', ...panelKeys] : ['q', ...studentPanelKeys]) > 0;
  const pageHref = (n: number) => {
    const next = writeFilters(filterSchema, { page: n > 1 ? String(n) : '' }, params).toString();
    // #764: without a criterion the first page is the results page itself, not the listing of the quizzes.
    return next ? `?${next}` : `${basePath}/results`;
  };

  // R87: another teacher's group (404), course (403) or one that is gone – from an old or shared link. Shown instead of
  // the rows even when a refetch fails while rows are cached (the group was removed while the page was open).
  const scopeGone = query.isError && scoped && isApiError(query.error) && [403, 404].includes(query.error.status);

  let body: ReactNode;
  if (scopeGone) {
    body = (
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
    );
  } else if (query.isError && !query.data) {
    body = (
      <Notification
        tone="danger"
        title={t('results.error')}
        action={
          <Button
            variant="secondary"
            id={retryFocus.retryId}
            onPress={(event) => retryFocus.arm(event.target, query.refetch())}
          >
            {t('common.retry')}
          </Button>
        }
      >
        {problemText(query.error)}
      </Notification>
    );
  } else if (query.isPending) {
    body = <Skeleton label={t('results.loading')} rows={4} variant="row" />;
  } else if (elements.length === 0 && total > 0) {
    // A page past the end (an old shared link): there are results, just not here.
    body = (
      <EmptyState
        kind="no-match"
        title={t('results.pastEnd.title')}
        description={t('results.pastEnd.text')}
        action={<Link to={pageHref(pageCount)}>{t('results.pastEnd.link', { page: pageCount })}</Link>}
      />
    );
  } else if (elements.length === 0 && scoped) {
    // PV-5: nobody of the group / course has a result of the teacher's quizzes (yet).
    body = (
      <EmptyState
        kind="no-match"
        title={t('results.noScopeMatch.title')}
        description={t('results.noScopeMatch.text')}
        action={
          <Button variant="secondary" onPress={clearScope}>
            {t('results.scopeGone.clear')}
          </Button>
        }
      />
    );
  } else if (elements.length === 0) {
    body = filtered ? (
      <EmptyState
        kind="no-match"
        title={t('results.noMatch.title')}
        description={t('results.noMatch.text')}
        action={
          <Button variant="secondary" onPress={() => filters.clear()}>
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
  } else {
    body = (
      <>
        <ul className={styles.rows} aria-busy={query.isFetching}>
          {elements.map((result) => (
            <ResultRow key={result.id} result={result} basePath={basePath} teacher={teacher} viewer={viewer} />
          ))}
        </ul>
        <div className={styles.pager}>
          <p className={styles.range}>{t('results.range', { from, to, total })}</p>
          {pageCount > 1 ? (
            <Pagination
              page={page}
              pageCount={pageCount}
              hrefForPage={pageHref}
              labels={{
                navigation: t('results.pagination.label'),
                previous: t('results.pagination.previous'),
                next: t('results.pagination.next'),
                page: (n) => t('results.pagination.page', { page: n }),
              }}
            />
          ) : null}
        </div>
      </>
    );
  }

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
                students={[...seen.students].map(([id, label]) => ({ id, label }))}
                quizName={quizName}
                chapterName={chapterName}
                onChange={(patch) => update(patch)}
              />
            </LazySection>
          ),
        }}
        sort={{
          label: t('results.filters.sort.label'),
          options: (teacher
            ? (['created', 'percentage', 'name', 'userName'] as const)
            : (['created', 'percentage', 'name'] as const)
          ).map((id) => ({ id, label: sortLabels[id] })),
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
      <SearchNotice message={searchShortened ? shortenedText(MAX_SEARCH_TEXT) : null} />
      {body}
      <p className={styles.note}>{teacher ? t('results.noteTeacher') : t('results.note')}</p>
    </>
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
  const grade = gradeOf(result.percentage);
  // The name is the quiz's name at the time of the attempt (snapshot, ASM-042); plain text, never markup.
  const name = result.name ?? t('results.unnamed');
  const open = hrefs.result(basePath, result.id ?? '');
  return (
    <li className={styles.row}>
      <div className={`${styles.score} ${styles[grade]}`} aria-hidden="true">
        {format.percentage(result.percentage, { wholeDown: true })}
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
