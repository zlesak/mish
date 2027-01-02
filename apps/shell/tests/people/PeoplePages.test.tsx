// @vitest-environment jsdom
// The admin's search for a person and a person's page (#1061, AUTH-028).
import type { ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { chapter, fakeApi, json, page, problem } from '../dashboard/fake-api';

let i18n: I18n;
let PeoplePage: ComponentType;
let PersonPage: ComponentType;

const alice = {
  id: 'alice-sub',
  name: 'Alice Nováková',
  login: 'novakoal',
  roles: ['student', 'teacher'],
  lastSeen: '2026-11-29T10:00:00Z',
};
const row = { id: alice.id, name: alice.name, login: alice.login, roles: alice.roles };
const namesake = { ...row, id: 'a2', login: 'novakoal2', roles: ['student'] };
let personGone = false;
let groupTotal: number | undefined;
let failSearch = false;
let chapters: unknown[] = [];
let chapterTotal: number | undefined;
let failModels = false;
const api = fakeApi({
  '/api/users/people': (url) =>
    failSearch ? problem(500) : json(page(url.searchParams.get('page') === '0' ? [row, namesake] : [], 2)),
  '/api/users/people/alice-sub': () => (personGone ? problem(404, 'NOT_FOUND') : json(alice)),
  '/api/users/people/gone': () => problem(404, 'NOT_FOUND'),
  '/api/chapters': (url) => json(page(chapters.slice(0, Number(url.searchParams.get('size'))), chapterTotal)),
  '/api/models': () => (failModels ? problem(500) : json(page([]))),
  '/api/quizzes': () => json(page([])),
  '/api/courses': () =>
    json(page([{ id: 'k1', name: 'Anatomie', state: 'published', ownerIds: ['alice-sub', 'dana'] }])),
  '/api/groups': (url) =>
    json(
      page(
        url.searchParams.has('memberId') && groupTotal === undefined
          ? []
          : [{ id: 'g1', name: '1. ročník', source: 'moodle', ownerId: 'alice-sub' }],
        groupTotal,
      ),
    ),
});

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'people'] });
  const setup = await freshAuth(tokensFor('admin-sub', ['admin'], 'Admin'));
  vi.stubGlobal('fetch', api.spy);
  ({ PeoplePage } = await import('../../src/people/PeoplePage'));
  ({ PersonPage } = await import('../../src/people/PersonPage'));
  await act(() => setup.client.restore());
});
afterEach(() => {
  cleanup();
  api.spy.mockClear();
  chapters = [];
  chapterTotal = undefined;
  failModels = false;
  failSearch = false;
  personGone = false;
  groupTotal = undefined;
});

const show = (url: string, client = new QueryClient()) =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/people" element={<PeoplePage />} />
            <Route path="/people/:personId" element={<PersonPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );

const region = (key: string) => screen.getByRole('region', { name: i18n.t(`people:section.${key}`) });

describe('search for a person', () => {
  it('“a a” is no search: spaces and repeats do not make the minimum', async () => {
    show('/people?q=a%20a');
    expect(await screen.findByText(i18n.t('people:list.repeated'))).toBeTruthy();
    expect(api.requests('/api/users/people')).toHaveLength(0);
  });

  it('counts as the API does: “aé ae” is one word of two letters', async () => {
    show('/people?q=a%C3%A9%20ae');
    expect(await screen.findByText(i18n.t('people:list.repeated'))).toBeTruthy();
    expect(api.requests('/api/users/people')).toHaveLength(0);
  });

  it('asks nothing below 3 characters and says so', async () => {
    show('/people?q=no');
    expect(await screen.findByText(i18n.t('people:list.short'))).toBeTruthy();
    expect(api.requests('/api/users/people')).toHaveLength(0);
  });

  it('lists people with the same name apart by login, each a link to their page', async () => {
    show('/people?q=novak');
    const list = await screen.findByRole('list', { name: i18n.t('people:list.results') });
    const links = within(list).getAllByRole('link');
    expect(links.map((a) => [a.getAttribute('href'), a.getAttribute('aria-label')])).toEqual([
      ['/people/alice-sub', 'Alice Nováková (novakoal)'],
      ['/people/a2', 'Alice Nováková (novakoal2)'],
    ]);
    expect(api.requests('/api/users/people')[0]!.searchParams.get('q')).toBe('novak');
  });

  it('the search has its chip, and clearing it empties the search', async () => {
    show('/people?q=novak');
    const chip = i18n.t('people:list.filters.chip.search', { text: 'novak' });
    const remove = i18n.t('people:list.filters.remove', { label: chip });
    fireEvent.click(await screen.findByRole('button', { name: remove }));
    expect(await screen.findByText(i18n.t('people:list.short'))).toBeTruthy();
  });

  it('a page past the end leads back to the last one', async () => {
    show('/people?q=novak&page=99');
    const back = await screen.findByRole('link', { name: i18n.t('people:list.pastEnd.link', { page: 1 }) });
    expect(back.getAttribute('href')).toBe('/people?q=novak');
  });

  it('a page that is no number is the first one', async () => {
    show('/people?q=novak&page=1.5');
    expect(await screen.findByRole('list', { name: i18n.t('people:list.results') })).toBeTruthy();
    expect(api.requests('/api/users/people')[0]!.searchParams.get('page')).toBe('0');
  });

  it('a failed search says that the search failed', async () => {
    failSearch = true;
    show('/people?q=novak');
    expect(await screen.findByText(i18n.t('people:error.searchTitle'))).toBeTruthy();
    expect(screen.queryByText(i18n.t('people:error.personTitle'))).toBeNull();
  });
});

