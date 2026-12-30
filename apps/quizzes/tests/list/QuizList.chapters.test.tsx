// @vitest-environment jsdom
// #719: the "Kapitola" filter of the quizzes with more chapters than a page: the part says so, a chapter from the URL
// outside it keeps its name.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { CHAPTERS, chapterSummary, json, listChapters } from '../chapterApi';
import { loadI18n, remote } from '../render';

let i18n: I18n;
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/results') return json({ total: 0, page: 0, elements: [] });
  if (url.pathname === '/api/chapters') return listChapters(url);
  if (url.pathname === '/api/quizzes') return json({ total: 0, page: 0, elements: [] });
  return chapterSummary(url);
});

beforeAll(async () => {
  i18n = await loadI18n();
  await Promise.all([import('../../src/list/QuizList'), import('../../src/list/FilterFields')]);
  vi.stubGlobal('fetch', fetchSpy);
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});

describe('#719 the chapter filter of the quizzes', () => {
  it('a chapter from the URL beyond the first hundred is named in its chip and offered; the part says so', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes?chapter=c304'));
    const chip = i18n.t('quizzes:list.filters.chip.chapter', { name: 'Kapitola 304' });
    expect(await screen.findByText(chip)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: new RegExp(i18n.t('quizzes:list.filters.panel')) }));
    await user.click(
      await screen.findByRole('combobox', { name: i18n.t('quizzes:list.filters.chapter') }, { timeout: 10_000 }),
    );
    expect(await screen.findByRole('option', { name: 'Kapitola 304' })).toBeTruthy();
    // The note counts what is listed: the part and the chosen one on top.
    const note = i18n.t('common:partial.chapters', { shown: 101, total: 304 });
    expect((await screen.findAllByText(note)).some((e) => e.closest('[role="status"]'))).toBe(true);
  });

  it('#724: no note when the chosen one on top makes the list whole', async () => {
    const all = CHAPTERS.slice(0, 101);
    fetchSpy.mockImplementation(async (input) => {
      const url = new URL(String(input), 'https://app');
      if (url.pathname === '/api/chapters') return listChapters(url, all);
      if (url.pathname === '/api/quizzes' || url.pathname === '/api/results')
        return json({ total: 0, page: 0, elements: [] });
      return chapterSummary(url);
    });
    const user = userEvent.setup();
    render(remote(i18n, `/quizzes?chapter=${all[100]!.id}`));
    await user.click(screen.getByRole('button', { name: new RegExp(i18n.t('quizzes:list.filters.panel')) }));
    await user.click(
      await screen.findByRole('combobox', { name: i18n.t('quizzes:list.filters.chapter') }, { timeout: 10_000 }),
    );
    expect(await screen.findByRole('option', { name: all[100]!.name }, { timeout: 10_000 })).toBeTruthy();
    expect(screen.queryByText(/Zobrazeno/)).toBeNull();
  }, 30_000);

  it('#910: a press while the answer is on the way picks the pressed chapter', async () => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    fetchSpy.mockImplementation(async (input) => {
      const url = new URL(String(input), 'https://app');
      if (url.pathname === '/api/chapters') {
        if (url.searchParams.has('name')) await held;
        return listChapters(url);
      }
      if (url.pathname === '/api/quizzes' || url.pathname === '/api/results')
        return json({ total: 0, page: 0, elements: [] });
      return chapterSummary(url);
    });
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes'));
    await user.click(screen.getByRole('button', { name: new RegExp(i18n.t('quizzes:list.filters.panel')) }));
    const box = await screen.findByRole(
      'combobox',
      { name: i18n.t('quizzes:list.filters.chapter') },
      { timeout: 10_000 },
    );
    await user.click(box);
    await screen.findByRole('option', { name: 'Kapitola 001' }, { timeout: 10_000 });
    await user.keyboard('Kapitola 00');
    // Narrowed before the answer; the row is pressed, then the answer comes.
    const row = screen.getByRole('option', { name: 'Kapitola 002' });
    expect(screen.queryByRole('option', { name: 'Kapitola 010' })).toBeNull();
    await user.pointer({ keys: '[MouseLeft>]', target: row });
    await vi.waitFor(() => expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('name='))).toBe(true));
    answer();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await user.pointer({ keys: '[/MouseLeft]', target: row });
    expect(await screen.findByText(i18n.t('quizzes:list.filters.chip.chapter', { name: 'Kapitola 002' }))).toBeTruthy();
    // Already searching during the pause before the request, not "nothing found".
    await user.click(box);
    await user.keyboard('zzz');
    expect(screen.getAllByText(i18n.t('common:filterCombo.loading')).length).toBeGreaterThan(0);
    expect(screen.queryByText(i18n.t('common:filterCombo.empty'))).toBeNull();
  }, 30_000);

  it('an id of the address that cannot be an id is not asked for', async () => {
    render(remote(i18n, `/quizzes?chapter=${encodeURIComponent('../users')}&chapter=c304`));
    await screen.findByText(i18n.t('quizzes:list.filters.chip.chapter', { name: 'Kapitola 304' }));
    const asked = fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app').pathname);
    expect(asked.filter((path) => path.endsWith('/summary'))).toEqual(['/api/chapters/c304/summary']);
  });
});
