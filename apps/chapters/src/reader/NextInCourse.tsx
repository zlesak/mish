import { useEffect } from 'react';
import { Link, useSearchParams } from 'react-router';
import { isApiError } from '@mish/api-client';
import { useGetCourse, useListCourses, type Course, type CourseChapter } from '@mish/api-client/courses';
import { useTranslation } from '@mish/i18n';
import { forgetCourse, rememberCourse, rememberedCourse } from '../common/course-context';
import links from '../common/links.module.css';
import { COURSE_PARAM, hrefs } from '../routes';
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

/**
 * "Další kapitola" at the end of a chapter (NAV-009): the course comes from `?course=` (links from the course page) or
 * this tab's memory of it, else the one visible course that holds the chapter (`listCourses?chapterId=&visible=true`;
 * with none or several, nothing is offered). At the end of the course: "Zpět na kurz". Nothing on any failure – the
 * chapter stays readable.
 */
export default function NextInCourse({ chapterId, basePath }: { chapterId: string; basePath: string }) {
  const { t } = useTranslation('chapters');
  const [params] = useSearchParams();
  const fromUrl = params.get(COURSE_PARAM);
  const named = fromUrl || rememberedCourse(chapterId);
  useEffect(() => {
    if (fromUrl) rememberCourse(chapterId, fromUrl);
  }, [chapterId, fromUrl]);

  const namedCourse = useGetCourse(named ?? '', { query: { ...quiet, enabled: named !== null } });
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

  return (
    <nav className={styles.course} aria-label={t('reader.course.label', { name })}>
      <p className={styles.where}>
        {t('reader.course.position', { position: step.position, total: step.total })}{' '}
        <Link to={hrefs.course(basePath, courseId)}>{name}</Link>
      </p>
      {step.next ? (
        <Link
          className={links.primaryLink}
          to={hrefs.chapterInCourse(basePath, step.next.chapterId, courseId)}
          onClick={() => step.next && rememberCourse(step.next.chapterId, courseId)}
        >
          {t('reader.course.next', { name: step.next.name.trim() || t('common.unnamed') })}
        </Link>
      ) : (
        <>
          <p className={styles.where}>{t('reader.course.end')}</p>
          <Link className={links.quietLink} to={hrefs.course(basePath, courseId)}>
            {t('reader.course.back')}
          </Link>
        </>
      )}
    </nav>
  );
}
