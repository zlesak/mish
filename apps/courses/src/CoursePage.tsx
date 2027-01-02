import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { useDropGone } from '@mish/api-client';
import { listChapterReadingProgress } from '@mish/api-client/chapters';
import { useGetCourse, type Course, type CourseChapter } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button, linkButtonClass } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { usePageRetryFocus } from '@mish/ui/notification';
import { useHeadingFocusWhen } from '@mish/ui/page';
import { failureKind, StatePage } from '@mish/remote-kit/state-page';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { chapterInCourseHref, COURSE_PROGRESS_KEY, rememberCourse } from '@mish/course-context';
import { readingCounts, readingState, useReadingText } from '@mish/course-context/reading';
import { ChapterTimeline, type TimelineStep } from './ChapterTimeline';
import { UnavailablePage } from '@mish/remote-kit/unavailable-page';
import { useProblemText } from './common/problem';
import { SignedIn } from './common/SignedIn';
import { hrefs } from './routes';
import { isCourseMissing, useCourseManager } from './manage';
import { useViewer } from './common/viewer';
import { reachBadge } from './order';
import styles from './courses.module.css';

/** `GET /chapters/reading-progress` takes at most this many ids (`chapterId`), and as many rows. */
const PROGRESS_PART = 20;

/**
 * The reader's progress in the course's chapters: asked for exactly those they may read, in parts (a course has at most
 * 100 chapters, so at most five requests, #768). A chapter not in the answers is "not started", so all parts or nothing:
 * while one is on its way, or after one failed, the page says nothing about the progress. For the main link (#802):
 * `waiting` while an answer is on its way (offline it is not: the reading is paused), `loading` only while the course has
 * had no answer of any kind yet. `outdated` when the answer at hand may not hold any more: a write since (#389), or a
 * later reading that failed.
 */
