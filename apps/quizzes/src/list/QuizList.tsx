import { browserStorage } from '@mish/auth';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { useListChapters } from '@mish/api-client/chapters';
import { useListQuizzes, type QuickQuiz } from '@mish/api-client/quizzes';
import { useListQuizResults } from '@mish/api-client/assessment';
import { useFormat, useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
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
import { useProblemText } from '../common/problem';
import type { PageProps } from '../common/props';
import { SignedIn } from '../common/SignedIn';
import { useViewer } from '../common/viewer';
import { chapterHref } from '../common/chapter-link';
import { gradeOf, gradeTone, PASS_PERCENT } from '../common/grade';
import { hrefs } from '../routes';
import {
  CHAPTER_OPTIONS,
  filterSchema,
  listParams,
  pageOf,
  panelKeys,
  PAGE_SIZE,
  rememberScope,
  rememberedScope,
  scopes,
  studentPanelKeys,
  type QuizFilters,
  type Scope,
} from './filters';
import links from '../common/links.module.css';
import { useChapterNames } from '../common/useChapterNames';
import styles from './QuizList.module.css';

// The panel's fields (date fields, the chapter query) load on the first open of "Filtry", never with the listing: the
// listing budget (nfr.md, M2-3) holds only without them.
const FilterFields = lazyRetry(() => import('./FilterFields'));

const storage = () => browserStorage('localStorage');

/** `/quizzes`: the listing of quizzes (#26, #91, board KvizyVypis). */
export function QuizList(props: PageProps) {
  const { t } = useTranslation('quizzes');
  return (
    <SignedIn Page={props.Page} title={t('page.title')}>
      <Listing {...props} />
    </SignedIn>
  );
}

function Listing({ Page, basePath }: PageProps) {
  const { t } = useTranslation('quizzes');
  const format = useFormat();
  const viewer = useViewer();
  const problemText = useProblemText();
  const [params, setParams] = useSearchParams();
  const filters = useFilterState(filterSchema, [params, setParams]);
  const { values } = filters;
  const teacher = viewer.isTeacher;
  // Whoever sees drafts (R49: a teacher, an admin) gets the state badges and the Stav filter; a student never has a draft.
  const staff = teacher || viewer.isAdmin;
  const createLink = (
    <Link className={links.primaryLink} to={hrefs.create(basePath)} data-tour="quizzes-create">
      {t('list.create')}
    </Link>
  );

  // #57: a teacher's Vše / Moje / Moje koncepty is remembered on the device. Applied once to a listing opened without
  // a scope in its URL, replacing the history entry (Back must not land on the unfiltered listing).
  const appliedRef = useRef(false);
  useEffect(() => {
    if (appliedRef.current || !teacher) return;
    appliedRef.current = true;
    const scope = rememberedScope(storage());
    if (scope && scope !== 'all' && !params.has('scope'))
      setParams(writeFilters(filterSchema, { scope: scope }, params), { replace: true });
  }, [teacher, params, setParams]);

  const query = useListQuizzes(
    listParams(values, { userId: viewer.user?.id, isTeacher: teacher, isAdmin: viewer.isAdmin }),
    {
      query: { placeholderData: keepPreviousData },
    },
  );
  // The name of the chapter in the "Kapitola" chip (a shared link carries only its id): the same query as the filter
  // panel's select, so the cache is shared and the panel's first open costs nothing more.
  const chapters = useListChapters(CHAPTER_OPTIONS, { query: { enabled: values.chapter.length > 0 } });
  const page = pageOf(values);
  // #409: the request carries at most MAX_SEARCH_TEXT characters (listParams); the box and the link keep the whole text.
  const searchShortened = shortenQuery(values.q, MAX_SEARCH_TEXT).shortened;
  const shortenedText = useSearchShortenedText();
  const total = query.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const elements = query.data?.elements ?? [];
  // "Naposledy 86 %" on a quiz the student already wrote (board KvizyVypis): one request for the latest own result of
  // the quizzes of this page (R46; #724: whichever page it is), not one per row. A teacher's row shows the limit.
  const shownIds = elements.flatMap((quiz) => (quiz.id ? [quiz.id] : []));
  const latest = useListQuizResults(
    { latestPerQuiz: true, size: PAGE_SIZE, quizId: shownIds },
    { query: { enabled: !staff && shownIds.length > 0, staleTime: 30_000, placeholderData: keepPreviousData } },
  );
  const lastPercent = new Map(
    (latest.data?.elements ?? []).map((result) => [result.quizId, result.percentage] as const),
  );
  // #443: the h1 names the listing: after a pressed "Zkusit znovu" that brought the data, the keyboard goes there (one
  // that failed again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(query.data !== undefined, query.isError && !query.data);

  // Authors seen so far (the users directory is M2-9's): the Autor select offers them, and keeps the chosen one.
  // Collected while rendering a new page of results (React's "adjust state on a prop change" pattern).
  const [authors, setAuthors] = useState<{ from: unknown; map: ReadonlyMap<string, string> }>(() => ({
    from: null,
    map: new Map(),
  }));
  if (query.data && authors.from !== query.data) {
    const map = new Map(authors.map);
    for (const quiz of elements) if (quiz.creatorId) map.set(quiz.creatorId, quiz.creatorName ?? quiz.creatorId);
    setAuthors({ from: query.data, map });
  }
  const listedName = (id: string) =>
    chapters.data?.elements.find((c) => c.id === id)?.name ??
    elements.find((quiz) => quiz.chapterId === id)?.chapterName ??
    undefined;
  const otherName = useChapterNames(chapters.isPending ? [] : values.chapter.filter((id) => !listedName(id)));
  const chapterName = (id: string) => listedName(id) ?? otherName(id);

  const update = (patch: Partial<QuizFilters>, typing = false) => filters.update({ ...patch, page: '' }, { typing });

  function scopeLabel(scope: Scope) {
    return scope === 'mine'
      ? t('list.filters.scope.mine')
      : scope === 'mine-drafts'
        ? t('list.filters.scope.mineDrafts')
        : t('list.filters.scope.all');
  }
  function setScope(scope: string) {
    rememberScope(storage(), scope as Scope);
    update({ scope: scope as Scope });
  }

  const chips: FilterChip[] = [];
  const chip = (id: string, label: string, onRemove = () => update({ [id]: '' })) =>
    chips.push({ id, label, removeLabel: t('list.filters.remove', { label }), onRemove });
  // #253: one chip per value of a multi-value criterion; removing it keeps the other values.
  const valueChips = (key: 'state' | 'author' | 'chapter', label: (id: string) => string) => {
    for (const id of values[key])
      chip(`${key}:${id}`, label(id), () => update({ [key]: values[key].filter((v) => v !== id) }));
  };
  if (values.q) chip('q', t('list.filters.chip.search', { text: values.q }));
  if (teacher && values.scope !== 'all') chip('scope', scopeLabel(values.scope), () => setScope('all'));
  if (staff)
    valueChips('state', (id) => (id === 'draft' ? t('list.filters.chip.draft') : t('list.filters.chip.published')));
  valueChips('author', (id) => t('list.filters.chip.author', { name: authors.map.get(id) ?? id }));
  valueChips('chapter', (id) => t('list.filters.chip.chapter', { name: chapterName(id) ?? id }));
  if (staff && values.from)
    chip('from', t('list.filters.chip.from', { date: format.date(`${values.from}T12:00:00Z`) }));
  if (staff && values.to) chip('to', t('list.filters.chip.to', { date: format.date(`${values.to}T12:00:00Z`) }));
  // NAV-010 (PV-8): "Zobrazit všechny (N)" of the overview opens the list with ?issues=1.
  if (staff && values.issues === '1') chip('issues', t('list.filters.chip.issues'));

  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);
  // A student's hidden teacher filters (?state, ?scope from a shared link) do not count: they are never applied.
  const filtered =
    filters.activeCount(
      teacher
        ? ['q', ...panelKeys, 'scope', 'issues']
        : staff
          ? ['q', ...panelKeys, 'issues']
          : ['q', ...studentPanelKeys],
    ) > 0;
  const pageHref = (n: number) => {
    const next = writeFilters(filterSchema, { page: n > 1 ? String(n) : '' }, params).toString();
    return next ? `?${next}` : basePath;
  };

  let body: ReactNode;
  if (query.isError && !query.data) {
    body = (
      <Notification
        tone="danger"
        title={t('list.error')}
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
    body = <Skeleton label={t('list.loading')} rows={5} variant="row" />;
  } else if (elements.length === 0 && total > 0) {
    // A page past the end (an old shared link, quizzes deleted meanwhile): there are quizzes, just not here. The way
    // back is the last page, with the same filters.
    body = (
      <EmptyState
        kind="no-match"
        title={t('list.pastEnd.title')}
        description={t('list.pastEnd.text')}
        action={<Link to={pageHref(pageCount)}>{t('list.pastEnd.link', { page: pageCount })}</Link>}
      />
    );
  } else if (elements.length === 0) {
    body = filtered ? (
      <EmptyState
        kind="no-match"
        title={t('list.noMatch.title')}
        description={t('list.noMatch.text')}
        action={
          <Button variant="secondary" onPress={() => filters.clear()}>
            {t('list.filters.clearAll')}
          </Button>
        }
      />
    ) : (
      // The teacher's first step (board KvizStavy "Prázdný výpis kvízů"): create a quiz.
      <EmptyState
        kind="no-content"
        title={t('list.empty.title')}
        description={teacher ? t('list.empty.teacher') : t('list.empty.student')}
        {...(teacher ? { action: createLink } : {})}
      />
    );
  } else {
    body = (
      <>
        <EntityList busy={query.isFetching} data-tour="quizzes-list">
          {elements.map((quiz) => (
            <QuizRow
              key={quiz.id}
              quiz={quiz}
              basePath={basePath}
              staff={staff}
              lastPercent={quiz.id ? lastPercent.get(quiz.id) : undefined}
            />
          ))}
        </EntityList>
        <div className={styles.pager}>
          <p className={styles.range}>{t('list.range', { from, to, total })}</p>
          {pageCount > 1 ? (
            <Pagination
              page={page}
              pageCount={pageCount}
              hrefForPage={pageHref}
              labels={{
                navigation: t('list.pagination.label'),
                previous: t('list.pagination.previous'),
                next: t('list.pagination.next'),
                page: (n) => t('list.pagination.page', { page: n }),
              }}
            />
          ) : null}
        </div>
      </>
    );
  }

  return (
    <Page title={t('page.title')} {...(teacher ? { actions: createLink } : {})}>
      <FilterBar
        label={t('list.filters.label')}
        search={{
          label: t('list.filters.search'),
          placeholder: t('list.filters.searchPlaceholder'),
          value: values.q,
          // #253: one request per pause in typing, not per letter (the box itself shows every key at once).
          debounceMs: 300,
          onChange: (value) => update({ q: value }, true),
        }}
        {...(teacher
          ? {
              scope: {
                label: t('list.filters.scope.label'),
                options: scopes.map((id) => ({ id, label: scopeLabel(id) })),
                value: values.scope,
                onChange: setScope,
              },
            }
          : {})}
        panel={{
          buttonLabel: t('list.filters.panel'),
          activeCount: filters.activeCount(staff ? panelKeys : studentPanelKeys),
          activeCountLabel: (count) => t('list.filters.activeCount', { count }),
          children: (
            <LazySection>
              <FilterFields
                values={values}
                staff={staff}
                authors={[...authors.map].map(([id, label]) => ({ id, label }))}
                chapterName={chapterName}
                onChange={(patch) => update(patch)}
              />
            </LazySection>
          ),
        }}
        sort={{
          label: t('list.filters.sort.label'),
          options: [
            { id: 'name', label: t('list.filters.sort.name') },
            { id: 'updated', label: t('list.filters.sort.updated') },
            { id: 'created', label: t('list.filters.sort.created') },
          ],
          value: values.sort,
          onChange: (id) => update({ sort: id as QuizFilters['sort'] }),
        }}
        resultCount={query.data ? t('list.count', { count: total }) : t('list.counting')}
        // #425 (as #391 in the chapters): after a failure the error below speaks, not "counting" next to it.
        failed={query.isError && !query.data}
        chips={chips}
        clearAll={{ label: t('list.filters.clearAll'), onClear: () => filters.clear() }}
      />
      <SearchNotice message={searchShortened ? shortenedText(MAX_SEARCH_TEXT) : null} />
      {body}
    </Page>
  );
}

function QuizRow({
  quiz,
  basePath,
  staff,
  lastPercent,
}: {
  quiz: QuickQuiz;
  basePath: string;
  staff: boolean;
  lastPercent: number | undefined;
}) {
  const { t } = useTranslation('quizzes');
  const format = useFormat();
  // Name and description are the teacher's plain text (R42): rendered as text, never as markup.
  const name = quiz.name?.trim() || t('common.unnamed');
  const id = quiz.id ?? '';
  return (
    <EntityRow
      title={<Link to={hrefs.detail(basePath, id)}>{name}</Link>}
      badges={[
        staff ? (
          <StatusBadge
            key="state"
            tone={quiz.state === 'published' ? 'success' : 'neutral'}
            label={quiz.state === 'published' ? t('list.state.published') : t('list.state.draft')}
          />
        ) : null,
        // QZ-050: the API sends the count only where the reader may repair the quiz, and only when there is something.
        quiz.issueCount ? (
          <StatusBadge key="findings" tone="warning" label={t('list.findings', { count: quiz.issueCount })} />
        ) : null,
        quiz.timeLimit > 0 ? (
          <StatusBadge key="time" tone="info" label={t('list.timed', { minutes: quiz.timeLimit })} />
        ) : null,
        // A student's row keeps this place whether it has a result or not: the result comes with a request of its own,
        // after the list, and nothing under it may move then.
        staff ? null : (
          <span key="result" className={styles.lastResult}>
            {lastPercent === undefined ? null : (
              <StatusBadge
                tone={gradeTone[gradeOf(lastPercent)]}
                label={
                  lastPercent >= PASS_PERCENT
                    ? t('list.lastPassed', { percent: format.percentage(lastPercent, { wholeDown: true }) })
                    : t('list.lastFailed', { percent: format.percentage(lastPercent, { wholeDown: true }) })
                }
              />
            )}
          </span>
        ),
      ]}
      meta={[
        {
          label: t('list.meta.chapter'),
          value: quiz.chapterId ? (
            <Link to={chapterHref(quiz.chapterId)}>{quiz.chapterName ?? quiz.chapterId}</Link>
          ) : (
            t('list.meta.noChapter')
          ),
        },
        { label: t('list.meta.questions'), value: format.number(quiz.questionCount) },
        { label: t('list.meta.points'), value: format.number(quiz.maxScore) },
        // The author for everyone, as in chapters: the Autor filter offers these names, so a student sees whom they
        // filter by (DEVCR-M3-7b NIT 2).
        quiz.creatorName ? { label: t('list.meta.author'), value: quiz.creatorName } : null,
        quiz.updated ? { label: t('list.meta.updated'), value: format.date(quiz.updated) } : null,
      ]}
    />
  );
}
