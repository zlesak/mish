import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { useDropGone } from '@mish/api-client';
import { listChapterReadingProgress, type ReadingChapter } from '@mish/api-client/chapters';
import { useGetCourse, type Course, type CourseChapter } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { usePageRetryFocus } from '@mish/ui/notification';
import { ErrorLayout, useHeadingFocusWhen } from '@mish/ui/page';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { chapterInCourseHref, COURSE_PROGRESS_KEY, rememberCourse } from '@mish/course-context';
import { ChapterTimeline, type ChapterState, type TimelineStep } from './ChapterTimeline';
import { useProblemText } from './common/problem';
import { SignedIn } from './common/SignedIn';
import { hrefs } from './routes';
import links from './common/links.module.css';
import { isCourseMissing, useCourseManager } from './manage';
import { useViewer } from './common/viewer';
import { reachBadge } from './order';
import styles from './courses.module.css';

/** Reading-progress pages read to find the course's chapters (20 rows each, newest visit first; R55-like cap). */
const PROGRESS_PAGES = 5;
const PROGRESS_SIZE = 20;

type Progress = ReadonlyMap<string, { read: number; total: number }>;

/**
 * The reader's progress in the course's chapters, from the listing of chapters they have started (newest first): read
 * page by page until every chapter of the course is found or {@link PROGRESS_PAGES} pages are read. A chapter not
 * found is "not started". A failure just leaves the progress out.
 */
function useCourseProgress(course: Course | undefined) {
  const ids = (course?.chapters ?? []).map((c) => c.chapterId);
  return useQuery({
    queryKey: [COURSE_PROGRESS_KEY, course?.id, ids],
    enabled: ids.length > 0,
    retry: false,
    queryFn: async ({ signal }): Promise<Progress> => {
      const wanted = new Set(ids);
      const found = new Map<string, { read: number; total: number }>();
      for (let page = 0; page < PROGRESS_PAGES; page += 1) {
        const result = await listChapterReadingProgress({ page, size: PROGRESS_SIZE }, { signal });
        result.elements.forEach((entry: ReadingChapter) => {
          const id = entry.chapter.id;
          if (id && wanted.has(id))
            found.set(id, { read: entry.progress.readSubchapterIds.length, total: entry.subchapterCount });
        });
        if (found.size === wanted.size || (page + 1) * PROGRESS_SIZE >= result.total) break;
      }
      return found;
    },
  });
}

/** `/courses/:courseId`: the course's chapters in order, with what the reader has read (CRS-004, CRS-006). */
export function CoursePage(props: RemoteAppProps) {
  const { t } = useTranslation('courses');
  return (
    <SignedIn Page={props.Page} title={t('page.title')}>
      <Loader {...props} />
    </SignedIn>
  );
}

function Loader(props: RemoteAppProps) {
  const { Page, basePath } = props;
  const { t } = useTranslation('courses');
  const problemText = useProblemText();
  const { courseId = '' } = useParams();
  const query = useGetCourse(courseId);
  // #443: after a pressed "Zkusit znovu" that brought the course, the keyboard goes to the page's h1 (one that failed
  // again: to the new button), not to <body>.
  const retryFocus = usePageRetryFocus(query.isSuccess, query.isError);
  // #638: once said to be gone, a later outage must not show the old copy again.
  const gone = query.isError && isCourseMissing(query.error);
  useDropGone(query.queryKey, gone);
  // #756: also opened directly, the keyboard is on the heading that says so.
  useHeadingFocusWhen(query.isError && isCourseMissing(query.error), courseId);
  if (query.isPending)
    return (
      <Page title={t('page.title')}>
        <Skeleton label={t('page.loading')} rows={5} />
      </Page>
    );
  // #638: a later read that fails keeps the loaded course, unless it says the course is not there any more.
  if (query.isError && (!query.data || gone)) {
    // A draft, a course without a chapter the student may read, or no course at all: one page (D7, CRS-006).
    const missing = isCourseMissing(query.error);
    return (
      <Page title={missing ? t('page.errorTitle') : t('page.failedTitle')}>
        <ErrorLayout
          text={missing ? t('page.missing') : problemText(query.error)}
          actions={
            <>
              <Link className={links.primaryLink} to={hrefs.list(basePath)}>
                {t('page.backToList')}
              </Link>
              {missing ? null : (
                <Button
                  variant="secondary"
                  id={retryFocus.retryId}
                  onPress={(event) => retryFocus.arm(event.target, query.refetch())}
                >
                  {t('retry')}
                </Button>
              )}
            </>
          }
        />
      </Page>
    );
  }
  return <Overview {...props} course={query.data} />;
}

