import type { ReactNode } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link } from 'react-router';
import { useListChapterReadingProgress, useListChapters, type QuickChapter } from '@mish/api-client/chapters';
import { useListModelsByIds } from '@mish/api-client/models';
import {
  readingCounts,
  readingState,
  ReadingIcon,
  useReadingText,
  type ReadingCount,
} from '@mish/course-context/reading';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { ListingBody } from '@mish/remote-kit/listing-body';
import { ModelPicture } from '@mish/remote-kit/model-picture';
import { filterChips, useListing, useSeenAuthors } from '@mish/remote-kit/use-listing';
import { Button, linkButtonClass } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { FilterBar, SearchNotice } from '@mish/ui/filter-bar';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { StatusBadge } from '@mish/ui/status-badge';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { useViewer } from '../common/viewer';
import { ImportAction, useMoodleImport } from '../import/ImportAction';
import { hrefs, SEARCH_PARAM } from '../routes';
import {
  filterSchema,
  listParams,
  panelKeys,
  PAGE_SIZE,
  rememberScope,
  rememberedScope,
  scopes,
  studentPanelKeys,
  type ChapterFilters,
  type Scope,
} from './filters';
import styles from './ChapterList.module.css';

// The panel's fields (date fields, the model query) load on the first open of "Filtry", never with the listing: the
// listing budget (nfr.md, M2-3) holds only without them.
const FilterFields = lazyRetry(() => import('./FilterFields'));

/** `/chapters`: the listing of chapters, the target of the logo (#25, #91, #116, board KVypis). */
export function ChapterList(props: RemoteAppProps) {
  const { t } = useTranslation('chapters');
  return (
    <SignedIn Page={props.Page} title={t('page.title')}>
      <Listing {...props} />
    </SignedIn>
  );
}

function Listing({ Page, basePath }: RemoteAppProps) {
  const { t } = useTranslation('chapters');
  const viewer = useViewer();
  const problemText = useProblemText();
  const teacher = viewer.isTeacher;
  const staff = teacher || viewer.isAdmin;
  // Teachers create chapters in the editor (M2-10); the button exists only for them, the API checks the role anyway.
  // M2-11: "Importovat z Moodle" next to it while the flag `chapters.moodle-import` is on.
  const moodleImport = useMoodleImport();
  // Groups and "Zapsat se kódem" are in the remote courses since #457.
  const createLink = (
    <span className={styles.actions}>
      <Link className={linkButtonClass('primary')} to={hrefs.create(basePath)} data-tour="chapters-create">
        {t('list.create')}
      </Link>
      {moodleImport ? <ImportAction basePath={basePath} /> : null}
    </span>
  );
  const pageActions = teacher ? createLink : null;
  const { filters, values, update, setScope, page, pageHref, searchNotice } = useListing(filterSchema, {
    path: basePath,
    // #57: a teacher's Vše / Moje / Moje koncepty is remembered on the device.
    scope: { enabled: teacher, rememberedScope, rememberScope },
  });

  const query = useListChapters(
    listParams(values, { userId: viewer.user?.id, isTeacher: teacher, isAdmin: viewer.isAdmin }),
    // #391, #410: a refused request (a 4xx) is not asked again (the shell's default retry); its message shows at once.
    { query: { placeholderData: keepPreviousData } },
  );
  const modelName = useModelName(values.model);
  const total = query.data?.total ?? 0;
  const elements = query.data?.elements ?? [];
  // CH-054: the progress is the student's own reading; a teacher or an admin sees the list without it.
  const progressOf = useRowProgress(elements, !staff);
  // Owners seen so far: the Vlastník select offers them, and keeps the chosen one.
  const owners = useSeenAuthors(query.data, (chapter) => [
    chapter.ownerId,
    chapter.ownerName === null ? t('list.meta.unknownOwner') : chapter.ownerName,
  ]);
  const scopeLabel = useScopeLabel();

  const chips = useChips({
    values,
    teacher,
    staff,
    owners,
    modelName,
    scopeLabel,
    update,
    setScope,
  });

  // A student's hidden teacher filters (?state, ?scope, ?from from a shared link) do not count: they are never applied.
  const filtered =
    filters.activeCount(
      teacher
        ? ['q', ...panelKeys, 'scope', 'issues']
        : staff
          ? ['q', ...studentPanelKeys, 'issues']
          : ['q', ...studentPanelKeys],
    ) > 0;
  return (
    <Page title={t('page.title')} actions={pageActions}>
      <FilterBar
        label={t('list.filters.label')}
        // #462: the one search of the listing is full text: a chapter is found by its name or its text (SRC-007),
        // with the other filters applied; the placeholder says so, the (hidden) label stays the field's name.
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
          activeCount: filters.activeCount(teacher ? panelKeys : studentPanelKeys),
          activeCountLabel: (count) => t('list.filters.activeCount', { count }),
          children: (
            <LazySection>
              <FilterFields
                values={values}
                teacher={teacher}
                owners={[...owners].map(([id, label]) => ({ id, label }))}
                modelName={modelName}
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
          onChange: (id) => update({ sort: id as ChapterFilters['sort'] }),
        }}
        resultCount={query.data ? t('list.count', { count: total }) : t('list.counting')}
        // #425 (as #391 in the chapters): after a failure the error below speaks, not "counting" next to it.
        failed={query.isError && !query.data}
        chips={chips}
        clearAll={{ label: t('list.filters.clearAll'), onClear: () => filters.clear() }}
      />
      {/* #391: a polite live region, present from the start so a screen reader hears the notice when it appears. */}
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
          <ListEmpty
            filtered={filtered}
            teacher={teacher}
            moodleImport={!!moodleImport}
            createLink={createLink}
            onClear={() => filters.clear()}
          />
        }
        range={(range) => t('list.range', range)}
        pagination={{
          navigation: t('list.pagination.label'),
          previous: t('list.pagination.previous'),
          next: t('list.pagination.next'),
          page: (n) => t('list.pagination.page', { page: n }),
        }}
      >
        <EntityList busy={query.isFetching} data-tour="chapters-list">
          {query.data?.elements?.map((chapter) => (
            <ChapterRow
              key={chapter.id}
              chapter={chapter}
              basePath={basePath}
              teacher={teacher}
              staff={staff}
              // Whose it is and what one may do with it: said to a teacher; the admin may do everything.
              explain={teacher && !viewer.isAdmin}
              progress={progressOf(chapter.id ?? '')}
              searched={values.q}
            />
          ))}
        </EntityList>
      </ListingBody>
    </Page>
  );
}

