import { useListChapters } from '@mish/api-client/chapters';
import { useListQuizzes } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { DateField } from '@mish/ui/date-field';
import { FilterMultiSelect, useDebouncedDraft, type FilterOption } from '@mish/ui/filter-bar';
import type { ResultFilters } from './filters';

export interface FilterFieldsProps {
  values: ResultFilters;
  teacher: boolean;
  /** Students seen in the pages shown so far (id and name): the users directory is not the results' to ask. */
  students: readonly FilterOption[];
  onChange: (patch: Partial<ResultFilters>) => void;
}

/** What the lists offer: the first hundred by name; the API shows each user the quizzes and chapters they may read. */
const OPTIONS = { sortBy: 'name', sortDir: 'asc', page: 0, size: 100 } as const;

/** A date criterion: shown at once, written to the URL after a pause (#253; typing a year is four changes). */
function DayField(props: {
  label: string;
  value: string;
  min?: string;
  max?: string;
  onChange: (day: string) => void;
}) {
  const [day, setDay] = useDebouncedDraft(props.value, props.onChange, 400);
  return <DateField label={props.label} value={day} min={props.min} max={props.max} onChange={setDay} />;
}

/** Options from `items`; a shared link's choice stays visible even when it is not among the first hundred. */
function options(items: readonly { id?: string; name?: string | null }[], picked: readonly string[]): FilterOption[] {
  const list = items.flatMap((item) => (item.id ? [{ id: item.id, label: item.name ?? item.id }] : []));
  return [...list, ...picked.filter((id) => !list.some((o) => o.id === id)).map((id) => ({ id, label: id }))];
}

/**
 * Fields of the "Filtry" panel (board Filtry, #91, #253): Kvíz, Kapitola, Student (teachers only), Odesláno od–do;
 * every tick applies at once, several values per criterion. A student keeps the dates: they are the dates of their own
 * attempts. Its own chunk (React.lazy in MyResultsPage): `date-field` and the two queries load on the first open of
 * the panel, never with the listing (nfr.md listing budget).
 */
export default function FilterFields({ values, teacher, students, onChange }: FilterFieldsProps) {
  const { t } = useTranslation('quiz-results');
  const quizzes = useListQuizzes(OPTIONS);
  const chapters = useListChapters(OPTIONS);
  return (
    <>
      <FilterMultiSelect
        label={t('results.filters.quiz')}
        values={values.kviz}
        onChange={(kviz) => onChange({ kviz })}
        options={options(quizzes.data?.elements ?? [], values.kviz)}
      />
      <FilterMultiSelect
        label={t('results.filters.chapter')}
        values={values.kapitola}
        onChange={(kapitola) => onChange({ kapitola })}
        options={options(chapters.data?.elements ?? [], values.kapitola)}
      />
      {teacher ? (
        <FilterMultiSelect
          label={t('results.filters.student')}
          values={values.student}
          onChange={(student) => onChange({ student })}
          options={[
            ...students,
            ...values.student.filter((id) => !students.some((s) => s.id === id)).map((id) => ({ id, label: id })),
          ]}
        />
      ) : null}
      <DayField
        label={t('results.filters.submittedFrom')}
        value={values.od}
        max={values.do || undefined}
        onChange={(od) => onChange({ od })}
      />
      <DayField
        label={t('results.filters.submittedTo')}
        value={values.do}
        min={values.od || undefined}
        onChange={(value) => onChange({ do: value })}
      />
    </>
  );
}
