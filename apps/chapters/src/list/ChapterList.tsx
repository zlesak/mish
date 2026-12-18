import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { useListChapters, type QuickChapter } from '@mish/api-client/chapters';
import { useListModelsByIds } from '@mish/api-client/models';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import {
  FilterBar,
  SearchNotice,
  useFilterState,
  useSearchShortenedText,
  writeFilters,
  type FilterChip,
} from '@mish/ui/filter-bar';
import { Notification, usePageRetryFocus } from '@mish/ui/notification';
import { Pagination } from '@mish/ui/pagination';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { useProblemText } from '../common/problem';
import { SignedIn } from '../common/SignedIn';
import { useViewer } from '../common/viewer';
import { ImportAction, useMoodleImport } from '../import/ImportAction';
import { CONTENT_SEARCH_PARAM, hrefs } from '../routes';
import {
  filterSchema,
  listParams,
  pageOf,
  panelKeys,
  PAGE_SIZE,
  rememberScope,
  rememberedScope,
  scopes,
  studentPanelKeys,
  type ChapterFilters,
  type Scope,
} from './filters';
import links from '../common/links.module.css';
import styles from './ChapterList.module.css';

// The panel's fields (date fields, the model query) load on the first open of "Filtry", never with the listing: the
// listing budget (nfr.md, M2-3) holds only without them.
const FilterFields = lazy(() => import('./FilterFields'));
// PV-11: the results of "Hledat v obsahu" with snippets, a chunk of its own (its switch is in the filter bar, #448).
const SearchResults = lazy(() => import('./SearchResults'));

