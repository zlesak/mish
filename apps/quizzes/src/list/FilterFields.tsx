import { useListChapters } from '@mish/api-client/chapters';
import { useTranslation } from '@mish/i18n';
import { DateField } from '@mish/ui/date-field';
import { FilterSelect, type FilterOption } from '@mish/ui/filter-bar';
import { CHAPTER_OPTIONS, type QuizFilters } from './filters';

export interface FilterFieldsProps {
  values: QuizFilters;
  /** Whoever sees drafts (a teacher, an admin) has the Stav field. */
  staff: boolean;
  authors: readonly FilterOption[];
  /** The name of the chapter chosen in a shared link, when the listing already knows it. */
  chapterName: string | undefined;
  onChange: (patch: Partial<QuizFilters>) => void;
}

/**
 * Fields of the "Filtry" panel (board Filtry, #91): Stav for teachers and admins, Autor, Kapitola, Upraveno od–do.
 * Its own chunk (React.lazy in QuizList): `date-field` and the chapter query load on the first open of the panel,
 * never with the listing (nfr.md listing budget, M2-3).
 */
export default function FilterFields({ values, staff, authors, chapterName, onChange }: FilterFieldsProps) {
  const { t } = useTranslation('quizzes');
  const chapters = useListChapters(CHAPTER_OPTIONS);
  const authorOptions = [{ id: '', label: t('list.filters.anyAuthor') }, ...authors];
  if (values.autor && !authors.some((a) => a.id === values.autor))
    authorOptions.push({ id: values.autor, label: values.autor });
  const chapterOptions: FilterOption[] = [
    { id: '', label: t('list.filters.anyChapter') },
    ...(chapters.data?.elements ?? []).flatMap((c) => (c.id ? [{ id: c.id, label: c.name ?? c.id }] : [])),
  ];
  if (values.kapitola && !chapterOptions.some((c) => c.id === values.kapitola))
    chapterOptions.push({ id: values.kapitola, label: chapterName ?? values.kapitola });
  return (
    <>
      {staff ? (
        <FilterSelect
          label={t('list.filters.state.label')}
          value={values.stav}
          onChange={(id) => onChange({ stav: id as QuizFilters['stav'] })}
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
        label={t('list.filters.chapter')}
        value={values.kapitola}
        onChange={(id) => onChange({ kapitola: id })}
        options={chapterOptions}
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
