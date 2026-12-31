import { browserStorage } from '@mish/auth';
import { useEffect, useRef, type ReactNode } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { useListCourses } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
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
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { Pagination } from '@mish/ui/pagination';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { linkButtonClass } from '@mish/ui/link-button';
import { useProblemText } from './common/problem';
import { SignedIn } from './common/SignedIn';
import { useViewer } from './common/viewer';
import { hrefs } from './routes';
import {
  DEFAULT_SCOPE,
  filterSchema,
  hasScope,
  isStaff,
  listParams,
  pageOf,
  panelKeys,
  PAGE_SIZE,
  rememberScope,
  rememberedScope,
  scopes,
  type CourseFilters,
  type Scope,
} from './filters';
import { useCourseManager } from './manage';
import styles from './courses.module.css';

// The panel's field (Stav) loads on the first open of "Filtry", never with the listing (as the chapters' listing).
const FilterFields = lazyRetry(() => import('./FilterFields'));

// "Zapsat se kódem" loads when it is first opened, never with the listing.
const JoinDialog = lazyRetry(() => import('./groups/JoinByCode'));

const storage = () => browserStorage('localStorage');

/**
 * A description in the list: its line breaks are kept, its empty lines left out, which would otherwise take the two
 * lines the list shows.
 */
const shortened = (description: string) => description.replace(/\s*\n\s*/g, '\n');

/**
 * `/courses` (PV-4, #228; #449 the shared filter bar as the other listings). A student: "Moje kurzy" – published courses
 * with a chapter they may read (`visible=true`, CRS-030), search and sort only. A teacher: their own courses or all of
 * them (Zobrazit, Q10 A), Stav, with "Nový kurz". An admin: all courses and Stav (no creating, D2).
 * "Zapsat se kódem" is a dialog over the list; `/courses/join` is the list with that dialog open (#863). Before the
 * sign-in that address is titled by it, so the visitor knows what they sign in for. Its button adds a history entry of
 * the same address (#881), so Back closes the dialog and the list stays.
 */
export function CourseListPage(props: RemoteAppProps) {
  const { t } = useTranslation('courses');
  const atJoin = useAtJoin(props.basePath);
  return (
    <SignedIn Page={props.Page} title={atJoin ? t('list.joinByCode') : t('list.title')}>
      <Listing {...props} />
    </SignedIn>
  );
}

/** The state of the history entry the button adds. */
type JoinEntry = { join?: true } | null;

function useAtJoin(basePath: string): boolean {
  return useLocation().pathname.replace(/\/+$/, '') === hrefs.join(basePath);
}

