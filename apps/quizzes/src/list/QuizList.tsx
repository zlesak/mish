import type { ReactNode } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useListChapters } from '@mish/api-client/chapters';
import { useListQuizzes, type QuickQuiz } from '@mish/api-client/quizzes';
import { useListQuizResults, type QuickQuizResult } from '@mish/api-client/assessment';
import { gradeOf, isPassed, passPercentOf } from '@mish/quiz-core';
import { useFormat, useTranslation, type TFunction } from '@mish/i18n';
import { ListingBody } from '@mish/remote-kit/listing-body';
import { filterChips, useListing, useSeenAuthors } from '@mish/remote-kit/use-listing';
import { Button, linkButtonClass } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { FilterBar, SearchNotice } from '@mish/ui/filter-bar';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { StatusBadge } from '@mish/ui/status-badge';
import { useProblemText } from '../common/problem';
import type { PageProps } from '../common/props';
import { SignedIn } from '../common/SignedIn';
import { useViewer } from '../common/viewer';
import { chapterHref } from '../common/chapter-link';
import { gradeTone } from '../common/grade';
import { hrefs } from '../routes';
import {
  CHAPTER_OPTIONS,
  filterSchema,
  listParams,
  panelKeys,
  PAGE_SIZE,
  rememberScope,
  rememberedScope,
  scopes,
  studentPanelKeys,
  type QuizFilters,
  type Scope,
} from './filters';
import { useChapterNames } from '../common/useChapterNames';
import styles from './QuizList.module.css';

