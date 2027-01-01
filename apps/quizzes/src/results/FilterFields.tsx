import { useState } from 'react';
import { MAX_SEARCH_TEXT, shortenQuery } from '@mish/api-client';
import { useListChapters } from '@mish/api-client/chapters';
import { useListQuizzes } from '@mish/api-client/quizzes';
import { usePartialNote, useTranslation } from '@mish/i18n';
import { DateField } from '@mish/ui/date-field';
import { useDebouncedDraft, type FilterOption } from '@mish/ui/filter-bar';
import { FilterComboBox, useDebouncedValue, useFilterComboTexts } from '@mish/ui/filter-combo-box';
import { Select } from '@mish/ui/select';
import type { ResultFilters } from './filters';
import { useScopeLists } from './scopeLists';

export interface FilterFieldsProps {
  values: ResultFilters;
  teacher: boolean;
  /** An admin may narrow by any course; a teacher only by those she owns (R87, `result.filter-course`). */
  admin?: boolean;
  /** Students seen in the pages shown so far (id and name): the users directory is not the results' to ask. */
  students: readonly FilterOption[];
  /** The names of a quiz and a chapter chosen in a shared link, when the page already knows them. */
  quizName: (id: string) => string | undefined;
  chapterName: (id: string) => string | undefined;
  onChange: (patch: Partial<ResultFilters>) => void;
}

/** What the lists offer: the first hundred by name (or by the typed text, #283), with a note when there are more; the API shows each user the quizzes and chapters they may read. */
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

/**
 * Skupina / Kurz (PV-5, R87): one value each, "all" clears it. The lists are what the teacher may filter by: her own
 * groups (the API lists nothing else, Q14 B) and the courses she owns (`mine`; the admin any course).
 */
function ScopeFields({
  values,
  admin,
  onChange,
}: {
  values: ResultFilters;
  admin: boolean;
  onChange: (patch: Partial<ResultFilters>) => void;
}) {
  const { t } = useTranslation('quiz-results');
  // All groups and courses the choice may hold (read page by page, #724), the same cache as the chips.
  const lists = useScopeLists({ admin });
  const partialNote = usePartialNote();
  const partOfGroups = partialNote('groupsOnly', lists.groupsRead);
  // Why a colleague's group is not offered (R87): a teacher is listed her own only.
  const groupsNote =
    [admin ? undefined : t('results.filters.ownGroups'), partOfGroups].filter(Boolean).join(' ') || undefined;
  const coursesNote = partialNote('coursesOnly', lists.coursesRead);
  const scopeOptions = (all: string, items: readonly { id: string; name: string }[], current: string) => {
    const list = [{ id: '', label: all }, ...options(items)];
    // A value from a shared link that is not among the lists still shows (by id) until it is cleared.
    return current && !list.some((o) => o.id === current) ? [...list, { id: current, label: current }] : list;
  };
  return (
    <>
      <Select
        label={t('results.filters.group')}
        placeholder={t('results.filters.anyGroup')}
        description={groupsNote}
        options={scopeOptions(t('results.filters.anyGroup'), lists.groups, values.group)}
        value={values.group}
        onChange={(key) => onChange({ group: key === null ? '' : String(key) })}
      />
      <Select
        label={t('results.filters.course')}
        placeholder={t('results.filters.anyCourse')}
        description={coursesNote}
        options={scopeOptions(t('results.filters.anyCourse'), lists.courses, values.course)}
        value={values.course}
        onChange={(key) => onChange({ course: key === null ? '' : String(key) })}
      />
    </>
  );
}

function options(items: readonly { id?: string; name?: string | null }[]): FilterOption[] {
  return items.flatMap((item) => (item.id ? [{ id: item.id, label: item.name ?? item.id }] : []));
}

function keep(list: FilterOption[], chosen: readonly string[], name: (id: string) => string | undefined) {
  // One whose name is not known is left to its chip, not offered under its id.
  for (const id of chosen) {
    const label = name(id);
    if (label && !list.some((o) => o.id === id)) list.push({ id, label });
  }
}