function Listing({ Page, basePath }: RemoteAppProps) {
  const { t } = useTranslation('courses');
  const problemText = useProblemText();
  const viewer = useViewer();
  const canManage = useCourseManager();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const { search } = location;
  const pressed = (location.state as JoinEntry)?.join === true;
  const filters = useFilterState(filterSchema, [params, setParams]);
  const { values } = filters;
  const teacher = viewer.isTeacher;
  const navigate = useNavigate();
  const atJoin = useAtJoin(basePath);
  const joining = pressed || atJoin;
  const manager = isStaff(viewer);
  const scoped = hasScope(viewer);

  // As the chapters' #57: a teacher's Moje kurzy / Všechny kurzy is remembered on the device. Applied once to a listing
  // opened without a scope in its URL, replacing the history entry (Back must not land on the other scope).
  const appliedRef = useRef(false);
  useEffect(() => {
    if (appliedRef.current || !scoped) return;
    appliedRef.current = true;
    const scope = rememberedScope(storage());
    if (scope && scope !== DEFAULT_SCOPE && !params.has('scope'))
      setParams(writeFilters(filterSchema, { scope }, params), { replace: true });
  }, [scoped, params, setParams]);

  const courses = useListCourses(listParams(values, viewer), { query: { placeholderData: keepPreviousData } });
  const title = manager ? t('list.title') : t('list.mine');
  const page = pageOf(values);
  // #391: the request carries at most MAX_SEARCH_TEXT characters (listParams); the box keeps the whole text.
  const searchShortened = shortenQuery(values.q, MAX_SEARCH_TEXT).shortened;
  const shortenedText = useSearchShortenedText();
  const total = courses.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const elements = courses.data?.elements ?? [];
  const failed = courses.isError && !courses.data;
  const empty = courses.data !== undefined && elements.length === 0;
  /**
   * Where the keyboard goes once the dialog is closed, when what opened it cannot take it back: the address has no
   * button ('title'), nor has a page read again with the dialog open; the empty list's button goes with the empty list
   * once a joined group brought a course ('empty').
   */
  const refocusJoinRef = useRef<'title' | 'empty' | null>(pressed ? 'title' : null);
  useEffect(() => {
    const to = refocusJoinRef.current;
    if (joining || !to || (to === 'empty' && empty)) return;
    refocusJoinRef.current = null;
    const timer = setTimeout(() => {
      // From the empty list only a keyboard that was dropped: the person may have gone elsewhere meanwhile.
      if (to === 'empty' && document.activeElement !== document.body) return;
      document.querySelector<HTMLElement>('[data-tour="courses-join"]')?.focus();
    }, 50);
    return () => clearTimeout(timer);
  }, [joining, empty]);
  // One entry per opened dialog and one step back per closed one: a press again before the page has moved does nothing.
  const openingRef = useRef(false);
  const leftRef = useRef(false);
  useEffect(() => {
    openingRef.current = false;
    leftRef.current = false;
  }, [location.key]);
  const listingRef = useRef<HTMLDivElement>(null);
  const openJoin = () => {
    if (openingRef.current || pressed) return;
    openingRef.current = true;
    // A search still waiting for its pause belongs to the list's entry, not to the dialog's: it is sent first, as by
    // Enter in its box.
    listingRef.current?.querySelector('form')?.requestSubmit();
    setTimeout(
      () =>
        void navigate(
          { pathname: basePath, search: window.location.search },
          { state: { ...SAME_PAGE_STATE, join: true } },
        ),
    );
  };
  const closeJoin = () => {
    if (leftRef.current) return;
    leftRef.current = true;
    if (!atJoin) return void navigate(-1);
    refocusJoinRef.current = 'title';
    // In place of the entry of /courses/join: Back does not stop at the list twice.
    void navigate({ pathname: basePath, search }, { replace: true, state: SAME_PAGE_STATE });
  };
  // #443: the h1 names the listing: after a pressed "Zkusit znovu" that brought the courses, the keyboard goes there (one
  // that failed again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(courses.data !== undefined, failed);

  const create = teacher ? (
    <Link className={linkButtonClass('primary')} to={hrefs.create(basePath)} data-tour="courses-create">
      {t('list.create')}
    </Link>
  ) : null;
  // #457: the module's own pages next to the listing. The teacher and the admin manage groups (the admin reads all of
  // them); every role may join a group with a code (#234).
  const pageActions = (
    <span className={styles.pageActions}>
      {create}
      {manager ? (
        <Link className={linkButtonClass('secondary')} to={hrefs.groups(basePath)}>
          {t('list.groups')}
        </Link>
      ) : null}
      <Button
        variant="secondary"
        onPress={() => {
          refocusJoinRef.current = null;
          openJoin();
        }}
        data-tour="courses-join"
      >
        {t('list.joinByCode')}
      </Button>
    </span>
  );

  const update = (patch: Partial<CourseFilters>, typing = false) => filters.update({ ...patch, page: '' }, { typing });
  const scopeLabel = (scope: Scope) => (scope === 'all' ? t('list.filters.scope.all') : t('list.filters.scope.mine'));
  function setScope(scope: string) {
    rememberScope(storage(), scope as Scope);
    update({ scope: scope as Scope });
  }

  const chips: FilterChip[] = [];
  const chip = (id: string, label: string, onRemove: () => void) =>
    chips.push({ id, label, removeLabel: t('list.filters.remove', { label }), onRemove });
  if (values.q) chip('q', t('list.filters.chip.search', { text: values.q }), () => update({ q: '' }));
  if (scoped && values.scope !== DEFAULT_SCOPE) chip('scope', scopeLabel(values.scope), () => setScope(DEFAULT_SCOPE));
  if (manager)
    for (const id of values.state)
      chip(`state:${id}`, id === 'draft' ? t('list.filters.chip.draft') : t('list.filters.chip.published'), () =>
        update({ state: values.state.filter((v) => v !== id) }),
      );

  const from = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);
  // Only what narrows counts: "Všechny kurzy" widens, and a student's Stav from a shared link is never applied.
  const filtered = filters.activeCount(manager ? ['q', ...panelKeys] : ['q']) > 0;
  const pageHref = (n: number) => {
    const next = writeFilters(filterSchema, { page: n > 1 ? String(n) : '' }, params).toString();
    return next ? `?${next}` : basePath;
  };

  let body: ReactNode;
  if (failed) {
    body = (
      <Notification
        tone="danger"
        title={t('list.error')}
        action={
          <Button
            variant="secondary"
            id={retryFocus.retryId}
            onPress={(event) => retryFocus.arm(event.target, courses.refetch())}
          >
            {t('retry')}
          </Button>
        }
      >
        {problemText(courses.error)}
      </Notification>
    );
  } else if (courses.isPending) {
    body = <Skeleton label={t('list.loading')} rows={3} />;
  } else if (elements.length === 0 && total > 0) {
    // A page past the end (an old shared link, courses deleted meanwhile): the way back is the last page, same filters.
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
      <EmptyState
        title={manager ? t('list.empty.teacherTitle') : t('list.empty.studentTitle')}
        description={manager ? t('list.empty.teacherText') : t('list.empty.studentText')}
        // Joining by a code is the one step a student can take (#663).
        action={
          manager ? (
            create
          ) : (
            <Button
              onPress={() => {
                refocusJoinRef.current = 'empty';
                openJoin();
              }}
            >
              {t('list.joinByCode')}
            </Button>
          )
        }
      />
    );
  } else {
    body = (
      <>
        <EntityList aria-label={title} busy={courses.isFetching}>
          {elements.map((course) => (
            <EntityRow
              key={course.id}
              title={<Link to={hrefs.detail(basePath, course.id ?? '')}>{course.name || t('common.unnamed')}</Link>}
              badges={[
                manager ? (
                  <StatusBadge
                    key="state"
                    tone={course.state === 'published' ? 'success' : 'neutral'}
                    label={course.state === 'published' ? t('state.published') : t('state.draft')}
                  />
                ) : null,
              ]}
              description={
                course.description ? <span className={styles.lines}>{shortened(course.description)}</span> : null
              }
              clampDescription
              meta={[
                { value: t('list.chapters', { count: course.chapterIds.length }) },
                manager && viewer.user && course.ownerIds.includes(viewer.user.id) ? { value: t('list.own') } : null,
              ]}
              action={
                canManage(course) && course.id ? (
                  <Link
                    className={linkButtonClass('secondary')}
                    to={hrefs.edit(basePath, course.id)}
                    aria-label={t('list.editLabel', { name: course.name ?? '' })}
                  >
                    {t('list.edit')}
                  </Link>
                ) : null
              }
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
    <Page title={title} actions={pageActions}>
      <div ref={listingRef} className={styles.page}>
        <FilterBar
          label={t('list.filters.label')}
          search={{
            label: t('list.filters.search'),
            placeholder: t('list.filters.searchPlaceholder'),
            value: values.q,
            // One request per pause in typing, not per letter (as the chapters, #253).
            debounceMs: 300,
            onChange: (value) => update({ q: value }, true),
          }}
          {...(scoped
            ? {
                scope: {
                  label: t('list.filters.scope.label'),
                  options: scopes.map((id) => ({ id, label: scopeLabel(id) })),
                  value: values.scope,
                  onChange: setScope,
                },
              }
            : {})}
          {...(manager
            ? {
                panel: {
                  buttonLabel: t('list.filters.panel'),
                  activeCount: filters.activeCount(panelKeys),
                  activeCountLabel: (count: number) => t('list.filters.activeCount', { count }),
                  children: (
                    <LazySection>
                      <FilterFields values={values} onChange={(patch) => update(patch)} />
                    </LazySection>
                  ),
                },
              }
            : {})}
          sort={{
            label: t('list.filters.sort.label'),
            options: [
              { id: 'name', label: t('list.filters.sort.name') },
              { id: 'updated', label: t('list.filters.sort.updated') },
              { id: 'created', label: t('list.filters.sort.created') },
            ],
            value: values.sort,
            onChange: (id) => update({ sort: id as CourseFilters['sort'] }),
          }}
          resultCount={courses.data ? t('list.count', { count: total }) : t('list.counting')}
          // #425: after a failure the error below speaks, not "counting" next to it.
          failed={failed}
          chips={chips}
          clearAll={{ label: t('list.filters.clearAll'), onClear: () => filters.clear() }}
        />
        {/* #391: a polite live region, present from the start, so a screen reader hears the notice when it appears. */}
        <SearchNotice message={searchShortened ? shortenedText(MAX_SEARCH_TEXT) : null} />
        {body}
      </div>
      {joining ? (
        <LazySection floating onClose={closeJoin}>
          <JoinDialog onClose={closeJoin} />
        </LazySection>
      ) : null}
    </Page>
  );
}
