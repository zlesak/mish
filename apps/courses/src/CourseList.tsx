import { useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { useListCourses, type ListCoursesParams } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { Notification, usePageRetryFocus } from '@mish/ui/notification';
import { Pagination } from '@mish/ui/pagination';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { useProblemText } from './common/problem';
import { SignedIn } from './common/SignedIn';
import { useViewer } from './common/viewer';
import { hrefs } from './routes';
import links from './common/links.module.css';
import { useCourseManager } from './manage';
import styles from './courses.module.css';

const PAGE_SIZE = 20;
/** `?scope=all`: a teacher's listing of every course (Q10 A); without it the teacher's own ("Moje kurzy"). */
const SCOPE_PARAM = 'scope';
const SCOPE_ALL = 'all';

/**
 * `/courses` (PV-4, #228). A student: "Moje kurzy" – published courses with a chapter they may read
 * (`visible=true`, CRS-030). A teacher: their own courses (`mine=true`) or all of them (Q10 A), with "Nový kurz". An
 * admin: all courses (no creating, D2).
 */
export function CourseListPage(props: RemoteAppProps) {
  const { t } = useTranslation('courses');
  return (
    <SignedIn Page={props.Page} title={t('list.title')}>
      <Listing {...props} />
    </SignedIn>
  );
}

function Listing({ Page, basePath }: RemoteAppProps) {
  const { t } = useTranslation('courses');
  const problemText = useProblemText();
  const viewer = useViewer();
  const canManage = useCourseManager();
  const [params] = useSearchParams();
  const [page, setPage] = useState(1);
  const teacher = viewer.isTeacher;
  const manager = teacher || viewer.isAdmin;
  const all = viewer.isAdmin || (teacher && params.get(SCOPE_PARAM) === SCOPE_ALL);
  const filter: ListCoursesParams = !manager ? { visible: true } : all ? {} : { mine: true };
  const courses = useListCourses(
    { ...filter, sortBy: 'name', sortDir: 'asc', page: page - 1, size: PAGE_SIZE },
    { query: { placeholderData: keepPreviousData } },
  );
  const title = manager ? t('list.title') : t('list.mine');
  // #443: the h1 names the listing: after a pressed "Zkusit znovu" that brought the courses, the keyboard goes there (one
  // that failed again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(courses.isSuccess, courses.isError);

  const create = teacher ? (
    <Link className={links.primaryLink} to={hrefs.create(basePath)}>
      {t('list.create')}
    </Link>
  ) : null;

  const total = courses.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const from = (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(total, page * PAGE_SIZE);

  return (
    <Page title={title} {...(create ? { actions: create } : {})}>
      <div className={styles.page}>
        <p className={styles.intro}>{manager ? t('list.introTeacher') : t('list.introStudent')}</p>
        {teacher ? (
          <nav className={styles.scope} aria-label={t('list.scope.label')}>
            <Link
              className={links.quietLink}
              to={{ search: '' }}
              aria-current={all ? undefined : 'page'}
              onClick={() => setPage(1)}
            >
              {t('list.scope.mine')}
            </Link>
            <Link
              className={links.quietLink}
              to={{ search: `?${SCOPE_PARAM}=${SCOPE_ALL}` }}
              aria-current={all ? 'page' : undefined}
              onClick={() => setPage(1)}
            >
              {t('list.scope.all')}
            </Link>
          </nav>
        ) : null}
        {courses.isPending ? (
          <Skeleton label={t('list.loading')} rows={3} />
        ) : courses.isError ? (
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
        ) : courses.data.elements.length === 0 ? (
          <EmptyState
            title={manager ? t('list.empty.teacherTitle') : t('list.empty.studentTitle')}
            description={manager ? t('list.empty.teacherText') : t('list.empty.studentText')}
            {...(create ? { action: create } : {})}
          />
        ) : (
          <>
            <ul className={styles.rows} aria-label={title}>
              {courses.data.elements.map((course) => (
                <li key={course.id} className={styles.row}>
                  <div className={styles.main}>
                    <h2 className={styles.title}>
                      <Link to={hrefs.detail(basePath, course.id ?? '')}>{course.name || t('common.unnamed')}</Link>
                    </h2>
                    {course.description ? <p className={styles.description}>{course.description}</p> : null}
                    <p className={styles.meta}>
                      <span>{t('list.chapters', { count: course.chapterIds.length })}</span>
                      {manager ? (
                        <StatusBadge
                          tone={course.state === 'published' ? 'success' : 'neutral'}
                          label={course.state === 'published' ? t('state.published') : t('state.draft')}
                        />
                      ) : null}
                      {manager && viewer.user && course.ownerIds.includes(viewer.user.id) ? (
                        <span>{t('list.own')}</span>
                      ) : null}
                    </p>
                  </div>
                  {canManage(course) && course.id ? (
                    <Link
                      className={links.quietLink}
                      to={hrefs.edit(basePath, course.id)}
                      aria-label={t('list.editLabel', { name: course.name ?? '' })}
                    >
                      {t('list.edit')}
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
            <div className={styles.pager}>
              <p className={styles.muted}>{t('list.range', { from, to, total })}</p>
              {pageCount > 1 ? (
                <Pagination
                  page={page}
                  pageCount={pageCount}
                  onPageChange={setPage}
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
        )}
      </div>
    </Page>
  );
}
