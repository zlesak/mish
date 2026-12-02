import { useTranslation } from '@mish/i18n';
import { useListModels } from '@mish/api-client/models';
import { DateField } from '@mish/ui/date-field';
import { FilterMultiSelect, useDebouncedDraft, type FilterOption } from '@mish/ui/filter-bar';
import type { ChapterFilters } from './filters';

export interface FilterFieldsProps {
  values: ChapterFilters;
  teacher: boolean;
  authors: readonly FilterOption[];
  onChange: (patch: Partial<ChapterFilters>) => void;
}

/** Models offered by "Obsahuje model": the published ones (a student cannot see drafts; a chapter shows only those). */
const MODEL_OPTIONS = { state: 'published', sortBy: 'name', sortDir: 'asc', page: 0, size: 100 } as const;

/** #253: a picked value that is not among the options (a shared link) stays visible and can be unticked. */
function withPicked(options: FilterOption[], picked: readonly string[]): FilterOption[] {
  return [...options, ...picked.filter((id) => !options.some((o) => o.id === id)).map((id) => ({ id, label: id }))];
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
 * Teachers: Stav, Autor, Obsahuje model, Upraveno od–do; a student only Autor and Obsahuje model (compact). Its own
 * chunk (React.lazy in ChapterList): `date-field` and the model query load on the first open of the panel, never with
 * the listing (nfr.md listing budget, M2-3).
 */
export default function FilterFields({ values, teacher, authors, onChange }: FilterFieldsProps) {
  const { t } = useTranslation('chapters');
  const models = useListModels(MODEL_OPTIONS);
  const modelOptions = (models.data?.elements ?? []).flatMap((m) =>
    m.id ? [{ id: m.id, label: m.name ?? m.id }] : [],
  );
  return (
    <>
      {teacher ? (
        <FilterMultiSelect
          label={t('list.filters.state.label')}
          values={values.stav}
          onChange={(stav) => onChange({ stav })}
          options={[
            { id: 'published', label: t('list.state.published') },
            { id: 'draft', label: t('list.state.draft') },
          ]}
        />
      ) : null}
      <FilterMultiSelect
        label={t('list.filters.author')}
        values={values.autor}
        onChange={(autor) => onChange({ autor })}
        options={withPicked([...authors], values.autor)}
      />
      <FilterMultiSelect
        label={t('list.filters.model')}
        values={values.model}
        onChange={(model) => onChange({ model })}
        options={withPicked(modelOptions, values.model)}
      />
      {teacher ? (
        <>
          <DayField
            label={t('list.filters.updatedFrom')}
            value={values.od}
            max={values.do || undefined}
            onChange={(od) => onChange({ od })}
          />
          <DayField
            label={t('list.filters.updatedTo')}
            value={values.do}
            min={values.od || undefined}
            onChange={(value) => onChange({ do: value })}
          />
        </>
      ) : null}
    </>
  );
}
