// @vitest-environment jsdom
// #719: the "Kapitola" filter of the quizzes with more chapters than a page: the part says so, a chapter from the URL
// outside it keeps its name.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { chapterSummary, json, listChapters } from '../chapterApi';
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
    const note = i18n.t('common:partial.chapters', { shown: 100, total: 304 });
    expect((await screen.findAllByText(note)).some((e) => e.closest('[role="status"]'))).toBe(true);
  });

  it('an id of the address that cannot be an id is not asked for', async () => {
    render(remote(i18n, `/quizzes?chapter=${encodeURIComponent('../users')}&chapter=c304`));
    await screen.findByText(i18n.t('quizzes:list.filters.chip.chapter', { name: 'Kapitola 304' }));
    const asked = fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app').pathname);
    expect(asked.filter((path) => path.endsWith('/summary'))).toEqual(['/api/chapters/c304/summary']);
  });
});
