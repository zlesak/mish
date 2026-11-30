import { useListChapters } from '@mish/api-client/chapters';
import { useListQuizzes } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { DateField } from '@mish/ui/date-field';
import { FilterSelect, type FilterOption } from '@mish/ui/filter-bar';
import type { ResultFilters } from './filters';

export interface FilterFieldsProps {
  values: ResultFilters;
  teacher: boolean;
  /** Students seen in the pages shown so far (id and name): the users directory is not the results' to ask. */
  students: readonly FilterOption[];
  onChange: (patch: Partial<ResultFilters>) => void;
}

/** What the selects offer: the first hundred by name; the API shows each user the quizzes and chapters they may read. */
const OPTIONS = { sortBy: 'name', sortDir: 'asc', page: 0, size: 100 } as const;

/**
 * Fields of the "Filtry" panel (board Filtry, #91): Kvíz, Kapitola, Student (teachers only), Odesláno od–do. Its own
 * chunk (React.lazy in MyResultsPage): `date-field` and the two queries load on the first open of the panel, never
 * with the listing (nfr.md listing budget).
 */
export default function FilterFields({ values, teacher, students, onChange }: FilterFieldsProps) {
  const { t } = useTranslation('quiz-results');
  const quizzes = useListQuizzes(OPTIONS);
  const chapters = useListChapters(OPTIONS);
  const options = (
    items: readonly { id?: string; name?: string | null }[] | undefined,
    any: string,
    chosen: string,
  ): FilterOption[] => {
    const list: FilterOption[] = [
      { id: '', label: any },
      ...(items ?? []).flatMap((item) => (item.id ? [{ id: item.id, label: item.name ?? item.id }] : [])),
    ];
    // A shared link's choice stays visible even when it is not among the first hundred.
    if (chosen && !list.some((o) => o.id === chosen)) list.push({ id: chosen, label: chosen });
    return list;
  };
  const studentOptions: FilterOption[] = [{ id: '', label: t('results.filters.anyStudent') }, ...students];
  if (values.student && !students.some((s) => s.id === values.student))
    studentOptions.push({ id: values.student, label: values.student });
  return (
    <>
      <FilterSelect
        label={t('results.filters.quiz')}
        value={values.kviz}
        onChange={(id) => onChange({ kviz: id })}
        options={options(quizzes.data?.elements, t('results.filters.anyQuiz'), values.kviz)}
      />
      <FilterSelect
        label={t('results.filters.chapter')}
        value={values.kapitola}
        onChange={(id) => onChange({ kapitola: id })}
        options={options(chapters.data?.elements, t('results.filters.anyChapter'), values.kapitola)}
      />
      {teacher ? (
        <FilterSelect
          label={t('results.filters.student')}
          value={values.student}
          onChange={(id) => onChange({ student: id })}
          options={studentOptions}
        />
      ) : null}
      <DateField
        label={t('results.filters.submittedFrom')}
        value={values.od}
        max={values.do || undefined}
        onChange={(od) => onChange({ od })}
      />
      <DateField
        label={t('results.filters.submittedTo')}
        value={values.do}
        min={values.od || undefined}
        onChange={(value) => onChange({ do: value })}
      />
    </>
  );
}
