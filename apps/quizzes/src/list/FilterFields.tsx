import { useListChapters } from '@mish/api-client/chapters';
import { useTranslation } from '@mish/i18n';
import { DateField } from '@mish/ui/date-field';
import { FilterMultiSelect, useDebouncedDraft, type FilterOption } from '@mish/ui/filter-bar';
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
  const chapters = useListChapters(CHAPTER_OPTIONS);
  // A picked value not among the options (a shared link) stays visible and can be unticked.
  const authorOptions = [
    ...authors,
    ...values.autor.filter((id) => !authors.some((a) => a.id === id)).map((id) => ({ id, label: id })),
  ];
  const chapterOptions: FilterOption[] = (chapters.data?.elements ?? []).flatMap((c) =>
    c.id ? [{ id: c.id, label: c.name ?? c.id }] : [],
  );
  for (const id of values.kapitola)
    if (!chapterOptions.some((c) => c.id === id)) chapterOptions.push({ id, label: chapterName(id) ?? id });
  return (
    <>
      {staff ? (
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
        options={authorOptions}
      />
      <FilterMultiSelect
        label={t('list.filters.chapter')}
        values={values.kapitola}
        onChange={(kapitola) => onChange({ kapitola })}
        options={chapterOptions}
      />
      {staff ? (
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
