import { useState } from 'react';
import { useListChapters } from '@mish/api-client/chapters';
import { useListQuizzes } from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { DateField } from '@mish/ui/date-field';
import { useDebouncedDraft, type FilterOption } from '@mish/ui/filter-bar';
import { FilterComboBox, useDebouncedValue, useFilterComboTexts } from '@mish/ui/filter-combo-box';
import type { ResultFilters } from './filters';

export interface FilterFieldsProps {
  values: ResultFilters;
  teacher: boolean;
  /** Students seen in the pages shown so far (id and name): the users directory is not the results' to ask. */
  students: readonly FilterOption[];
  onChange: (patch: Partial<ResultFilters>) => void;
}

/** What the lists offer: the first hundred by name (or by the typed text, #283); the API shows each user the quizzes and chapters they may read. */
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

function options(items: readonly { id?: string; name?: string | null }[]): FilterOption[] {
  return items.flatMap((item) => (item.id ? [{ id: item.id, label: item.name ?? item.id }] : []));
}

/**
 * Fields of the "Filtry" panel (board Filtry, #91, #253): Kvíz, Kapitola, Student (teachers only), Odesláno od–do;
 * every tick applies at once, several values per criterion. A student keeps the dates: they are the dates of their own
 * attempts. Its own chunk (React.lazy in MyResultsPage): `date-field` and the two queries load on the first open of
 * the panel, never with the listing (nfr.md listing budget).
 */
export default function FilterFields({ values, teacher, students, onChange }: FilterFieldsProps) {
  const { t } = useTranslation('quiz-results');
  // #283: quizzes and chapters are searched on the server as the user types (one request per pause), not loaded whole.
  const [quizText, setQuizText] = useState('');
  const [chapterText, setChapterText] = useState('');
  const quizSearch = useDebouncedValue(quizText.trim(), 250);
  const chapterSearch = useDebouncedValue(chapterText.trim(), 250);
  const quizzes = useListQuizzes({ ...OPTIONS, ...(quizSearch ? { searchText: quizSearch } : {}) });
  const chapters = useListChapters({ ...OPTIONS, ...(chapterSearch ? { name: chapterSearch } : {}) });
  const quizTexts = useFilterComboTexts(t('results.filters.quiz'));
  const chapterTexts = useFilterComboTexts(t('results.filters.chapter'));
  const studentTexts = useFilterComboTexts(t('results.filters.student'));
  return (
    <>
      <FilterComboBox
        {...quizTexts}
        values={values.kviz}
        onChange={(kviz) => onChange({ kviz })}
        options={options(quizzes.data?.elements ?? [])}
        onSearch={setQuizText}
        isLoading={quizzes.isFetching}
      />
      <FilterComboBox
        {...chapterTexts}
        values={values.kapitola}
        onChange={(kapitola) => onChange({ kapitola })}
        options={options(chapters.data?.elements ?? [])}
        onSearch={setChapterText}
        isLoading={chapters.isFetching}
      />
      {teacher ? (
        <FilterComboBox
          {...studentTexts}
          values={values.student}
          onChange={(student) => onChange({ student })}
          options={students}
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
