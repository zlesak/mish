// @vitest-environment jsdom
// What a result teaches (#1000): all options with the chosen and, only when the server sends the key, the right ones; the
// way to the chapter; diacritics; the limit to pass and what the teacher sees.
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { QuizResult } from '@mish/api-client/assessment';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, warmUp } from '../render';
import { fakeApi, json, result } from '../player/fakeApi';

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const PATH = '/quizzes/results/r1';
const serve = (body: QuizResult) => vi.stubGlobal('fetch', fakeApi({ 'GET /api/results/r1': () => json(body) }).api);
const open = async (n: number, outcome: 'Correct' | 'Incorrect' | 'Unanswered') => {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: t(`result.step${outcome}`, { n }) }));
  return screen.findByRole('article');
};
/** The options with what marks them: their words and data attributes, as a screen reader or a style would see them. */
const options = (item: HTMLElement) =>
  within(within(item).getByRole('list', { name: t('result.choices') }))
    .getAllByRole('listitem')
    .map((li) => [li.textContent, ...li.getAttributeNames().filter((a) => a.startsWith('data-'))]);

/** The open answer of q3 as given, against one accepted answer; `key` = the server sends it. */
function openAnswer(given: string, accepted: string, key = true, exactMatch = false) {
  const base = result();
  return result({
    showsCorrectAnswers: key,
    items: base.items.map((item) =>
      item.questionId === 'q3'
        ? {
            ...item,
            outcome: 'incorrect',
            points: 0,
            answer: { type: 'OPEN_TEXT', text: given },
            ...(key ? { correctAnswer: { type: 'OPEN_TEXT', acceptableAnswers: [accepted], exactMatch } } : {}),
          }
        : item,
    ),
  });
}

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
  serve(result());
  await warmUp(i18n, PATH);
});
afterEach(() => cleanup());

describe('a result that teaches (#1000)', () => {
  it('hidden answers: every option and the own pick, nothing tells a right one', async () => {
    serve(result());
    render(remote(i18n, PATH));
    const item = await open(2, 'Incorrect');
    const shown = options(item);
    expect(shown.length).toBeGreaterThan(1);
    expect(shown.filter((o) => o.includes('data-chosen'))).toEqual([[`Ulna${t('result.answer')}`, 'data-chosen']]);
    expect(shown.flat()).not.toContain('data-right');
    expect(item.textContent).not.toContain(t('result.correctAnswer'));
  });

  it('shown answers: the right options are marked in words beside the chosen one', async () => {
    const base = result();
    serve(
      result({
        showsCorrectAnswers: true,
        items: base.items.map((i) =>
          i.questionId === 'q2' ? { ...i, correctAnswer: { type: 'MULTIPLE_CHOICE', itemIds: ['b1', 'b3'] } } : i,
        ),
      }),
    );
    render(remote(i18n, PATH));
    const right = options(await open(2, 'Incorrect')).filter((o) => o.includes('data-right'));
    expect(right.map((o) => o[0])).toEqual([`Femur${t('result.correctAnswer')}`, `Fibula${t('result.correctAnswer')}`]);
  });

  it('a question that did not succeed leads to the chapter, a correct one does not; the summary links it too', async () => {
    const base = result();
    serve(result({ chapterId: 'c1', chapterName: 'Dolní končetina' }));
    render(remote(i18n, PATH));
    const summary = await screen.findByRole('link', { name: 'Dolní končetina' });
    expect(summary.getAttribute('href')).toBe('/chapters/c1');
    const link = { name: t('result.openChapter', { name: 'Dolní končetina' }) };
    expect(
      within(await open(2, 'Incorrect'))
        .getByRole('link', link)
        .getAttribute('href'),
    ).toBe('/chapters/c1');
    expect(within(await open(1, 'Correct')).queryByRole('link', link)).toBeNull();
    expect(base.items).toHaveLength(6);
  });

  it.each([
    ['only the accents differ', openAnswer('panev', 'pánev'), true],
    ['another word', openAnswer('kost', 'pánev'), false],
    ['accents and case, case free', openAnswer('PANEV', 'pánev'), true],
    ['with exact match the case is wrong too', openAnswer('Panev', 'pánev', true, true), false],
    ['the answers are hidden', openAnswer('panev', 'pánev', false), false],
  ])('diacritics, %s', async (_, body, said) => {
    serve(body);
    render(remote(i18n, PATH));
    const item = await open(3, 'Incorrect');
    expect(within(item).queryByText(t('result.onlyDiacritics')) !== null).toBe(said);
  });

  it.each([
    ['shown answers: the right spelling', true],
    ['hidden answers: nothing', false],
  ])('an accepted answer without diacritics, %s', async (_, key) => {
    const body = openAnswer('panev', 'pánev', key);
    serve({ ...body, items: body.items.map((i) => (i.questionId === 'q3' ? { ...i, outcome: 'correct' } : i)) });
    render(remote(i18n, PATH));
    const item = await open(3, 'Correct');
    expect(within(item).queryByText(t('result.spelling', { spelling: 'pánev' })) !== null).toBe(key);
    expect(within(item).queryByText(t('result.onlyDiacritics'))).toBeNull();
    expect(item.textContent.includes('pánev')).toBe(key);
  });

  it('the summary says the limit to pass and, to the student, what the teacher sees', async () => {
    serve(result());
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('result.passMark', { percent: '60 %' }))).toBeTruthy();
    expect(screen.getByText(t('result.teacherSees'))).toBeTruthy();
  });
});