describe('a person’s page', () => {
  it('shows who it is and what they own, each item linked to where the owner is changed', async () => {
    chapters = [chapter('c1', 'Lebka', { state: 'draft' })];
    show('/people/alice-sub');
    expect(await screen.findByRole('heading', { level: 1, name: 'Alice Nováková' })).toBeTruthy();
    expect(screen.getByText('novakoal')).toBeTruthy();
    const link = async (section: string, name: string) =>
      (await within(await waitFor(() => region(section))).findByRole('link', { name })).getAttribute('href');
    expect(await link('chapters', 'Lebka')).toBe('/chapters/c1');
    expect(await link('courses', 'Anatomie')).toBe('/courses/k1/edit');
    expect(await link('groups', '1. ročník')).toBe('/courses/groups/g1');
    expect(within(region('groups')).getByText(i18n.t('people:moodle'))).toBeTruthy();
    expect(await within(region('member')).findByText(i18n.t('people:empty'))).toBeTruthy();
    expect(screen.getByRole('link', { name: i18n.t('people:person.guide') }).getAttribute('href')).toBe(
      '/help/teacher-leaving',
    );
    for (const path of ['/api/chapters', '/api/models', '/api/quizzes', '/api/courses'])
      expect(api.requests(path)[0]!.searchParams.get('ownerId'), path).toBe('alice-sub');
  });

  it('is asked for once: not again on focus or when the network comes back', async () => {
    show('/people/alice-sub');
    await screen.findByRole('heading', { level: 1, name: 'Alice Nováková' });
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    focusManager.setFocused(undefined);
    expect(api.requests('/api/users/people/alice-sub')).toHaveLength(1);
  });

  it('gone on a later read: no name stays above "not found"', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    show('/people/alice-sub', client);
    await screen.findByRole('heading', { level: 1, name: 'Alice Nováková' });
    personGone = true;
    await act(() => client.refetchQueries());
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('people:person.unknown.title') })).toBeTruthy();
    expect(screen.queryByText('novakoal')).toBeNull();
  });

  it('a membership list cut at the largest page does not speak of a handover', async () => {
    groupTotal = 101;
    show('/people/alice-sub');
    const more = () =>
      within(region('member')).queryByRole('button', {
        name: i18n.t('people:more', { section: i18n.t('people:section.member') }),
      });
    await waitFor(() => expect(more()).toBeTruthy());
    for (let i = 0; i < 4; i++) fireEvent.click(more()!);
    const note = i18n.t('people:cappedMember', { shown: 1, total: 101 });
    expect(await within(region('member')).findByText(note)).toBeTruthy();
    expect(within(region('groups')).queryByText(note)).toBeNull();
  });

  it('"show more" puts the keyboard on the first new row, also when its button goes', async () => {
    chapters = Array.from({ length: 21 }, (_, i) => chapter(`c${i}`, `Kapitola ${i}`));
    chapterTotal = 21;
    show('/people/alice-sub');
    const more = await screen.findByRole('button', {
      name: i18n.t('people:more', { section: i18n.t('people:section.chapters') }),
    });
    more.focus();
    fireEvent.click(more);
    const first = await screen.findByRole('link', { name: 'Kapitola 20' });
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(more.isConnected).toBe(false);
  });

  it('while the rows up to the largest page load, it does not claim the first 80 are all it shows', async () => {
    chapters = Array.from({ length: 101 }, (_, n) => chapter(`c${n}`, `Kapitola ${n}`));
    chapterTotal = 101;
    show('/people/alice-sub');
    const section = await waitFor(() => region('chapters'));
    const more = () =>
      within(section).queryByRole('button', {
        name: i18n.t('people:more', { section: i18n.t('people:section.chapters') }),
      });
    for (const shown of [20, 40, 60, 80]) {
      await waitFor(() => expect(within(section).getAllByRole('listitem')).toHaveLength(shown));
      fireEvent.click(more()!);
    }
    // Asked for 100, 80 still shown.
    expect(within(section).queryByText(i18n.t('people:capped', { shown: 80, total: 101 }))).toBeNull();
    expect(more()).toBeTruthy();
    expect(await within(section).findByText(i18n.t('people:capped', { shown: 100, total: 101 }))).toBeTruthy();
  });

  it('asks for more rows when there are more', async () => {
    chapters = [chapter('c1', 'Lebka')];
    chapterTotal = 30;
    show('/people/alice-sub');
    const more = await screen.findByRole('button', {
      name: i18n.t('people:more', { section: i18n.t('people:section.chapters') }),
    });
    fireEvent.click(more);
    await waitFor(() => expect(api.requests('/api/chapters').at(-1)!.searchParams.get('size')).toBe('40'));
  });

  it('a failed section says so and the others stay', async () => {
    failModels = true;
    show('/people/alice-sub');
    const title = i18n.t('people:error.title', { section: i18n.t('people:section.models') });
    expect(await screen.findByText(title, {}, { timeout: 5000 })).toBeTruthy();
    expect(within(region('courses')).getByRole('link', { name: 'Anatomie' })).toBeTruthy();
  });

  it('a person MISH does not know: says so and asks for no listing', async () => {
    show('/people/gone');
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('people:person.unknown.title') })).toBeTruthy();
    expect(api.requests('/api/chapters')).toHaveLength(0);
  });
});