function useCourseProgress(course: Course | undefined) {
  const ids = (course?.chapters ?? []).filter((c) => c.accessible).map((c) => c.chapterId);
  const queryKey = [COURSE_PROGRESS_KEY, course?.id, ids];
  const outdated = useQueryClient().getQueryState(queryKey)?.isInvalidated === true;
  const query = useQuery({
    queryKey,
    enabled: ids.length > 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const parts = await Promise.all(
        Array.from({ length: Math.ceil(ids.length / PROGRESS_PART) }, (_, part) =>
          listChapterReadingProgress(
            { chapterId: ids.slice(part * PROGRESS_PART, (part + 1) * PROGRESS_PART), size: PROGRESS_PART },
            { signal },
          ),
        ),
      );
      return readingCounts(parts.flatMap((part) => part.elements));
    },
  });
  const [answered, setAnswered] = useState<string>();
  const waiting = !query.isFetched && !query.isPaused;
  if (!waiting && answered !== course?.id) setAnswered(course?.id);
  return {
    data: query.data,
    outdated: outdated || query.isError,
    waiting,
    loading: waiting && answered !== course?.id,
  };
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
    if (isCourseMissing(query.error))
      return (
        <UnavailablePage
          Page={Page}
          error={query.error}
          classes={{ primary: linkButtonClass('primary'), secondary: linkButtonClass('secondary') }}
          back={[{ to: hrefs.list(basePath), label: t('page.backToList') }]}
        />
      );
    return (
      <StatePage
        Page={Page}
        kind={failureKind(query.error)}
        title={t('page.failedTitle')}
        text={problemText(query.error)}
        alert
        actions={
          <>
            <Button id={retryFocus.retryId} onPress={(event) => retryFocus.arm(event.target, query.refetch())}>
              {t('retry')}
            </Button>
            <Link className={linkButtonClass('secondary')} to={hrefs.list(basePath)}>
              {t('page.backToList')}
            </Link>
          </>
        }
        error={query.error}
      />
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
  const readingText = useReadingText();
  const done = (c: CourseChapter) => readingState(progress.data?.get(c.chapterId)) === 'read';
  const readCount = chapters.filter(done).length;
  // "Začít" / "Pokračovat": the first chapter not read through yet; all read: "Číst znovu od začátku", the first one (#434).
  const unread = chapters.find((c) => !done(c));
  const resume = unread ?? chapters[0];
  const started = progress.data !== undefined && progress.data.size > 0;
  const nameOf = (c: CourseChapter) => c.name.trim() || t('common.unnamed');
  const longest = chapters.map(nameOf).reduce((a, b) => (b.length > a.length ? b : a), '');
  const kind = !started ? 'start' : unread ? 'continue' : 'readAgain';
  // An outdated "nothing started" is no longer known: the reader may be half way through by now.
  const claim = progress.data && !(kind === 'start' && progress.outdated) ? kind : undefined;
  // What the link said with the last answer: kept while the progress of a changed course is on its way (#802).
  const [last, setLast] = useState<{ chapterId: string; kind: typeof kind }>();
  if (claim && resume) {
    if (last?.chapterId !== resume.chapterId || last.kind !== claim)
      setLast({ chapterId: resume.chapterId, kind: claim });
  } else if (last && !progress.waiting) setLast(undefined);
  const kept = progress.waiting ? chapters.find((c) => c.chapterId === last?.chapterId) : undefined;
  // Without the progress `resume` is the first chapter, and the link says neither "Začít" nor "Pokračovat".
  const target = kept ?? resume;
  const said = progress.data ? claim : kept ? last?.kind : undefined;
  const linkText = (name: string) => {
    if (said === 'start') return t('page.start', { name });
    if (said === 'continue') return t('page.continue', { name });
    return said === 'readAgain' ? t('page.readAgain', { name }) : t('page.open', { name });
  };
  // Room for the longest text only where the page first had to wait: there it stays, so that nothing under the link
  // moves when an answer comes; with the answer already at hand (back from the reader) there is none to keep.
  const [room, setRoom] = useState<{ courseId: string; held: boolean }>();
  if (room?.courseId !== courseId) setRoom({ courseId, held: !claim });
  const open = (chapterId: string) => rememberCourse(chapterId, courseId);
  const steps: TimelineStep[] = chapters.map((c) => {
    const reach = badge(c);
    return {
      id: c.chapterId,
      name: c.name.trim() || t('common.unnamed'),
      href: chapterInCourseHref(c.chapterId, courseId),
      onOpen: () => open(c.chapterId),
      // Without the progress (still loading or unreadable) a chapter says nothing about it (#663).
      state: progress.data ? readingState(progress.data.get(c.chapterId)) : null,
      stateText: readingText(progress.data?.get(c.chapterId)),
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
              <Link className={linkButtonClass('secondary')} to={hrefs.edit(basePath, courseId)}>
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
              {course.ownerNames ? (
                <span>
                  {t('page.owner', { name: course.ownerNames.map((n) => n ?? t('list.unknownOwner')).join(', ') })}
                </span>
              ) : null}
              {course.ownerNames && course.creatorName && !course.ownerIds.includes(course.creatorId ?? '') ? (
                <span>{t('page.creator', { name: course.creatorName })}</span>
              ) : null}
              {chapters.length === 0 ? null : progress.data ? (
                <span>{t('page.progress', { read: readCount, total: chapters.length })}</span>
              ) : (
                <span
                  className={styles.place}
                  data-place={t('page.progress', { read: chapters.length, total: chapters.length })}
                  aria-hidden="true"
                />
              )}
            </p>
            {target ? (
              // The hidden places hold the room of the longest text (#802).
              <p className={styles.resume}>
                {progress.loading ? null : (
                  <Link
                    className={linkButtonClass('primary')}
                    to={chapterInCourseHref(target.chapterId, courseId)}
                    onClick={() => open(target.chapterId)}
                  >
                    {linkText(nameOf(target))}
                  </Link>
                )}
                {room?.held ? (
                  <>
                    <span
                      className={linkButtonClass('primary', styles.place)}
                      data-place={t('page.continue', { name: longest })}
                      aria-hidden="true"
                    />
                    <span
                      className={linkButtonClass('primary', styles.place)}
                      data-place={t('page.readAgain', { name: nameOf(chapters[0]!) })}
                      aria-hidden="true"
                    />
                  </>
                ) : null}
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
                      <Link className={linkButtonClass('primary')} to={hrefs.edit(basePath, courseId)}>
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
          <Link className={linkButtonClass('secondary')} to={hrefs.list(basePath)}>
            {t('page.backToList')}
          </Link>
        </p>
      </div>
    </Page>
  );
}
