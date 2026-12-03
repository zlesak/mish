import { useTranslation } from '@mish/i18n';
import { DateField } from '@mish/ui/date-field';
import { FilterSelect, useDebouncedDraft, type FilterOption } from '@mish/ui/filter-bar';
import { FilterComboBox, useFilterComboTexts } from '@mish/ui/filter-combo-box';
import type { ModelFilters } from './filters';

export interface FilterFieldsProps {
  values: ModelFilters;
  teacher: boolean;
  authors: readonly FilterOption[];
  onChange: (patch: Partial<ModelFilters>) => void;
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
 * Fields of the "Filtry" panel (board Filtry, #91, #253): every change applies at once; Stav and Autor take several
 * values. Teachers: Stav, Autor, Použití, Upraveno od–do; a student only Autor (compact). Its own chunk (React.lazy in
 * ModelList): `date-field` is downloaded on the first open of the panel, never with the listing.
 */
export default function FilterFields({ values, teacher, authors, onChange }: FilterFieldsProps) {
  const { t } = useTranslation('models');
  const authorTexts = useFilterComboTexts(t('filters.author'));
  const stateTexts = useFilterComboTexts(t('filters.state.label'));
  return (
    <>
      {teacher ? (
        <FilterComboBox
          {...stateTexts}
          values={values.stav}
          onChange={(stav) => onChange({ stav })}
          options={[
            { id: 'published', label: t('state.published') },
            { id: 'draft', label: t('state.draft') },
          ]}
        />
      ) : null}
      <FilterComboBox
        {...authorTexts}
        values={values.autor}
        onChange={(autor) => onChange({ autor })}
        options={authors}
      />
      {teacher ? (
        <>
          <FilterSelect
            label={t('filters.usage.label')}
            value={values.pouziti}
            onChange={(id) => onChange({ pouziti: id as ModelFilters['pouziti'] })}
            options={[
              { id: '', label: t('filters.usage.any') },
              { id: 'used', label: t('filters.usage.used') },
              { id: 'unused', label: t('filters.usage.unused') },
            ]}
          />
          <DayField
            label={t('filters.updatedFrom')}
            value={values.od}
            max={values.do || undefined}
            onChange={(od) => onChange({ od })}
          />
          <DayField
            label={t('filters.updatedTo')}
            value={values.do}
            min={values.od || undefined}
            onChange={(value) => onChange({ do: value })}
          />
        </>
      ) : null}
    </>
  );
}
