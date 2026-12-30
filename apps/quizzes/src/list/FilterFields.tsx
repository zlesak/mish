import { useState } from 'react';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { useListChapters } from '@mish/api-client/chapters';
import { usePartialNote, useTranslation } from '@mish/i18n';
import { DateField } from '@mish/ui/date-field';
import { useDebouncedDraft, type FilterOption } from '@mish/ui/filter-bar';
import { FilterComboBox, useDebouncedValue, useFilterComboTexts } from '@mish/ui/filter-combo-box';
import { CHAPTER_OPTIONS, type QuizFilters } from './filters';

export interface FilterFieldsProps {
  values: QuizFilters;
  /** Whoever sees drafts (a teacher, an admin) has the Stav field and the dates. */
  staff: boolean;
  authors: readonly FilterOption[];
  /** The name of a chapter chosen in a shared link, when the listing already knows it. */
  chapterName: (id: string) => string | undefined;
  onChange: (patch: Partial<QuizFilters>) => void;
}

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

/**
 * Fields of the "Filtry" panel (board Filtry, #91, #253): every tick applies at once, several values per criterion.
 * Teachers and admins: Stav, Autor, Kapitola, Upraveno od–do; a student only Autor and Kapitola (compact). Its own
 * chunk (React.lazy in QuizList): `date-field` and the chapter query load on the first open of the panel, never with
 * the listing (nfr.md listing budget, M2-3).
 */
export default function FilterFields({ values, staff, authors, chapterName, onChange }: FilterFieldsProps) {
  const { t } = useTranslation('quizzes');
  const partialNote = usePartialNote();
  // #283: the chapter options are searched on the server as the user types (one request per pause), not loaded whole.
  // #409: `name` is queryText(200) on the server: cut at a whole word without a notice (a picker's search, whose options
  // already show what it found; see results/FilterFields.tsx).
  const [chapterText, setChapterText] = useState('');
  const chapterTyped = shortenQuery(chapterText, MAX_SEARCH_TEXT).text;
  const chapterSearch = useDebouncedValue(chapterTyped, 250);
  const chapters = useListChapters({ ...CHAPTER_OPTIONS, ...(chapterSearch ? { name: chapterSearch } : {}) });
  const authorTexts = useFilterComboTexts(t('list.filters.author'));
  const stateTexts = useFilterComboTexts(t('list.filters.state.label'));
  const chapterTexts = useFilterComboTexts(t('list.filters.chapter'));
  const chapterOptions: FilterOption[] = (chapters.data?.elements ?? []).flatMap((c) =>
    c.id ? [{ id: c.id, label: c.name ?? c.id }] : [],
  );
  for (const id of values.chapter)
    if (!chapterOptions.some((c) => c.id === id)) chapterOptions.push({ id, label: chapterName(id) ?? id });
  return (
    <>
      {staff ? (
        <FilterComboBox
          {...stateTexts}
          values={values.state}
          onChange={(state) => onChange({ state })}
          options={[
            { id: 'published', label: t('list.state.published') },
            { id: 'draft', label: t('list.state.draft') },
          ]}
        />
      ) : null}
      <FilterComboBox
        {...authorTexts}
        values={values.author}
        onChange={(author) => onChange({ author })}
        options={authors}
      />
      <FilterComboBox
        {...chapterTexts}
        values={values.chapter}
        onChange={(chapter) => onChange({ chapter })}
        options={chapterOptions}
        onSearch={setChapterText}
        isLoading={chapterTyped !== chapterSearch || chapters.isFetching}
        // Chosen ones listed on top count too (#724: not "100 of 101" with all 101 there); one without a name does not.
        note={partialNote(
          'chapters',
          chapters.data,
          chapterSearch ? undefined : chapterOptions.filter((c) => c.label !== c.id).length,
        )}
      />
      {staff ? (
        <>
          <DayField
            label={t('list.filters.updatedFrom')}
            value={values.from}
            max={values.to || undefined}
            onChange={(from) => onChange({ from })}
          />
          <DayField
            label={t('list.filters.updatedTo')}
            value={values.to}
            min={values.from || undefined}
            onChange={(value) => onChange({ to: value })}
          />
        </>
      ) : null}
    </>
  );
}