function Overview({ Page, basePath, course }: RemoteAppProps & { course: Course }) {
  const { t } = useTranslation('courses');
  const canManage = useCourseManager()(course);
  const { isAdmin, user } = useViewer();
  const progress = useCourseProgress(course);
  const courseId = course.id ?? '';
  const chapters = (course.chapters ?? []).filter((c) => c.accessible);
  // ADR 0010 R100 (CRS-038): a badge only where the viewer's course grants do not reach – never for an admin (her
  // grant reaches every chapter of the course); for an owner of the course "Jen zpřístupnění spoluvlastníků" or "Mimo
  // zpřístupnění kurzu".
  const badge = (c: CourseChapter) => (canManage ? reachBadge(c.grantingOwnerIds, user?.id, isAdmin) : null);
  const hasForeign = canManage && chapters.some((c) => reachBadge(c.grantingOwnerIds, user?.id, false) !== null);
  const done = (c: CourseChapter) => {
    const p = progress.data?.get(c.chapterId);
    return p !== undefined && p.total > 0 && p.read >= p.total;
  };
  const readCount = chapters.filter(done).length;
  // "Začít" / "Pokračovat": the first chapter not read through yet; all read: "Číst znovu od začátku", the first one (#434).
  const unread = chapters.find((c) => !done(c));
  const resume = unread ?? chapters[0];
  const started = progress.data !== undefined && progress.data.size > 0;
  // Without the progress (still loading or unreadable) a chapter says nothing about it (#663).
  const stateOf = (c: CourseChapter): ChapterState | null => {
    if (!progress.data) return null;
    if (done(c)) return 'read';
    return progress.data.has(c.chapterId) ? 'reading' : 'not-started';
  };
  const stateText = (c: CourseChapter) => {
    const p = progress.data?.get(c.chapterId);
    if (!p) return t('page.notStarted');
    if (done(c)) return t('page.read');
    return t('page.reading', { read: p.read, total: p.total });
  };
  const open = (chapterId: string) => rememberCourse(chapterId, courseId);
  const steps: TimelineStep[] = chapters.map((c) => {
    const reach = badge(c);
    return {
      id: c.chapterId,
      name: c.name.trim() || t('common.unnamed'),
      href: chapterInCourseHref(c.chapterId, courseId),
      onOpen: () => open(c.chapterId),
      state: stateOf(c),
      stateText: stateText(c),
      // All read: the main action starts over, which is no chapter to point at.
      current: progress.data !== undefined && c.chapterId === unread?.chapterId,
      badges: (
        <>
          {canManage && c.state === 'draft' ? <StatusBadge tone="neutral" label={t('state.draft')} /> : null}
          {reach ? (
            <StatusBadge tone="info" label={reach === 'coOwners' ? t('foreign.coOwners') : t('foreign.outside')} />
          ) : null}
        </>
      ),
    };
  });

  return (
    <Page
      title={course.name || t('common.unnamed')}
      {...(canManage && courseId
        ? {
            actions: (
              <Link className={links.quietLink} to={hrefs.edit(basePath, courseId)}>
                {t('page.edit')}
              </Link>
            ),
          }
        : {})}
    >
      <div className={styles.page}>
        {/* Wide: what the course is and where to go on beside its chapters; narrow: one after the other. */}
        <div className={styles.overview}>
          <div className={styles.summary}>
            {course.description ? <p className={`${styles.intro} ${styles.lines}`}>{course.description}</p> : null}
            <p className={styles.meta}>
              {course.state === 'draft' ? <StatusBadge tone="neutral" label={t('state.draft')} /> : null}
              <span>{t('page.count', { count: chapters.length })}</span>
              {progress.data && chapters.length > 0 ? (
                <span>{t('page.progress', { read: readCount, total: chapters.length })}</span>
              ) : null}
            </p>
            {resume ? (
              <p className={styles.resume}>
                <Link
                  className={links.primaryLink}
                  to={chapterInCourseHref(resume.chapterId, courseId)}
                  onClick={() => open(resume.chapterId)}
                >
                  {!started
                    ? t('page.start', { name: resume.name.trim() || t('common.unnamed') })
                    : unread
                      ? t('page.continue', { name: resume.name.trim() || t('common.unnamed') })
                      : t('page.readAgain', { name: resume.name.trim() || t('common.unnamed') })}
                </Link>
              </p>
            ) : null}
          </div>
          {chapters.length === 0 ? (
            <EmptyState
              title={t('page.empty.title')}
              description={canManage ? t('page.empty.teacher') : t('page.empty.text')}
              {...(canManage && courseId
                ? {
                    action: (
                      <Link className={links.primaryLink} to={hrefs.edit(basePath, courseId)}>
                        {t('page.edit')}
                      </Link>
                    ),
                  }
                : {})}
            />
          ) : (
            <section className={styles.section} aria-labelledby="course-chapters">
              <h2 className={styles.sectionTitle} id="course-chapters">
                {t('page.chapters')}
              </h2>
              <ChapterTimeline label={t('page.chapters')} steps={steps} />
              {hasForeign ? (
                <p className={styles.muted}>{isAdmin ? t('foreign.helpAdmin') : t('foreign.help')}</p>
              ) : null}
            </section>
          )}
        </div>
        <p className={styles.back}>
          <Link className={links.quietLink} to={hrefs.list(basePath)}>
            {t('page.backToList')}
          </Link>
        </p>
      </div>
    </Page>
  );
}