// The panel's fields (date fields, the chapter query) load on the first open of "Filtry", never with the listing: the
// listing budget (nfr.md, M2-3) holds only without them.
const FilterFields = lazyRetry(() => import('./FilterFields'));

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
  const viewer = useViewer();
  const problemText = useProblemText();
  const teacher = viewer.isTeacher;
  // Whoever sees drafts (R49: a teacher, an admin) gets the state badges and the Stav filter; a student never has a draft.
  const staff = teacher || viewer.isAdmin;
  const { filters, values, update, setScope, page, pageHref, searchNotice } = useListing(filterSchema, {
    path: basePath,
    // #57: a teacher's Vše / Moje / Moje koncepty is remembered on the device.
    scope: { enabled: teacher, rememberedScope, rememberScope },
  });
  const createLink = (
    <Link className={linkButtonClass('primary')} to={hrefs.create(basePath)} data-tour="quizzes-create">
      {t('list.create')}
    </Link>
  );

  const query = useListQuizzes(
    listParams(values, { userId: viewer.user?.id, isTeacher: teacher, isAdmin: viewer.isAdmin }),
    {
      query: { placeholderData: keepPreviousData },
    },
  );
  // The name of the chapter in the "Kapitola" chip (a shared link carries only its id): the same query as the filter
  // panel's select, so the cache is shared and the panel's first open costs nothing more.
  const chapters = useListChapters(CHAPTER_OPTIONS, { query: { enabled: values.chapter.length > 0 } });
  const total = query.data?.total ?? 0;
  const elements = query.data?.elements ?? [];
  // "Naposledy 86 %" on a quiz the student already wrote (board KvizyVypis): one request for the latest own result of
  // the quizzes of this page (R46; #724: whichever page it is), not one per row. A teacher's row shows the limit.
  const shownIds = elements.flatMap((quiz) => (quiz.id ? [quiz.id] : []));
  const latest = useListQuizResults(
    { latestPerQuiz: true, size: PAGE_SIZE, quizId: shownIds },
    { query: { enabled: !staff && shownIds.length > 0, staleTime: 30_000, placeholderData: keepPreviousData } },
  );
  const lastResults = new Map((latest.data?.elements ?? []).map((result) => [result.quizId, result] as const));
  // Owners seen so far: the Vlastník select offers them, and keeps the chosen one.
  const owners = useSeenAuthors(query.data, (quiz) => [
    quiz.ownerId,
    quiz.ownerName === null ? t('list.meta.unknownOwner') : quiz.ownerName,
  ]);
  const listedName = (id: string) =>
    chapters.data?.elements.find((c) => c.id === id)?.name ??
    elements.find((quiz) => quiz.chapterId === id)?.chapterName ??
    undefined;
  const otherName = useChapterNames(chapters.isPending ? [] : values.chapter.filter((id) => !listedName(id)));
  const chapterName = (id: string) => listedName(id) ?? otherName(id);

  const scopeLabel = useScopeLabel();

  const chips = useChips({ values, teacher, staff, owners, chapterName, scopeLabel, update, setScope });

  // A student's hidden teacher filters (?state, ?scope from a shared link) do not count: they are never applied.
  const filtered =
    filters.activeCount(
      teacher
        ? ['q', ...panelKeys, 'scope', 'issues']
        : staff
          ? ['q', ...panelKeys, 'issues']
          : ['q', ...studentPanelKeys],
    ) > 0;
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
                owners={[...owners].map(([id, label]) => ({ id, label }))}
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
      <SearchNotice message={searchNotice} />
      <ListingBody
        query={query}
        page={page}
        pageSize={PAGE_SIZE}
        pageHref={pageHref}
        error={{ title: t('list.error'), retry: t('common.retry'), message: problemText }}
        loading={{ label: t('list.loading'), rows: 5, variant: 'row' }}
        pastEnd={{
          title: t('list.pastEnd.title'),
          text: t('list.pastEnd.text'),
          link: (last) => t('list.pastEnd.link', { page: last }),
        }}
        empty={
          <ListEmpty filtered={filtered} teacher={teacher} createLink={createLink} onClear={() => filters.clear()} />
        }
        range={(range) => t('list.range', range)}
        pagination={{
          navigation: t('list.pagination.label'),
          previous: t('list.pagination.previous'),
          next: t('list.pagination.next'),
          page: (n) => t('list.pagination.page', { page: n }),
        }}
      >
        <EntityList busy={query.isFetching} data-tour="quizzes-list">
          {query.data?.elements?.map((quiz) => (
            <QuizRow
              key={quiz.id}
              quiz={quiz}
              basePath={basePath}
              staff={staff}
              last={quiz.id ? lastResults.get(quiz.id) : undefined}
            />
          ))}
        </EntityList>
      </ListingBody>
    </Page>
  );
}

function useScopeLabel() {
  const { t } = useTranslation('quizzes');
  return (scope: Scope) =>
    scope === 'mine'
      ? t('list.filters.scope.mine')
      : scope === 'mine-drafts'
        ? t('list.filters.scope.mineDrafts')
        : t('list.filters.scope.all');
}

interface ChipSources {
  values: QuizFilters;
  teacher: boolean;
  staff: boolean;
  owners: ReadonlyMap<string, string>;
  chapterName: (id: string) => string | undefined;
  scopeLabel: (scope: Scope) => string;
  update: (patch: Partial<QuizFilters>) => void;
  setScope: (scope: string) => void;
}

function useChips({ values, teacher, staff, owners, chapterName, scopeLabel, update, setScope }: ChipSources) {
  const { t } = useTranslation('quizzes');
  const format = useFormat();
  const day = (value: string) => format.date(`${value}T12:00:00Z`);
  return filterChips<QuizFilters>(
    [
      values.q && { id: 'q', label: t('list.filters.chip.search', { text: values.q }) },
      teacher &&
        values.scope !== 'all' && { id: 'scope', label: scopeLabel(values.scope), onRemove: () => setScope('all') },
      staff && {
        id: 'state',
        label: (id) => (id === 'draft' ? t('list.filters.chip.draft') : t('list.filters.chip.published')),
      },
      {
        id: 'owner',
        label: (id) => {
          const name = owners.get(id);
          return name === undefined ? t('list.filters.chip.ownerUnnamed') : t('list.filters.chip.owner', { name });
        },
      },
      { id: 'chapter', label: (id) => t('list.filters.chip.chapter', { name: chapterName(id) ?? id }) },
      staff && values.from && { id: 'from', label: t('list.filters.chip.from', { date: day(values.from) }) },
      staff && values.to && { id: 'to', label: t('list.filters.chip.to', { date: day(values.to) }) },
      // NAV-010 (PV-8): "Zobrazit všechny (N)" of the overview opens the list with ?issues=1.
      staff && values.issues === '1' && { id: 'issues', label: t('list.filters.chip.issues') },
    ],
    values,
    { update, removeLabel: (label) => t('list.filters.remove', { label }) },
  );
}

