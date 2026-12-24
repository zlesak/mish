import { useTranslation } from 'react-i18next';

/** What a choice with a part of a longer list calls its items (`common:partial`). */
export type PartialItems =
  | 'chapters'
  | 'models'
  | 'quizzes'
  | 'teachers'
  | 'groups'
  | 'quizzesOnly'
  | 'groupsOnly'
  | 'coursesOnly'
  | 'groupNames';

/**
 * The note of a choice that holds only a part of the server's list: "50 of 304, narrow the search"; nothing when it
 * holds all. `page` is the server's answer; `shown` when the choice leaves some of its items out or adds the chosen
 * ones, so that it lists a different number.
 */
export function usePartialNote() {
  const { t } = useTranslation('common');
  return (
    items: PartialItems,
    page: { total?: number; elements?: readonly unknown[] } | undefined,
    shown = page?.elements?.length ?? 0,
  ): string | undefined => {
    const total = page?.total ?? 0;
    // Nothing is missing when the answer holds all, or the choice lists as many with what it added.
    if (total <= Math.max(shown, page?.elements?.length ?? total)) return undefined;
    const values = { shown, total };
    // Literal keys, so the catalogue check sees them.
    switch (items) {
      case 'chapters':
        return t('partial.chapters', values);
      case 'models':
        return t('partial.models', values);
      case 'quizzes':
        return t('partial.quizzes', values);
      case 'teachers':
        return t('partial.teachers', values);
      case 'groups':
        return t('partial.groups', values);
      case 'quizzesOnly':
        return t('partial.quizzesOnly', values);
      case 'groupsOnly':
        return t('partial.groupsOnly', values);
      case 'coursesOnly':
        return t('partial.coursesOnly', values);
      case 'groupNames':
        return t('partial.groupNames', values);
    }
  };
}

/** The most a search of people answers (`searchTeachers`, `searchStudents`); it gives no total. */
const PEOPLE_SEARCH_MAX = 20;

/** The note of such a search that came back full (#724): there may be more. `found` is the server's answer. */
export function useFullSearchNote() {
  const { t } = useTranslation('common');
  return (found: readonly unknown[] | undefined): string | undefined =>
    (found?.length ?? 0) >= PEOPLE_SEARCH_MAX ? t('partial.people', { max: PEOPLE_SEARCH_MAX }) : undefined;
}
