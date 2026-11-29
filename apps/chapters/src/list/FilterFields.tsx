import { useTranslation } from '@mish/i18n';
import { useListModels } from '@mish/api-client/models';
import { DateField } from '@mish/ui/date-field';
import { FilterSelect, type FilterOption } from '@mish/ui/filter-bar';
import type { ChapterFilters } from './filters';

export interface FilterFieldsProps {
  values: ChapterFilters;
  teacher: boolean;
  authors: readonly FilterOption[];
  onChange: (patch: Partial<ChapterFilters>) => void;
}

/** Models offered by "Obsahuje model": the published ones (a student cannot see drafts; a chapter shows only those). */
const MODEL_OPTIONS = { state: 'published', sortBy: 'name', sortDir: 'asc', page: 0, size: 100 } as const;

/**
 * Fields of the "Filtry" panel (board Filtry, #91): Stav for teachers only, Autor, Obsahuje model, Upraveno od–do. Its
 * own chunk (React.lazy in ChapterList): `date-field` and the model query load on the first open of the panel, never
 * with the listing (nfr.md listing budget, M2-3).
 */
export default function FilterFields({ values, teacher, authors, onChange }: FilterFieldsProps) {
  const { t } = useTranslation('chapters');
  const models = useListModels(MODEL_OPTIONS);
  const authorOptions = [{ id: '', label: t('list.filters.anyAuthor') }, ...authors];
  if (values.autor && !authors.some((a) => a.id === values.autor))
    authorOptions.push({ id: values.autor, label: values.autor });
  const modelOptions: FilterOption[] = [
    { id: '', label: t('list.filters.anyModel') },
    ...(models.data?.elements ?? []).flatMap((m) => (m.id ? [{ id: m.id, label: m.name ?? m.id }] : [])),
  ];
  if (values.model && !modelOptions.some((m) => m.id === values.model))
    modelOptions.push({ id: values.model, label: values.model });
  return (
    <>
      {teacher ? (
        <FilterSelect
          label={t('list.filters.state.label')}
          value={values.stav}
          onChange={(id) => onChange({ stav: id as ChapterFilters['stav'] })}
          options={[
            { id: '', label: t('list.filters.state.any') },
            { id: 'published', label: t('list.state.published') },
            { id: 'draft', label: t('list.state.draft') },
          ]}
        />
      ) : null}
      <FilterSelect
        label={t('list.filters.author')}
        value={values.autor}
        onChange={(id) => onChange({ autor: id })}
        options={authorOptions}
      />
      <FilterSelect
        label={t('list.filters.model')}
        value={values.model}
        onChange={(id) => onChange({ model: id })}
        options={modelOptions}
      />
      <DateField
        label={t('list.filters.updatedFrom')}
        value={values.od}
        max={values.do || undefined}
        onChange={(od) => onChange({ od })}
      />
      <DateField
        label={t('list.filters.updatedTo')}
        value={values.do}
        min={values.od || undefined}
        onChange={(value) => onChange({ do: value })}
      />
    </>
  );
}
