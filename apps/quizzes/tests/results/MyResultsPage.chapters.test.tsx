// @vitest-environment jsdom
// #719: the "Kapitola" filter of the results with more chapters than a page.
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
  if (url.pathname === '/api/chapters') return listChapters(url);
  if (url.pathname === '/api/results' || url.pathname === '/api/quizzes')
    return json({ total: 0, page: 0, elements: [] });
  if (url.pathname === '/api/quizzes/old/summary') return json({ id: 'old', name: 'Starý kvíz' });
  return chapterSummary(url);
});

beforeAll(async () => {
  i18n = await loadI18n();
  await Promise.all([import('../../src/results/MyResultsPage'), import('../../src/results/FilterFields')]);
  vi.stubGlobal('fetch', fetchSpy);
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
});
afterEach(() => cleanup());

describe('#719 the chapter filter of the results', () => {
  it('a chapter from the URL beyond the first hundred is named in its chip and offered; the part says so', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/results?chapter=c304'));
    const chip = i18n.t('quiz-results:results.filters.chip.chapter', { name: 'Kapitola 304' });
    expect(await screen.findByText(chip)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: new RegExp(i18n.t('quiz-results:results.filters.panel')) }));
    await user.click(
      await screen.findByRole(
        'combobox',
        { name: i18n.t('quiz-results:results.filters.chapter') },
        { timeout: 10_000 },
      ),
    );
    expect(await screen.findByRole('option', { name: 'Kapitola 304' })).toBeTruthy();
    const note = i18n.t('common:partial.chapters', { shown: 101, total: 304 });
    expect((await screen.findAllByText(note)).some((e) => e.closest('[role="status"]'))).toBe(true);
    // #910: already searching during the pause before the request, not "nothing found".
    await user.keyboard('zzz');
    expect(screen.getAllByText(i18n.t('common:filterCombo.loading')).length).toBeGreaterThan(0);
    expect(screen.queryByText(i18n.t('common:filterCombo.empty'))).toBeNull();
  });

  it('#724: a quiz from the address with no result is named in its chip', async () => {
    render(remote(i18n, '/quizzes/results?quiz=old'));
    const chip = i18n.t('quiz-results:results.filters.chip.quiz', { name: 'Starý kvíz' });
    expect(await screen.findByText(chip)).toBeTruthy();
  });

  it('an unknown value of the address is not offered under its id', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/results?chapter=nothing&quiz=none'));
    await user.click(
      await screen.findByRole('button', { name: new RegExp(i18n.t('quiz-results:results.filters.panel')) }),
    );
    for (const [field, id] of [
      ['chapter', 'nothing'],
      ['quiz', 'none'],
    ]) {
      const box = await screen.findByRole(
        'combobox',
        { name: i18n.t(`quiz-results:results.filters.${field}`) },
        { timeout: 10_000 },
      );
      await user.click(box);
      expect(screen.queryByRole('option', { name: id })).toBeNull();
      // #910: already searching during the pause before the request, not "nothing found".
      await user.keyboard('zzz');
      expect(screen.getAllByText(i18n.t('common:filterCombo.loading')).length).toBeGreaterThan(0);
      expect(screen.queryByText(i18n.t('common:filterCombo.empty'))).toBeNull();
      await user.tab();
    }
  }, 30_000);
});
