import { useState } from 'react';
import { usePartialNote, useTranslation } from '@mish/i18n';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { useListModels } from '@mish/api-client/models';
import { DateField } from '@mish/ui/date-field';
import { useDebouncedDraft, type FilterOption } from '@mish/ui/filter-bar';
import { FilterComboBox, useDebouncedValue, useFilterComboTexts } from '@mish/ui/filter-combo-box';
import type { ChapterFilters } from './filters';

export interface FilterFieldsProps {
  values: ChapterFilters;
  teacher: boolean;
  authors: readonly FilterOption[];
  /** The name of a model chosen in a shared link, when the listing already knows it. */
  modelName: (id: string) => string | undefined;
  onChange: (patch: Partial<ChapterFilters>) => void;
}

/** Models offered by "Obsahuje model": the published ones (a student cannot see drafts; a chapter shows only those). */
const MODEL_OPTIONS = { state: 'published', sortBy: 'name', sortDir: 'asc', page: 0, size: 100 } as const;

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
 * Teachers: Stav, Autor, Obsahuje model, Upraveno od–do; a student only Autor and Obsahuje model (compact). Its own
 * chunk (React.lazy in ChapterList): `date-field` and the model query load on the first open of the panel, never with
 * the listing (nfr.md listing budget, M2-3).
 */
export default function FilterFields({ values, teacher, authors, modelName, onChange }: FilterFieldsProps) {
  const { t } = useTranslation('chapters');
  const partialNote = usePartialNote();
  // #283: the model options are searched on the server as the user types (one request per pause), not loaded whole.
  // #409: within the API's limit, cut at a whole word without a notice (a picker's search, see quizzes results).
  const [modelText, setModelText] = useState('');
  const modelTyped = shortenQuery(modelText, MAX_SEARCH_TEXT).text;
  const modelSearch = useDebouncedValue(modelTyped, 250);
  const models = useListModels({ ...MODEL_OPTIONS, ...(modelSearch ? { searchText: modelSearch } : {}) });
  const authorTexts = useFilterComboTexts(t('list.filters.author'));
  const stateTexts = useFilterComboTexts(t('list.filters.state.label'));
  const modelTexts = useFilterComboTexts(t('list.filters.model'));
  const modelOptions = (models.data?.elements ?? []).flatMap((m) =>
    m.id ? [{ id: m.id, label: m.name ?? m.id }] : [],
  );
  // A chosen model outside the part shown stays in the list (a search finds it by its name there).
  if (!modelSearch)
    for (const id of values.model)
      if (!modelOptions.some((m) => m.id === id)) modelOptions.push({ id, label: modelName(id) ?? id });
  return (
    <>
      {teacher ? (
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
        {...modelTexts}
        values={values.model}
        onChange={(model) => onChange({ model })}
        options={modelOptions}
        onSearch={setModelText}
        isLoading={modelTyped !== modelSearch || models.isFetching}
        // Chosen ones listed on top count too (#724: not "100 of 101" with all 101 there); one without a name does not.
        note={partialNote(
          'models',
          models.data,
          modelSearch ? undefined : modelOptions.filter((m) => m.label !== m.id).length,
        )}
      />
      {teacher ? (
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
