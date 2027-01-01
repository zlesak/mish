import type { UseQueryResult } from '@tanstack/react-query';
import { useTranslation } from '@mish/i18n';
import type { CoursePage } from '@mish/api-client/courses';
import { Block, blockState, ButtonLink, Item } from './Block';
import styles from './Dashboard.module.css';
import { links } from './links';

/**
 * "Moje kurzy" (PV-4, CRS-030). A student's: published courses with a chapter they may read, the first five and how
 * many there are. A teacher's: the courses they own (the query says `mine`), with the state and a way to found one.
 * The rows are what the listing returned – the block never adds a course of its own (R55: one call).
 */
export function CoursesBlock({ query, teacher }: { query: UseQueryResult<CoursePage, unknown>; teacher: boolean }) {
  const { t } = useTranslation('dashboard');
  const state = blockState([query], () => ({
    courses: query.data?.elements ?? [],
    total: query.data?.total ?? 0,
  }));
  return (
    <Block
      title={t('courses.title')}
      state={state}
      isEmpty={(d) => d.courses.length === 0}
      empty={
        teacher ? (
          <>
            <p>{t('courses.emptyTeacher')}</p>
            <ButtonLink href={links.newCourse}>{t('courses.create')}</ButtonLink>
          </>
        ) : (
          <>
            <p>{t('courses.empty')}</p>
            {/* #1057: joining by a code is the one step a student can take. */}
            <p>{t('courses.emptyJoin')}</p>
            <ButtonLink href={links.joinCourse}>{t('courses.join')}</ButtonLink>
          </>
        )
      }
    >
      {(d) => (
        <>
          <ul className={styles.list}>
            {d.courses.map((course) => {
              const name = course.name ?? '';
              const meta = [
                t('courses.chapters', { count: course.chapterIds.length }),
                teacher ? (course.state === 'published' ? t('courses.published') : t('courses.draft')) : null,
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <Item
                  key={course.id}
                  name={name}
                  meta={meta}
                  action={
                    <ButtonLink
                      href={links.course(course.id ?? '')}
                      label={t('linkLabel', { action: t('courses.open'), name })}
                    >
                      {t('courses.open')}
                    </ButtonLink>
                  }
                />
              );
            })}
          </ul>
          <a className={styles.more} href={links.courses}>
            {t('courses.all', { count: d.total })}
          </a>
        </>
      )}
    </Block>
  );
}
