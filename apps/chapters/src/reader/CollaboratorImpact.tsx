import { useGetChapterCollaboratorImpact } from '@mish/api-client/chapters';
import { useTranslation } from '@mish/i18n';

/**
 * Which courses lose the chapter when the collaborator is removed, and how many students with them (CRS-049), said in
 * the question before it. Read anew each time the question opens; a number that cannot be read is said to be unknown.
 */
export function CollaboratorImpact({ chapterId, userId }: { chapterId: string; userId: string }) {
  const { t } = useTranslation('access');
  const impact = useGetChapterCollaboratorImpact(chapterId, userId, { query: { gcTime: 0, retry: false } });
  if (impact.isPending) return <p role="status">{t('collaborators.remove.impact.loading')}</p>;
  if (impact.isError) return <p>{t('collaborators.remove.impact.unknown')}</p>;
  const { students, everyone, courses } = impact.data;
  if (courses.length === 0) return <p>{t('collaborators.remove.impact.none')}</p>;
  return (
    <>
      <p>{t('collaborators.remove.impact.courses')}</p>
      <ul>
        {courses.map((course) => (
          <li key={course.courseId}>
            {course.everyone
              ? t('collaborators.remove.impact.courseEveryone', { name: course.name })
              : course.students === 0
                ? t('collaborators.remove.impact.courseNone', { name: course.name })
                : t('collaborators.remove.impact.course', { name: course.name, count: course.students })}
          </li>
        ))}
      </ul>
      {/* One course says it all; with a course open to everyone there is no total to state. */}
      {courses.length > 1 && !everyone && students > 0 ? (
        <p>{t('collaborators.remove.impact.total', { count: students })}</p>
      ) : null}
    </>
  );
}