/**
 * Fields of the "Filtry" panel (board Filtry, #91, #253): Kvíz, Kapitola, Student, Skupina and Kurz (teachers only,
 * PV-5), Odesláno od–do;
 * every tick applies at once, several values per criterion. A student keeps the dates: they are the dates of their own
 * attempts. Its own chunk (React.lazy in MyResultsPage): `date-field` and the two queries load on the first open of
 * the panel, never with the listing (nfr.md listing budget).
 */
export default function FilterFields(props: FilterFieldsProps) {
  const { values, teacher, admin = false, students, quizName, chapterName, onChange } = props;
  const { t } = useTranslation('quiz-results');
  const partialNote = usePartialNote();
  // #283: quizzes and chapters are searched on the server as the user types (one request per pause), not loaded whole.
  const [quizText, setQuizText] = useState('');
  const [chapterText, setChapterText] = useState('');
  // #409: listQuizzes `searchText` and listChapters `name` are queryText(200) on the server. A longer text is cut at a
  // whole word without a notice: this is a picker's search, whose options show at once what it found, and a status
  // region inside the panel would speak over the combobox's own announcements (its options and their count).
  const quizTyped = shortenQuery(quizText, MAX_SEARCH_TEXT).text;
  const chapterTyped = shortenQuery(chapterText, MAX_SEARCH_TEXT).text;
  const quizSearch = useDebouncedValue(quizTyped, 250);
  const chapterSearch = useDebouncedValue(chapterTyped, 250);
  const quizzes = useListQuizzes({ ...OPTIONS, ...(quizSearch ? { searchText: quizSearch } : {}) });
  const chapters = useListChapters({ ...OPTIONS, ...(chapterSearch ? { name: chapterSearch } : {}) });
  // Chosen ones outside the part shown stay in the list (a search finds them by their names there).
  const quizOptions = options(quizzes.data?.elements ?? []);
  if (!quizSearch) keep(quizOptions, values.quiz, quizName);
  const chapterOptions = options(chapters.data?.elements ?? []);
  if (!chapterSearch) keep(chapterOptions, values.chapter, chapterName);
  const quizTexts = useFilterComboTexts(t('results.filters.quiz'));
  const chapterTexts = useFilterComboTexts(t('results.filters.chapter'));
  const studentTexts = useFilterComboTexts(t('results.filters.student'));
  return (
    <>
      <FilterComboBox
        {...quizTexts}
        values={values.quiz}
        onChange={(quiz) => onChange({ quiz })}
        options={quizOptions}
        onSearch={setQuizText}
        isLoading={quizTyped !== quizSearch || quizzes.isFetching}
        note={partialNote('quizzes', quizzes.data, quizSearch ? undefined : quizOptions.length)}
      />
      <FilterComboBox
        {...chapterTexts}
        values={values.chapter}
        onChange={(chapter) => onChange({ chapter })}
        options={chapterOptions}
        onSearch={setChapterText}
        isLoading={chapterTyped !== chapterSearch || chapters.isFetching}
        note={partialNote('chapters', chapters.data, chapterSearch ? undefined : chapterOptions.length)}
      />
      {teacher ? (
        <FilterComboBox
          {...studentTexts}
          values={values.student}
          onChange={(student) => onChange({ student })}
          options={students}
        />
      ) : null}
      {teacher ? <ScopeFields values={values} admin={admin} onChange={onChange} /> : null}
      <DayField
        label={t('results.filters.submittedFrom')}
        value={values.from}
        max={values.to || undefined}
        onChange={(from) => onChange({ from })}
      />
      <DayField
        label={t('results.filters.submittedTo')}
        value={values.to}
        min={values.from || undefined}
        onChange={(value) => onChange({ to: value })}
      />
    </>
  );
}
