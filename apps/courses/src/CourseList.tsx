import { useEffect, useRef, type ReactNode } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router';
import { useListCourses, type Course } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { ListingBody } from '@mish/remote-kit/listing-body';
import { filterChips, useListing } from '@mish/remote-kit/use-listing';
import { Button, linkButtonClass } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { EntityList, EntityRow } from '@mish/ui/entity-row';
import { FilterBar, SearchNotice } from '@mish/ui/filter-bar';
import { LazySection, lazyRetry } from '@mish/ui/notification';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { StatusBadge } from '@mish/ui/status-badge';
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
  const teacher = viewer.isTeacher;
  const manager = isStaff(viewer);
  const scoped = hasScope(viewer);

  const { filters, values, update, setScope, page, pageHref, searchNotice } = useListing(filterSchema, {
    path: basePath,
    // As the chapters' #57: a teacher's Moje kurzy / Všechny kurzy is remembered on the device.
    scope: { enabled: scoped, rememberedScope, rememberScope },
  });

  const courses = useListCourses(listParams(values, viewer), { query: { placeholderData: keepPreviousData } });
  const title = manager ? t('list.title') : t('list.mine');
  const total = courses.data?.total ?? 0;
  const empty = courses.data !== undefined && !courses.data?.elements?.length;
  const { joining, listingRef, openJoin, closeJoin } = useJoinDialog(basePath, empty);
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
      <Button variant="secondary" onPress={() => openJoin(null)} data-tour="courses-join">
        {t('list.joinByCode')}
      </Button>
    </span>
  );

  const scopeLabel = useScopeLabel();
  const chips = useChips({ values, scoped, manager, scopeLabel, update, setScope });
  // Only what narrows counts: "Všechny kurzy" widens, and a student's Stav from a shared link is never applied.
  const filtered = filters.activeCount(manager ? ['q', ...panelKeys] : ['q']) > 0;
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
          failed={courses.isError && !courses.data}
          chips={chips}
          clearAll={{ label: t('list.filters.clearAll'), onClear: () => filters.clear() }}
        />
        {/* #391: a polite live region, present from the start, so a screen reader hears the notice when it appears. */}
        <SearchNotice message={searchNotice} />
        <ListingBody
          query={courses}
          page={page}
          pageSize={PAGE_SIZE}
          pageHref={pageHref}
          error={{ title: t('list.error'), retry: t('retry'), message: problemText }}
          loading={{ label: t('list.loading'), rows: 5, variant: 'row' }}
          pastEnd={{
            title: t('list.pastEnd.title'),
            text: t('list.pastEnd.text'),
            link: (last) => t('list.pastEnd.link', { page: last }),
          }}
          empty={
            <ListEmpty
              filtered={filtered}
              manager={manager}
              create={create}
              onClear={() => filters.clear()}
              onJoin={() => openJoin('empty')}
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
          <EntityList aria-label={title} busy={courses.isFetching}>
            {courses.data?.elements?.map((course) => (
              <CourseRow
                key={course.id}
                course={course}
                basePath={basePath}
                manager={manager}
                own={manager && !!viewer.user && course.ownerIds.includes(viewer.user.id)}
                editable={canManage(course)}
              />
            ))}
          </EntityList>
        </ListingBody>
      </div>
      {joining ? (
        <LazySection floating onClose={closeJoin}>
          <JoinDialog basePath={basePath} onClose={closeJoin} />
        </LazySection>
      ) : null}
    </Page>
  );
}

/**
 * The dialog "Zapsat se kódem" over the list: open by the button's history entry or by the address `/courses/join`.
 * `empty`: the list is read and has no course.
 */
function useJoinDialog(basePath: string, empty: boolean) {
  const location = useLocation();
  const { search } = location;
  const pressed = (location.state as JoinEntry)?.join === true;
  const navigate = useNavigate();
  const atJoin = useAtJoin(basePath);
  const joining = pressed || atJoin;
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
  /** `refocus`: where the keyboard goes once the dialog is closed (see above). */
  const openJoin = (refocus: 'empty' | null) => {
    refocusJoinRef.current = refocus;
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
  return { joining, listingRef, openJoin, closeJoin };
}

function useScopeLabel() {
  const { t } = useTranslation('courses');
  return (scope: Scope) => (scope === 'all' ? t('list.filters.scope.all') : t('list.filters.scope.mine'));
}

interface ChipSources {
  values: CourseFilters;
  scoped: boolean;
  manager: boolean;
  scopeLabel: (scope: Scope) => string;
  update: (patch: Partial<CourseFilters>) => void;
  setScope: (scope: string) => void;
}

function useChips({ values, scoped, manager, scopeLabel, update, setScope }: ChipSources) {
  const { t } = useTranslation('courses');
  return filterChips<CourseFilters>(
    [
      values.q && { id: 'q', label: t('list.filters.chip.search', { text: values.q }) },
      scoped &&
        values.scope !== DEFAULT_SCOPE && {
          id: 'scope',
          label: scopeLabel(values.scope),
          onRemove: () => setScope(DEFAULT_SCOPE),
        },
      manager && {
        id: 'state',
        label: (id) => (id === 'draft' ? t('list.filters.chip.draft') : t('list.filters.chip.published')),
      },
    ],
    values,
    { update, removeLabel: (label) => t('list.filters.remove', { label }) },
  );
}

function ListEmpty({
  filtered,
  manager,
  create,
  onClear,
  onJoin,
}: {
  filtered: boolean;
  manager: boolean;
  create: ReactNode;
  onClear: () => void;
  onJoin: () => void;
}) {
  const { t } = useTranslation('courses');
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
    <EmptyState
      title={manager ? t('list.empty.teacherTitle') : t('list.empty.studentTitle')}
      description={manager ? t('list.empty.teacherText') : t('list.empty.studentText')}
      // Joining by a code is the one step a student can take (#663).
      action={manager ? create : <Button onPress={onJoin}>{t('list.joinByCode')}</Button>}
    />
  );
}

function CourseRow({
  course,
  basePath,
  manager,
  own,
  editable,
}: {
  course: Course;
  basePath: string;
  manager: boolean;
  own: boolean;
  editable: boolean;
}) {
  const { t } = useTranslation('courses');
  // Only teachers and admins are told (`ownerNames`).
  const owners = course.ownerNames?.map((name) => name ?? t('list.unknownOwner')).join(', ');
  return (
    <EntityRow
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
      description={course.description ? <span className={styles.lines}>{shortened(course.description)}</span> : null}
      clampDescription
      meta={[
        { value: t('list.chapters', { count: course.chapterIds.length }) },
        own ? { value: t('list.own') } : null,
        owners ? { label: t('list.owner'), value: owners } : null,
      ]}
      action={
        editable && course.id ? (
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
  );
}