function ListEmpty({
  filtered,
  teacher,
  createLink,
  onClear,
}: {
  filtered: boolean;
  teacher: boolean;
  createLink: ReactNode;
  onClear: () => void;
}) {
  const { t } = useTranslation('quizzes');
  return filtered ? (
    <EmptyState
      kind="no-match"
      title={t('list.noMatch.title')}
      description={t('list.noMatch.text')}
      action={
        <Button variant="secondary" onPress={onClear}>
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
}

/** The student's latest result of a quiz, judged by the limit of its attempt. */
function LastBadge({ result }: { result: QuickQuizResult }) {
  const { t } = useTranslation('quizzes');
  const format = useFormat();
  const passPercent = passPercentOf(result.passPercent);
  const percent = format.percentage(result.percentage, { score: { passPercent } });
  return (
    <StatusBadge
      tone={gradeTone[gradeOf(result, passPercent)]}
      label={isPassed(result, passPercent) ? t('list.lastPassed', { percent }) : t('list.lastFailed', { percent })}
    />
  );
}

function QuizRow({
  quiz,
  basePath,
  staff,
  last,
}: {
  quiz: QuickQuiz;
  basePath: string;
  staff: boolean;
  last: QuickQuizResult | undefined;
}) {
  const { t } = useTranslation('quizzes');
  const format = useFormat();
  // Name and description are the teacher's plain text (R42): rendered as text, never as markup.
  const name = quiz.name?.trim() || t('common.unnamed');
  const id = quiz.id ?? '';
  // Left out (unlike null): the names could not be read, so none is shown.
  const owner =
    quiz.ownerName === undefined
      ? null
      : (quiz.ownerName ?? (staff && quiz.ownerId ? t('list.meta.unknownOwner') : null));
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
        timeBadge(t, quiz),
        // A student's row keeps this place whether it has a result or not: the result comes with a request of its own,
        // after the list, and nothing under it may move then.
        staff ? null : (
          <span key="result" className={styles.lastResult}>
            {last === undefined ? null : <LastBadge result={last} />}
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
        quiz.dueAt
          ? {
              label: t('list.meta.due'),
              value: quiz.pastDue
                ? t('list.meta.duePast', { date: format.dateTime(quiz.dueAt) })
                : format.dateTime(quiz.dueAt),
            }
          : null,
        // The owner for everyone, as in chapters: the Vlastník filter offers these names, so a student sees whom they
        // filter by.
        owner ? { label: t('list.meta.owner'), value: owner } : null,
        quiz.updated ? { label: t('list.meta.updated'), value: format.date(quiz.updated) } : null,
      ]}
    />
  );
}

/** The limit of a row; the reader's own (QZ-095) is said as hers. */
function timeBadge(t: TFunction<'quizzes'>, { timeLimit, ownTimeLimit }: QuickQuiz) {
  const label =
    ownTimeLimit === undefined
      ? timeLimit > 0 && t('list.timed', { minutes: timeLimit })
      : ownTimeLimit > 0
        ? t('list.ownTimed', { minutes: ownTimeLimit })
        : t('list.ownNoTime');
  return label ? <StatusBadge key="time" tone="info" label={label} /> : null;
}