const storage = () => (typeof window === 'undefined' ? undefined : window.localStorage);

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
  const format = useFormat();
  const viewer = useViewer();
  const problemText = useProblemText();
  const [params, setParams] = useSearchParams();
  const filters = useFilterState(filterSchema, [params, setParams]);
  const { values } = filters;
  const teacher = viewer.isTeacher;
  const staff = teacher || viewer.isAdmin;
  // Teachers create chapters in the editor (M2-10); the button exists only for them, the API checks the role anyway.
  // M2-11: "Importovat z Moodle" next to it while the flag `chapters.moodle-import` is on.
  const moodleImport = useMoodleImport();
  const createLink = (
    <span className={styles.actions}>
      <Link className={links.primaryLink} to={hrefs.create(basePath)}>
        {t('list.create')}
      </Link>
      {moodleImport ? <ImportAction basePath={basePath} /> : null}
      <Link className={links.quietLink} to={hrefs.groups(basePath)}>
        {t('list.groups')}
      </Link>
      <Link className={links.quietLink} to={hrefs.join(basePath)}>
        {t('list.joinByCode')}
      </Link>
    </span>
  );
  // V11-8 (#120): the admin manages groups too (reads all of them); a student joins with a code, and (#234) a teacher or admin may too (every role can join).
  const manageGroups = (
    <span className={styles.actions}>
      <Link className={links.quietLink} to={hrefs.groups(basePath)}>
        {t('list.groups')}
      </Link>
      <Link className={links.quietLink} to={hrefs.join(basePath)}>
        {t('list.joinByCode')}
      </Link>
    </span>
  );
  const joinLink = (
    <span className={styles.actions}>
      <Link className={links.quietLink} to={hrefs.join(basePath)}>
        {t('list.joinByCode')}
      </Link>
    </span>
  );
  const pageActions = teacher ? createLink : viewer.isAdmin ? manageGroups : joinLink;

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

  const query = useListChapters(
    listParams(values, { userId: viewer.user?.id, isTeacher: teacher, isAdmin: viewer.isAdmin }),
    // #391, #410: a refused request (a 4xx) is not asked again (the shell's default retry); its message shows at once.
    { query: { placeholderData: keepPreviousData } },
  );
  // The names of the models in the "Obsahuje model" chips (a shared link carries only their ids; at most 20 = one batch).
  const chosenModels = useListModelsByIds(
    { ids: [...values.model] },
    { query: { enabled: values.model.length > 0, placeholderData: keepPreviousData } },
  );
  const page = pageOf(values);
  // #391: the request carries at most MAX_SEARCH_TEXT characters (listParams); the box keeps the whole text.
  const searchShortened = shortenQuery(values.q, MAX_SEARCH_TEXT).shortened;
  const shortenedText = useSearchShortenedText();
  const contentSearch = params.get(CONTENT_SEARCH_PARAM) === '1';
  const total = query.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const elements = query.data?.elements ?? [];
  // #443: the h1 names the listing: after a pressed "Zkusit znovu" that brought the chapters, the keyboard goes there
  // (one that failed again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(query.data !== undefined, query.isError && !query.data);

  // Authors seen so far (the users directory is M2-9's): the Autor select offers them, and keeps the chosen one.
  // Collected while rendering a new page of results (React's "adjust state on a prop change" pattern).
  const [authors, setAuthors] = useState<{ from: unknown; map: ReadonlyMap<string, string> }>(() => ({
    from: null,
    map: new Map(),
  }));
  if (query.data && authors.from !== query.data) {
    const map = new Map(authors.map);
    for (const chapter of elements)
      if (chapter.creatorId) map.set(chapter.creatorId, chapter.creatorName ?? chapter.creatorId);
    setAuthors({ from: query.data, map });
  }

  const update = (patch: Partial<ChapterFilters>, typing = false) => filters.update({ ...patch, page: '' }, { typing });

  // #448: "i v obsahu", the switch of "Hledat v obsahu", sits in the filter bar's search row, right after the search
  // field. Its explanation is one line above the content results while it is on; while it is off, the (longer) one is
  // there for screen readers only (aria-describedby). It stays in the listing (a few lines), the results stay lazy.
  // PR #348: the switch shows a click at once. react-router renders a new URL in a transition, later than the event,
  // and a checkbox controlled by the URL alone is put back by React to the old value until then (on a slow render
  // the click looked lost). `shown` is set in the event; a change of the URL itself (Back, a link) resets it.
  const contentToggleId = useId();
  const [shownContent, setShownContent] = useState({ on: contentSearch, checked: contentSearch });
  if (shownContent.on !== contentSearch) setShownContent({ on: contentSearch, checked: contentSearch });
  const setContentSearch = (checked: boolean) => {
    setShownContent({ on: contentSearch, checked });
    const next = new URLSearchParams(params);
    if (checked) next.set(CONTENT_SEARCH_PARAM, '1');
    else next.delete(CONTENT_SEARCH_PARAM);
    setParams(next);
  };
  // A native checkbox drawn like @mish/ui's Checkbox: that one is a shared module, and one more shared module costs
  // the remote entry a consume record its budget cannot spare (nfr.md, PV-11). The visible "i v obsahu" is part of its
  // accessible name "Hledat i v obsahu kapitol" (WCAG 2.5.3), which makes sense on its own.
  const contentToggle = (
    <label className={styles.searchToggle}>
      <input
        id={contentToggleId}
        type="checkbox"
        className={styles.searchToggleInput}
        checked={shownContent.on === contentSearch ? shownContent.checked : contentSearch}
        aria-label={t('contentSearch.toggleName')}
        aria-describedby={`${contentToggleId}-hint`}
        onChange={(event) => setContentSearch(event.currentTarget.checked)}
      />
      <span>{t('contentSearch.toggle')}</span>
    </label>
  );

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
  const chip = (id: string, label: string, onRemove: () => void) =>
    chips.push({ id, label, removeLabel: t('list.filters.remove', { label }), onRemove });
  // #253: one chip per value of a multi-value criterion; removing it keeps the other values.
  const valueChips = (key: 'state' | 'author' | 'model', label: (id: string) => string) => {
    for (const id of values[key])
      chip(`${key}:${id}`, label(id), () => update({ [key]: values[key].filter((v) => v !== id) }));
  };
  if (values.q) chip('q', t('list.filters.chip.search', { text: values.q }), () => update({ q: '' }));
  if (teacher && values.scope !== 'all') chip('scope', scopeLabel(values.scope), () => setScope('all'));
  if (teacher)
    valueChips('state', (id) => (id === 'draft' ? t('list.filters.chip.draft') : t('list.filters.chip.published')));
  valueChips('author', (id) => t('list.filters.chip.author', { name: authors.map.get(id) ?? id }));
  valueChips('model', (id) =>
    t('list.filters.chip.model', { name: chosenModels.data?.find((m) => m.id === id)?.name ?? id }),
  );
  if (teacher && values.from)
    chip('from', t('list.filters.chip.from', { date: format.date(`${values.from}T12:00:00Z`) }), () =>
      update({ from: '' }),
    );
  if (teacher && values.to)
    chip('to', t('list.filters.chip.to', { date: format.date(`${values.to}T12:00:00Z`) }), () => update({ to: '' }));
  // NAV-010 (PV-8): "Zobrazit všechny (N)" of the overview opens the list with ?issues=1.
  if (staff && values.issues === '1') chip('issues', t('list.filters.chip.issues'), () => update({ issues: '' }));

  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);
  // A student's hidden teacher filters (?state, ?scope, ?from from a shared link) do not count: they are never applied.
  const filtered =
    filters.activeCount(
      teacher
        ? ['q', ...panelKeys, 'scope', 'issues']
        : staff
          ? ['q', ...studentPanelKeys, 'issues']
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
    // A page past the end (an old shared link, chapters deleted meanwhile): there are chapters, just not here
    // (DEVCR-M2-8 MINOR 3). The way back is the last page, with the same filters.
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
  } else {
    body = (
      <>
        <ul className={styles.rows} aria-busy={query.isFetching}>
          {elements.map((chapter) => (
            <ChapterRow key={chapter.id} chapter={chapter} basePath={basePath} teacher={teacher} />
          ))}
        </ul>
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
    <Page title={t('page.title')} actions={pageActions}>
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
        searchAddon={contentToggle}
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
            <FilterFields
              values={values}
              teacher={teacher}
              authors={[...authors.map].map(([id, label]) => ({ id, label }))}
              onChange={(patch) => update(patch)}
            />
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
      {/* #391: a polite live region, present from the start so a screen reader hears the notice when it appears.
          Hidden while "Hledat v obsahu" replaces the rows: its results say so for their own, longer limit. */}
      <SearchNotice message={searchShortened && !contentSearch ? shortenedText(MAX_SEARCH_TEXT) : null} />
      <p id={`${contentToggleId}-hint`} className={contentSearch ? styles.searchToggleHint : styles.visuallyHidden}>
        {contentSearch ? t('contentSearch.activeHint') : t('contentSearch.toggleHint')}
      </p>
      <Suspense fallback={null}>
        <SearchResults basePath={basePath} query={values.q} />
      </Suspense>
      {contentSearch ? null : body}
    </Page>
  );
}