/** The names of the models in the "Obsahuje model" chips (a shared link carries only their ids; at most 20 = one batch). */
function useModelName(ids: readonly string[]) {
  const chosenModels = useListModelsByIds(
    { ids: [...ids] },
    { query: { enabled: ids.length > 0, placeholderData: keepPreviousData } },
  );
  return (id: string) => chosenModels.data?.find((m) => m.id === id)?.name ?? undefined;
}

function useScopeLabel() {
  const { t } = useTranslation('chapters');
  return (scope: Scope) =>
    scope === 'mine'
      ? t('list.filters.scope.mine')
      : scope === 'mine-drafts'
        ? t('list.filters.scope.mineDrafts')
        : t('list.filters.scope.all');
}

interface ChipSources {
  values: ChapterFilters;
  teacher: boolean;
  staff: boolean;
  owners: ReadonlyMap<string, string>;
  modelName: (id: string) => string | undefined;
  scopeLabel: (scope: Scope) => string;
  update: (patch: Partial<ChapterFilters>) => void;
  setScope: (scope: string) => void;
}

function useChips({ values, teacher, staff, owners, modelName, scopeLabel, update, setScope }: ChipSources) {
  const { t } = useTranslation('chapters');
  const format = useFormat();
  const day = (value: string) => format.date(`${value}T12:00:00Z`);
  return filterChips<ChapterFilters>(
    [
      values.q && { id: 'q', label: t('list.filters.chip.search', { text: values.q }) },
      teacher &&
        values.scope !== 'all' && { id: 'scope', label: scopeLabel(values.scope), onRemove: () => setScope('all') },
      teacher && {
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
      { id: 'model', label: (id) => t('list.filters.chip.model', { name: modelName(id) ?? id }) },
      teacher && values.from && { id: 'from', label: t('list.filters.chip.from', { date: day(values.from) }) },
      teacher && values.to && { id: 'to', label: t('list.filters.chip.to', { date: day(values.to) }) },
      // NAV-010 (PV-8): "Zobrazit všechny (N)" of the overview opens the list with ?issues=1.
      staff && values.issues === '1' && { id: 'issues', label: t('list.filters.chip.issues') },
    ],
    values,
    { update, removeLabel: (label) => t('list.filters.remove', { label }) },
  );
}

/** What a row knows of the student's progress: not yet (or never, after a failure), or a count – none: not started. */
type RowProgress = { known: false } | { known: true; count: ReadingCount | undefined };

/**
 * The progress of the chapters shown (#669): one request for exactly them, whatever the filters, the sorting, the page
 * and the number of chapters the student has started. The list does not wait for it; a failure says nothing.
 */
function useRowProgress(chapters: readonly QuickChapter[], enabled: boolean): (id: string) => RowProgress | null {
  // Sorted: another order of the same chapters is the same question.
  const ids = chapters.flatMap((chapter) => (chapter.id ? [chapter.id] : [])).sort();
  const query = useListChapterReadingProgress(
    { chapterId: ids, size: PAGE_SIZE },
    { query: { enabled: enabled && ids.length > 0, retry: false, placeholderData: keepPreviousData } },
  );
  if (!enabled) return () => null;
  // An answer without a list (e.g. a page of a proxy with 200) says as little as a failed one.
  const started = query.data?.elements;
  const counts = readingCounts(started ?? []);
  return (id) => {
    const count = counts.get(id);
    if (count) return { known: true, count };
    // An answer about other chapters (the previous page's, kept meanwhile) does not say this one is not started.
    return started && !query.isPlaceholderData ? { known: true, count: undefined } : { known: false };
  };
}

/**
 * The line under a row's description. It is there, unseen, before the answer comes, so nothing moves when it does: the
 * hidden words are the longest usual ones.
 */
function ProgressLine({ progress }: { progress: RowProgress }) {
  const { t } = useTranslation('chapters');
  const readingText = useReadingText();
  const count = progress.known ? progress.count : { read: 0, total: 1 };
  return (
    <span className={styles.progress} data-progress aria-hidden={progress.known ? undefined : true}>
      <ReadingIcon state={readingState(count)} />
      <span>
        <span className={styles.spoken}>{t('list.yourProgress')} </span>
        {readingText(count)}
      </span>
    </span>
  );
}

function ListEmpty({
  filtered,
  teacher,
  moodleImport,
  createLink,
  onClear,
}: {
  filtered: boolean;
  teacher: boolean;
  moodleImport: boolean;
  createLink: ReactNode;
  onClear: () => void;
}) {
  const { t } = useTranslation('chapters');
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
    // The teacher's first step (board KStavy "Prázdný výpis"): create in the editor or import from Moodle (M2-11).
    <EmptyState
      kind="no-content"
      title={t('list.empty.title')}
      description={
        teacher ? (moodleImport ? t('list.empty.teacherImport') : t('list.empty.teacher')) : t('list.empty.student')
      }
      {...(teacher ? { action: createLink } : {})}
    />
  );
}

