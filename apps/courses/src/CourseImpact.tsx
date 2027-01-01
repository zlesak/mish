import { useGetCourseImpact } from '@mish/api-client/courses';
import { useFormat, useTranslation } from '@mish/i18n';

/**
 * How many students lose access by deleting the course, or by removing `chapterId` from it (CRS-048), said in the
 * question before it. Read anew each time the question opens. It never holds the question up: a number that cannot be
 * read is said to be unknown.
 */
export function CourseImpact({
  courseId,
  chapterId,
  chapters = [],
}: {
  courseId: string;
  chapterId?: string;
  /** Names for the lines by chapter; without them only the total is said. */
  chapters?: readonly { chapterId: string; name: string }[];
}) {
  const { t } = useTranslation('courses');
  const format = useFormat();
  const impact = useGetCourseImpact(courseId, chapterId === undefined ? undefined : { chapterId }, {
    query: { gcTime: 0, retry: false },
  });
  // One status region for the whole life of the question: what it says changes inside it.
  return <div role="status">{said()}</div>;

  function said() {
    if (impact.isPending) return <p>{t('editor.impact.loading')}</p>;
    if (impact.isError) return <p>{t('editor.impact.unknown')}</p>;
    const { students, everyone, from, chapters: lost } = impact.data;
    const names = new Map(chapters.map((c) => [c.chapterId, c.name.trim() || t('common.unnamed')]));
    const lines = lost.flatMap((c) => {
      const name = names.get(c.chapterId);
      return name === undefined
        ? []
        : [
            {
              id: c.chapterId,
              text: c.everyone
                ? t('editor.impact.chapterEveryone', { name })
                : t('editor.impact.chapter', { name, count: c.students }),
            },
          ];
    });
    return (
      <>
        <p>
          {everyone
            ? t('editor.impact.everyone')
            : students === 0
              ? t('editor.impact.none')
              : t('editor.impact.students', { count: students })}
        </p>
        {from ? <p>{t('editor.impact.from', { date: format.date(from) })}</p> : null}
        {lines.length > 0 ? (
          <ul>
            {lines.map((line) => (
              <li key={line.id}>{line.text}</li>
            ))}
          </ul>
        ) : null}
      </>
    );
  }
}
