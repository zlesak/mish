// SRC-027: every list of the application has the same parts in the same order – search and filters with sorting and
// count (`FilterBar`), the notice about a shortened search, then the rows with their states and pages (`ListingBody`) –
// and says the same things in the same words. Read from the sources of the apps and the catalogues, for all lists at
// once; turbo.json of this package makes a change there rerun it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const apps = path.join(root, 'apps');

interface List {
  file: string;
  namespace: string;
  /** Where the texts of the list and of its filter bar are in the catalogue. */
  list: string;
  filters: string;
  /** What the list does not have, each with its reason. */
  without?: readonly ('panel' | 'sort')[];
}

const LISTS: readonly List[] = [
  { file: 'models/src/listing/ModelList.tsx', namespace: 'models', list: 'list', filters: 'filters' },
  { file: 'chapters/src/list/ChapterList.tsx', namespace: 'chapters', list: 'list', filters: 'list.filters' },
  { file: 'quizzes/src/list/QuizList.tsx', namespace: 'quizzes', list: 'list', filters: 'list.filters' },
  { file: 'courses/src/CourseList.tsx', namespace: 'courses', list: 'list', filters: 'list.filters' },
  // The API sorts groups itself (`listGroups` has no sortBy).
  {
    file: 'courses/src/groups/GroupList.tsx',
    namespace: 'groups',
    list: 'list',
    filters: 'list.filters',
    without: ['sort'],
  },
  {
    file: 'quizzes/src/results/MyResultsPage.tsx',
    namespace: 'quiz-results',
    list: 'results',
    filters: 'results.filters',
  },
  // The group or course of the table is chosen above it, as on the quiz's overview: it is the scope of the page.
  {
    file: 'quizzes/src/students/QuizStudentsPage.tsx',
    namespace: 'quiz-results',
    list: 'students',
    filters: 'results.filters',
    without: ['panel'],
  },
  // The admin's search for a person (#1061): no further criteria, and the API sorts by name itself.
  {
    file: 'shell/src/people/PeoplePage.tsx',
    namespace: 'people',
    list: 'list',
    filters: 'list.filters',
    without: ['panel', 'sort'],
  },
];

/** What has rows, a search or page links without being a list of items, each with its reason. */
const NOT_LISTS: readonly string[] = [
  // The guides: a few static texts with a search of titles, without filters, sorting or pages.
  'shell/src/docs/DocsOverviewPage.tsx',
  // The search in the text of a chapter.
  'chapters/src/reader/ReaderText.tsx',
  // The search of students to add to a group.
  'courses/src/groups/MembersSection.tsx',
  // The own groups in the profile: a few rows, all at once, without search, sorting or pages.
  'shell/src/profile/MyGroups.tsx',
  // What one person owns, on their page (#1061): short sections by kind, each growing by "show more", without search,
  // sorting or pages.
  'shell/src/people/Belongings.tsx',
  // What a student can open, on the same page: one answer with a search by name in the browser, without filters or pages.
  'shell/src/people/PersonAccess.tsx',
];

/** A part of a list, shared or built by hand. */
const LIST_PART = /<(FilterBar|ListingBody|EntityList|Pagination|SearchField)\b|type="search"/;

const read = (file: string) => readFileSync(path.join(apps, file), 'utf8');

describe('the order of a list', () => {
  it('covers every list of the apps', () => {
    const found = readdirSync(apps)
      .flatMap((app) => {
        const src = path.join(apps, app, 'src');
        if (!existsSync(src)) return [];
        return readdirSync(src, { recursive: true, encoding: 'utf8' }).map(
          (file) => `${app}/src/${file.split(path.sep).join('/')}`,
        );
      })
      .filter((file) => file.endsWith('.tsx') && LIST_PART.test(read(file)));
    expect(found.sort()).toEqual([...LISTS.map((l) => l.file), ...NOT_LISTS].sort());
  });

  it.each(LISTS)('$file: filter bar, notice, rows', ({ file, without = [] }) => {
    const source = read(file);
    const parts = [...source.matchAll(/<(FilterBar|SearchNotice|ListingBody)\b/g)].map((match) => match[1]);
    expect(parts).toEqual(['FilterBar', 'SearchNotice', 'ListingBody']);
    // No search box, pager or count of its own beside the shared ones.
    expect(source).not.toMatch(/<(Pagination|SearchField|Skeleton rows)\b|type="search"/);

    const between = (from: string, to: string) => source.slice(source.indexOf(from), source.indexOf(to));
    const bar = between('<FilterBar', '<SearchNotice');
    const props = ['search', 'panel', 'sort', 'resultCount', 'failed', 'chips', 'clearAll'] as const;
    for (const prop of props) {
      // `prop={…}`, or `prop: {…}` where only some viewers have it.
      const has = new RegExp(`^\\s+${prop}(=|: \\{)`, 'm').test(bar);
      expect(has, prop).toBe(!(without as readonly string[]).includes(prop));
    }
    const body = source.slice(source.indexOf('<ListingBody'));
    for (const prop of ['query', 'pageHref', 'error', 'loading', 'pastEnd', 'empty', 'range', 'pagination'])
      expect(body, prop).toMatch(new RegExp(`^\\s+${prop}=`, 'm'));
  });
});

const WORDS = {
  cs: {
    filtersLabel: /^Filtry /,
    search: /^Hledat /,
    clearAll: 'Zrušit všechny filtry',
    chipSearch: 'Hledá se „{text}“',
    none: /=0 \{Žádn/,
    counting: /^Počítám .+…$/,
    noMatch: /^Žádn.+ neodpovídá/,
    range: 'Zobrazeno {from, number}–{to, number} z {total, number}',
    previous: 'Předchozí stránka',
    next: 'Další stránka',
    page: 'Stránka {page, number}',
  },
  en: {
    filtersLabel: / filters$/,
    search: /^Search /,
    clearAll: 'Clear all filters',
    chipSearch: 'Searching “{text}”',
    none: /=0 \{No /,
    counting: /^Counting .+…$/,
    noMatch: /^No .+ matches/,
    range: 'Showing {from, number}–{to, number} of {total, number}',
    previous: 'Previous page',
    next: 'Next page',
    page: 'Page {page, number}',
  },
} as const;

describe.each(['cs', 'en'] as const)('the words of a list (%s)', (language) => {
  const words = WORDS[language];
  it.each(LISTS)('$file', ({ namespace, list, filters, without = [] }) => {
    const catalogue = JSON.parse(
      readFileSync(path.join(root, `packages/i18n/locales/${language}/${namespace}.json`), 'utf8'),
    ) as Record<string, unknown>;
    const text = (key: string) =>
      key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], catalogue);
    // The students have a search and no filters, so their bar is named for what it does and its search by its label.
    const search = without.includes('panel') ? `${list}.search` : `${filters}.search`;
    if (!without.includes('panel')) expect(text(`${filters}.label`)).toMatch(words.filtersLabel);
    expect(text(search)).toMatch(words.search);
    expect(text(`${filters}.clearAll`)).toBe(words.clearAll);
    expect(text(`${filters}.chip.search`)).toBe(words.chipSearch);
    expect(text(`${list}.count`)).toMatch(words.none);
    expect(text(`${list}.counting`)).toMatch(words.counting);
    expect(text(`${list}.noMatch.title`)).toMatch(words.noMatch);
    // The students share the range and the page links of the results.
    const pages = list === 'students' ? 'results' : list;
    expect(text(`${pages}.range`)).toBe(words.range);
    for (const key of ['previous', 'next', 'page'] as const)
      expect(text(`${pages}.pagination.${key}`)).toBe(words[key]);
  });
});
