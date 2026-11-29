import { useTranslation } from '@mish/i18n';
import { DateField } from '@mish/ui/date-field';
import { FilterSelect, type FilterOption } from '@mish/ui/filter-bar';
import type { ModelFilters } from './filters';

export interface FilterFieldsProps {
  values: ModelFilters;
  teacher: boolean;
  authors: readonly FilterOption[];
  onChange: (patch: Partial<ModelFilters>) => void;
}

/**
 * Fields of the "Filtry" panel (board Filtry, #91): Stav and Použití for teachers only, Autor, Upraveno od–do. Its own
 * chunk (React.lazy in ModelList): `date-field` is downloaded on the first open of the panel, never with the listing.
 */
export default function FilterFields({ values, teacher, authors, onChange }: FilterFieldsProps) {
  const { t } = useTranslation('models');
  const authorOptions = [{ id: '', label: t('filters.anyAuthor') }, ...authors];
  if (values.autor && !authors.some((a) => a.id === values.autor))
    authorOptions.push({ id: values.autor, label: values.autor });
  return (
    <>
      {teacher ? (
        <FilterSelect
          label={t('filters.state.label')}
          value={values.stav}
          onChange={(id) => onChange({ stav: id as ModelFilters['stav'] })}
          options={[
            { id: '', label: t('filters.state.any') },
            { id: 'published', label: t('state.published') },
            { id: 'draft', label: t('state.draft') },
          ]}
        />
      ) : null}
      <FilterSelect
        label={t('filters.author')}
        value={values.autor}
        onChange={(id) => onChange({ autor: id })}
        options={authorOptions}
      />
      {teacher ? (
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
      ) : null}
      <DateField
        label={t('filters.updatedFrom')}
        value={values.od}
        max={values.do || undefined}
        onChange={(od) => onChange({ od })}
      />
      <DateField
        label={t('filters.updatedTo')}
        value={values.do}
        min={values.od || undefined}
        onChange={(value) => onChange({ do: value })}
      />
    </>
  );
}
