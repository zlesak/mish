// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote } from '../render';

let i18n: I18n;
const page = {
  total: 2,
  page: 0,
  elements: [
    {
      id: 'c1',
      name: 'Stehenní kost',
      description: '<b>není HTML</b>',
      state: 'published',
      ownerId: 'alice-sub',
      creatorId: 'alice-sub',
      creatorName: 'alice',
      ownerName: 'alice',
      updated: '2026-11-26T10:00:00Z',
      modelIds: ['m1', 'm2'],
    },
    {
      id: 'c2',
      name: 'Kyčelní kloub',
      state: 'draft',
      ownerId: 'dana-sub',
      creatorId: 'dana-sub',
      creatorName: 'dana',
      ownerName: 'dana',
      updated: '2026-11-24T10:00:00Z',
      modelIds: ['m1'],
    },
  ],
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) =>
  new URL(String(input), 'https://app').pathname === '/api/models/batch'
    ? json([{ id: 'm1', name: 'Femur' }])
    : json(page),
);

const requested = () =>
  fetchSpy.mock.calls
    .map(([url]) => new URL(String(url), 'https://app'))
    .findLast((u) => u.pathname === '/api/chapters')!;
const rows = () => screen.getAllByRole('listitem').filter((li) => li.querySelector('h2'));