function ChapterRow({ chapter, basePath, teacher }: { chapter: QuickChapter; basePath: string; teacher: boolean }) {
  const { t } = useTranslation('chapters');
  const format = useFormat();
  // Name and description are the teacher's plain text (DEVCR-M2-5 note): rendered as text, never as markup.
  const name = chapter.name ?? t('common.unnamed');
  return (
    <li className={styles.row}>
      <div className={styles.main}>
        <div className={styles.titleRow}>
          <h2 className={styles.title}>
            <Link to={hrefs.detail(basePath, chapter.id ?? '')}>{name}</Link>
          </h2>
          {teacher ? (
            <StatusBadge
              tone={chapter.state === 'published' ? 'success' : 'neutral'}
              label={chapter.state === 'published' ? t('list.state.published') : t('list.state.draft')}
            />
          ) : null}
        </div>
        {chapter.description ? <p className={styles.description}>{chapter.description}</p> : null}
        <dl className={styles.meta}>
          <div>
            <dt>{t('list.meta.models')}</dt>
            <dd>{format.number(chapter.modelIds?.length ?? 0)}</dd>
          </div>
          {chapter.creatorName ? (
            <div>
              <dt>{t('list.meta.author')}</dt>
              <dd>{chapter.creatorName}</dd>
            </div>
          ) : null}
          {chapter.updated ? (
            <div>
              <dt>{t('list.meta.updated')}</dt>
              <dd>{format.date(chapter.updated)}</dd>
            </div>
          ) : null}
        </dl>
      </div>
    </li>
  );
}