function ChapterRow({
  chapter,
  basePath,
  teacher,
  staff,
  explain,
  progress,
  searched,
}: {
  chapter: QuickChapter;
  basePath: string;
  teacher: boolean;
  staff: boolean;
  explain: boolean;
  progress: RowProgress | null;
  searched: string;
}) {
  const { t } = useTranslation('chapters');
  const format = useFormat();
  // Name and description are the teacher's plain text (DEVCR-M2-5 note): rendered as text, never as markup.
  const name = chapter.name ?? t('common.unnamed');
  // Left out (unlike null): the names could not be read, so none is shown.
  const owner =
    chapter.ownerName === undefined
      ? null
      : (chapter.ownerName ?? (staff && chapter.ownerId ? t('list.meta.unknownOwner') : null));
  const right = explain && chapter.myRight !== 'owner' && chapter.myRight !== undefined ? chapter.myRight : false;
  return (
    <EntityRow
      picture={
        chapter.mainModelPictureId && chapter.mainModelId ? (
          <ModelPicture modelId={chapter.mainModelId} pictureId={chapter.mainModelPictureId} />
        ) : undefined
      }
      // #1058: the reader searches the word of the list again (`?q=`, PV-11).
      title={
        <Link
          to={`${hrefs.detail(basePath, chapter.id ?? '')}${searched ? `?${SEARCH_PARAM}=${encodeURIComponent(searched)}` : ''}`}
        >
          {name}
        </Link>
      }
      badges={[
        teacher ? (
          <StatusBadge
            key="state"
            tone={chapter.state === 'published' ? 'success' : 'neutral'}
            label={chapter.state === 'published' ? t('list.state.published') : t('list.state.draft')}
          />
        ) : null,
      ]}
      description={
        progress || right !== false ? (
          <>
            {chapter.description}
            {progress ? <ProgressLine progress={progress} /> : null}
            {right === false ? null : (
              // Not among the `meta`: a value without a label would stand behind an empty one there.
              <span className={styles.right}>
                {right === 'edit'
                  ? t('list.meta.right.edit')
                  : right === 'share'
                    ? t('list.meta.right.share')
                    : t('list.meta.right.read')}
              </span>
            )}
          </>
        ) : (
          chapter.description
        )
      }
      meta={[
        { label: t('list.meta.models'), value: format.number(chapter.modelIds?.length ?? 0) },
        owner ? { label: t('list.meta.owner'), value: owner } : null,
        chapter.updated ? { label: t('list.meta.updated'), value: format.date(chapter.updated) } : null,
      ]}
    />
  );
}