beforeAll(async () => {
  i18n = await loadI18n();
  // The listing is a lazy chunk; loaded here once, so the tests' waits measure the page, not the module import.
  await import('../../src/list/ChapterList');
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

describe('chapters listing for a teacher (#91)', () => {
  beforeAll(async () => {
    await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  });

  it('#669, CH-054: a teacher sees the list as before: no reading progress, and none asked for', async () => {
    render(remote(i18n, '/chapters'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(document.querySelector('[data-progress]')).toBeNull();
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes('reading-progress'))).toEqual([]);
  });

  it('rows link to the reader, with state, models and author; the count right away', async () => {
    render(remote(i18n, '/chapters'));
    const link = await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(link.getAttribute('href')).toBe('/chapters/c1');
    expect(screen.getByText(i18n.t('chapters:list.count', { count: 2 }))).toBeTruthy();
    expect(within(rows()[0]!).getByText(i18n.t('chapters:list.state.published'))).toBeTruthy();
    expect(within(rows()[1]!).getByText(i18n.t('chapters:list.state.draft'))).toBeTruthy();
    // The description is plain text (DEVCR-M2-5 note): its markup is shown, never interpreted.
    expect(within(rows()[0]!).getByText('<b>není HTML</b>')).toBeTruthy();
    expect(requested().pathname).toBe('/api/chapters');
  });

  it('a link with a filter opens the same listing: Moje koncepty, search and model go to the request', async () => {
    render(remote(i18n, '/chapters?scope=mine-drafts&q=femur&model=m1'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    const calls = fetchSpy.mock.calls.map(([url]) => new URL(String(url), 'https://app'));
    const list = calls.find((u) => u.pathname === '/api/chapters')!.searchParams;
    expect([list.get('ownerId'), list.get('state'), list.get('searchText'), list.get('modelId')]).toEqual([
      'alice-sub',
      'draft',
      'femur',
      'm1',
    ]);
  });

  it('#1058: a chapter opened from a search takes the searched word with it', async () => {
    render(remote(i18n, `/chapters?q=${encodeURIComponent('krček femuru')}`));
    const link = await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(link.getAttribute('href')).toBe(`/chapters/c1?q=${encodeURIComponent('krček femuru')}`);
  });

  it('SRC-021 (#253): two authors and two models from a link are repeated parameters, one chip each', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters?owner=alice-sub&owner=dana-sub&model=m1&model=m2'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    const list = requested().searchParams;
    expect(list.getAll('ownerId')).toEqual(['alice-sub', 'dana-sub']);
    expect(list.getAll('modelId')).toEqual(['m1', 'm2']);
    const chip = (name: string) =>
      screen.getByRole('button', { name: i18n.t('chapters:list.filters.remove', { label: name }) });
    await screen.findByText(i18n.t('chapters:list.filters.chip.model', { name: 'Femur' }));
    chip(i18n.t('chapters:list.filters.chip.owner', { name: 'alice' }));
    await user.click(chip(i18n.t('chapters:list.filters.chip.owner', { name: 'dana' })));
    await vi.waitFor(() => expect(requested().searchParams.getAll('ownerId')).toEqual(['alice-sub']));
    expect(requested().searchParams.getAll('modelId')).toEqual(['m1', 'm2']);
  });

  it('#253: the panel has no "Zobrazit N" or "Zrušit filtry v panelu"; a tick in Autor applies at once', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    await user.click(screen.getByRole('button', { name: new RegExp(i18n.t('chapters:list.filters.panel')) }));
    // #283: Autor is a combobox with search; the pick applies at once and the focus stays in the box.
    const author = await screen.findByRole(
      'combobox',
      { name: i18n.t('chapters:list.filters.owner') },
      { timeout: 10_000 },
    );
    expect(screen.queryByRole('button', { name: /^Zobrazit \d/ })).toBeNull();
    await user.click(author);
    await user.click(await screen.findByRole('option', { name: 'dana' }));
    await vi.waitFor(() => expect(requested().searchParams.getAll('ownerId')).toEqual(['dana-sub']));
    expect(document.activeElement).toBe(author);
  });

  it('the date fields and the model query are not loaded until the Filtry panel opens (listing budget)', async () => {
    render(remote(i18n, '/chapters'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(screen.queryByLabelText(i18n.t('chapters:list.filters.updatedFrom'))).toBeNull();
    expect(fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app').pathname)).toEqual(['/api/chapters']);
  });

  it('Vše / Moje / Moje koncepty: the choice is remembered on the device (#57) and goes to the request', async () => {
    render(remote(i18n, '/chapters'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    await userEvent.click(
      screen.getByRole('button', { name: new RegExp(`^${i18n.t('chapters:list.filters.scope.mine')}$`) }),
    );
    expect(localStorage.getItem('mish.chapters.scope')).toBe('mine');
    await vi.waitFor(() => expect(requested().searchParams.get('ownerId')).toBe('alice-sub'));
  });

  it('NAV-010 (PV-8): ?issues=1 from the overview asks hasIssues=true, shows a chip "S problémy", the chip clears it', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters?issues=1'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(requested().searchParams.get('hasIssues')).toBe('true');
    const label = i18n.t('chapters:list.filters.chip.issues');
    await user.click(screen.getByRole('button', { name: i18n.t('chapters:list.filters.remove', { label }) }));
    expect(currentLocation()).not.toContain('issues');
    await vi.waitFor(() => expect(requested().searchParams.get('hasIssues')).toBeNull());
  });

  it('#1003: a chosen owner is not "Moje": the switch says all, and choosing Moje drops the owner', async () => {
    localStorage.setItem('mish.chapters.scope', 'mine');
    render(remote(i18n, '/chapters?scope=mine&owner=dana-sub'));
    const user = userEvent.setup();
    const button = (scope: 'all' | 'mine') =>
      screen.getByRole('button', { name: new RegExp(`^${i18n.t(`chapters:list.filters.scope.${scope}`)}$`) });
    await vi.waitFor(() => expect(requested().searchParams.getAll('ownerId')).toEqual(['dana-sub']));
    await screen.findAllByRole('link', { name: /./ });
    expect(button('all').getAttribute('aria-pressed') ?? button('all').getAttribute('aria-checked')).toBe('true');
    // Only the switch is called "Moje": no chip claims it.
    const chipName = i18n.t('chapters:list.filters.remove', { label: i18n.t('chapters:list.filters.scope.mine') });
    expect(screen.queryByRole('button', { name: chipName })).toBeNull();
    await user.click(button('mine'));
    await vi.waitFor(() => expect(requested().searchParams.getAll('ownerId')).toEqual(['alice-sub']));
  });

  it('#1003: an owner whose name was left out is not called unknown', async () => {
    const [first] = page.elements;
    const { ownerName, ...unnamed } = first!;
    fetchSpy.mockImplementationOnce(async () => json({ ...page, total: 1, elements: [unnamed] }));
    render(remote(i18n, '/chapters'));
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]!.textContent).not.toContain(i18n.t('chapters:list.meta.unknownOwner'));
    expect(rows()[0]!.textContent).not.toContain(ownerName);
  });

  it('#1003: an owner chip without a known name says so, not the id, and is removed as usual', async () => {
    render(remote(i18n, '/chapters?owner=zzz-sub'));
    const label = i18n.t('chapters:list.filters.chip.ownerUnnamed');
    const remove = await screen.findByRole('button', { name: i18n.t('chapters:list.filters.remove', { label }) });
    expect(document.body.textContent).not.toContain('zzz-sub');
    await userEvent.setup().click(remove);
    await vi.waitFor(() => expect(requested().searchParams.getAll('ownerId')).toEqual([]));
  });

  it('#1003: the note about rights on a row stands without an empty label', async () => {
    fetchSpy.mockImplementationOnce(async () =>
      json({ ...page, total: 1, elements: [{ ...page.elements[1], myRight: 'read' }] }),
    );
    render(remote(i18n, '/chapters'));
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]!.textContent).toContain(i18n.t('chapters:list.meta.right.read'));
    expect([...rows()[0]!.querySelectorAll('dt')].filter((dt) => !dt.textContent)).toEqual([]);
  });

  it('a remembered Moje applies to a listing opened without a scope in its URL', async () => {
    localStorage.setItem('mish.chapters.scope', 'mine');
    render(remote(i18n, '/chapters'));
    await vi.waitFor(() => expect(requested().searchParams.get('ownerId')).toBe('alice-sub'));
  });
});
