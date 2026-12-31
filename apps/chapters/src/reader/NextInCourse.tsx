import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { isApiError, useDropGone } from '@mish/api-client';
import {
  getGetCourseQueryOptions,
  useGetCourse,
  useListCourses,
  type Course,
  type CourseChapter,
} from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import { chapterInCourseHref, courseHref, forgetCourse, rememberCourse, rememberedCourse } from '@mish/course-context';
import { linkButtonClass } from '@mish/ui/link-button';
import { COURSE_PARAM } from '../routes';
import styles from './NextInCourse.module.css';

/** Where the chapter stands in the course: its position among the chapters the reader may open, and the next one. */
export interface CourseStep {
  /** 1-based position among the accessible chapters of the course. */
  position: number;
  total: number;
  /** The next chapter in course order the reader may open; null = the end of the course. */
  next: CourseChapter | null;
}

/**
 * NAV-009, CRS-004, CRS-006: the chapter after `chapterId` in the course's order, skipping every chapter the reader may
 * not open (`accessible: false`; a student's course never even lists those, CRS-006). Null when the course does not
 * hold the chapter (then the reader offers nothing).
 */
export function courseStep(course: Pick<Course, 'chapters'>, chapterId: string): CourseStep | null {
  const open = (course.chapters ?? []).filter((c) => c.accessible);
  const index = open.findIndex((c) => c.chapterId === chapterId);
  if (index < 0) return null;
  return { position: index + 1, total: open.length, next: open[index + 1] ?? null };
}

const quiet = { retry: false, staleTime: 30_000 } as const;

/** A click the browser should handle itself (new tab or window, download): not taken over by the router. */
const plainClick = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey;

/**
 * "Další kapitola" at the end of a chapter (NAV-009): the course comes from `?course=` (links from the course page) or
 * this tab's memory of it, else the one visible course that holds the chapter (`listCourses?chapterId=&visible=true`;
 * with none or several, nothing is offered). At the end of the course: "Zpět na kurz". Nothing on any failure – the
 * chapter stays readable.
 *
 * #389: the course may have changed since it was loaded with the chapter (a chapter removed, its access gone, CRS-027).
 * "Další kapitola" reads the course again before it moves and goes to the next chapter the fresh course offers
 * (NAV-009), or to the course page when none is left; if the course cannot be read, the link is followed as it was.
 * Meanwhile the link is busy (`aria-busy`, further clicks ignored); a reader who went elsewhere before the course
 * answered (another page, another step) stays there: the answer is dropped.
 */
export default function NextInCourse({ chapterId }: { chapterId: string }) {
  const { t } = useTranslation('chapters');
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const location = useLocation();
  // The location now, and whether this is still on screen: a late course answer must not move a reader who went on.
  const locationKeyRef = useRef(location.key);
  useEffect(() => {
    locationKeyRef.current = location.key;
  }, [location.key]);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [pending, setPending] = useState(false);
  const fromUrl = params.get(COURSE_PARAM);
  const named = fromUrl || rememberedCourse(chapterId);
  useEffect(() => {
    if (fromUrl) rememberCourse(chapterId, fromUrl);
  }, [chapterId, fromUrl]);

  const namedCourse = useGetCourse(named ?? '', { query: { ...quiet, enabled: named !== null } });
  // #638: once said to be gone, neither this chapter nor the course's page may show the old copy again.
  const refused = namedCourse.isError && isApiError(namedCourse.error) && [403, 404].includes(namedCourse.error.status);
  useDropGone(namedCourse.queryKey, refused);
  const namedStep = namedCourse.data ? courseStep(namedCourse.data, chapterId) : null;
  // The named course is gone, hidden or no longer holds the chapter: fall back to the chapter's one visible course.
  const fallback = named === null || namedCourse.isError || (namedCourse.isSuccess && namedStep === null);
  // Forgotten only when the course is surely not this chapter's any more (404 – a hidden course is one too, D7 – or it no longer holds it); a passing
  // failure (5xx, network) keeps the tab's context for the next chapter.
  const gone =
    (namedCourse.isError && isApiError(namedCourse.error) && namedCourse.error.status === 404) ||
    (namedCourse.isSuccess && namedStep === null);
  useEffect(() => {
    if (named !== null && gone) forgetCourse(chapterId);
  }, [chapterId, named, gone]);
  const listed = useListCourses({ chapterId, visible: true, size: 2 }, { query: { ...quiet, enabled: fallback } });
  const onlyId = listed.data?.total === 1 ? listed.data.elements[0]?.id : undefined;
  const onlyCourse = useGetCourse(onlyId ?? '', { query: { ...quiet, enabled: fallback && onlyId !== undefined } });

  const course = namedStep ? namedCourse.data : onlyCourse.data;
  const step = namedStep ?? (onlyCourse.data ? courseStep(onlyCourse.data, chapterId) : null);
  if (!course?.id || !step) return null;
  const courseId = course.id;
  const name = course.name?.trim() || t('common.unnamed');
  const { next } = step;

  const goNext = async (event: MouseEvent, staleHref: string) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    if (pending) return;
    setPending(true);
    const clickedAt = locationKeyRef.current;
    let to = staleHref;
    try {
      const fresh = await queryClient.query({ ...getGetCourseQueryOptions(courseId), staleTime: 0, retry: false });
      const freshNext = courseStep(fresh, chapterId)?.next;
      to = freshNext ? chapterInCourseHref(freshNext.chapterId, courseId) : courseHref(courseId);
      if (freshNext && mountedRef.current && locationKeyRef.current === clickedAt)
        rememberCourse(freshNext.chapterId, courseId);
    } catch (error) {
      // The course cannot be read now: the link as it was (the reader's page leads back to the course if it fails).
      console.warn('[courses] the course could not be read again before "Další kapitola"', error);
    }
    if (!mountedRef.current) return;
    setPending(false);
    if (locationKeyRef.current === clickedAt) void navigate(to);
  };

  return (
    <nav className={styles.course} aria-label={t('reader.course.label', { name })}>
      <p className={styles.where}>
        {t('reader.course.position', { position: step.position, total: step.total })}{' '}
        <Link to={courseHref(courseId)}>{name}</Link>
      </p>
      {next ? (
        <Link
          className={linkButtonClass('primary')}
          to={chapterInCourseHref(next.chapterId, courseId)}
          aria-busy={pending || undefined}
          onClick={(event) => {
            rememberCourse(next.chapterId, courseId);
            void goNext(event, chapterInCourseHref(next.chapterId, courseId));
          }}
        >
          {t('reader.course.next', { name: next.name.trim() || t('common.unnamed') })}
        </Link>
      ) : (
        <>
          <p className={styles.where}>{t('reader.course.end')}</p>
          <Link className={linkButtonClass('secondary')} to={courseHref(courseId)}>
            {t('reader.course.back')}
          </Link>
        </>
      )}
    </nav>
  );
}
