// @vitest-environment jsdom
// An attempt starts only when the student has just asked for it (#714): every other way to the attempt page goes on with
// a running attempt, or asks first. A real memory history: Back, Forward, a reload of an entry.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import type { ComponentProps } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { Submission } from '../../src/player/submission';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, currentState, goTo, loadI18n, remote, testQueryClient, warmUp } from '../render';
import { attempt, fakeApi, json, problem, result, type FakeCall } from './fakeApi';

await import('../../src/player/EndingDialog');

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const q = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quizzes:${key}`, options);
const PATH = '/quizzes/quiz1/attempt';
const DETAIL = '/quizzes/quiz1';

const quiz = {
  id: 'quiz1',
  name: 'Kosti stehna',
  state: 'published',
  timeLimit: 20,
  maxAttempts: 2,
  questionCount: 6,
  maxScore: 13,
  showCorrectAnswers: false,
};

function api(used = 0, over: Record<string, (call: FakeCall) => Response | Promise<Response>> = {}) {
  const fake = fakeApi({
    'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: used, maxAttempts: 2, running: null }),
    'GET /api/quizzes/quiz1/summary': () => json(quiz),
    'GET /api/results': () => json({ elements: [], totalElements: 0 }),
    'GET /api/results/r1': () => json(result()),
    'POST /api/attempts': () => json(attempt(), 201),
    'POST /api/attempts/a1/submit': () => json(result(), 201),
    ...over,
  });
  vi.stubGlobal('fetch', fake.api);
  return fake;
}
const starts = (fake: ReturnType<typeof api>) => fake.callsTo('POST', '/api/attempts');
const startScreen = () => screen.findByRole('button', { name: q('detail.start.button') });
const firstQuestion = () => screen.findByText('Která kost je nejdelší?');
const go = (to: number | string) => act(async () => void (await goTo(to as string)));

/** A history that opens at the given entry with its state, as a reload does. */
const reloadable =
  (kept: NonNullable<ComponentProps<typeof MemoryRouter>['initialEntries']>) =>
  ({ children }: { children: ComponentProps<typeof MemoryRouter>['children'] }) => (
    <MemoryRouter initialEntries={kept}>{children}</MemoryRouter>
  );
const open = (path: string) => render(remote(i18n, path));
const pressStart = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(await screen.findByRole('link', { name: q('detail.start.button') }));

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
  api();
  await warmUp(i18n, DETAIL);
});
afterEach(() => {
  cleanup();
  Submission.dropAll();
  vi.restoreAllMocks();
});

describe('#714: an attempt starts only when the student asks', () => {
  it('#1058: a start refused by the date is said as a state of the quiz, not as a failed load', async () => {
    const refusal = { params: { dueAt: '2026-01-15T12:00:00.000Z' } };
    api(0, { 'POST /api/attempts': () => problem(422, 'QUIZ_PAST_DUE', refusal) });
    const user = userEvent.setup();
    open(PATH);
    await user.click(await startScreen());
    expect(await screen.findByRole('heading', { level: 1, name: t('player.closedByDate.title') })).toBeTruthy();
    const [before] = t('player.closedByDate.text', { date: '|' }).split('|');
    expect(screen.getByText((text) => text.startsWith(before!) && text.includes('2026'))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('common.backToQuiz') })).toBeTruthy();
    expect(screen.queryByText(t('player.loadFailed'))).toBeNull();
    expect(screen.queryByRole('button', { name: t('common.retry') })).toBeNull();
    expect(document.body.textContent).not.toContain('QUIZ_PAST_DUE');
  });

  it('#1058: a quiz closed by its date says so and offers no start', async () => {
    const closed = { ...quiz, dueAt: '2026-01-15T12:00:00.000Z', closeAfterDue: true, pastDue: true };
    const fake = api(0, { 'GET /api/quizzes/quiz1/summary': () => json(closed) });
    open(PATH);
    const [before] = q('due.afterClosing', { date: '|' }).split('|');
    expect(await screen.findByText((text) => text.startsWith(before!))).toBeTruthy();
    expect(screen.queryByRole('button', { name: q('detail.start.button') })).toBeNull();
    expect(starts(fake)).toHaveLength(0);
  });

  it('a bookmark or a typed address shows what a start means and starts nothing until the button', async () => {
    const fake = api(1, { 'GET /api/quizzes/quiz1/summary': () => json({ ...quiz, passPercent: 80 }) });
    const user = userEvent.setup();
    open(PATH);
    const button = await startScreen();
    expect(screen.getByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeTruthy();
    expect(screen.getByText(q('detail.params.timeLimitValue', { minutes: 20 }))).toBeTruthy();
    expect(screen.getByText(q('detail.params.passValue', { percent: '80 %' }))).toBeTruthy();
    expect(screen.getByText(/Využito 1 z 2/)).toBeTruthy();
    expect(screen.getByText(q('detail.start.hint', { minutes: 20 }))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('common.backToQuiz') }).getAttribute('href')).toBe(DETAIL);
    expect(starts(fake)).toHaveLength(0);
    button.focus();
    await user.keyboard('{Enter}');
    await firstQuestion();
    await waitFor(() => expect(document.activeElement?.id).toBe('quiz-step'));
    expect(starts(fake)).toHaveLength(1);
  });

  it('a reload of an entry that still asks to start starts nothing', async () => {
    const fake = api();
    render(remote(i18n, PATH, testQueryClient(), reloadable([{ pathname: PATH, state: { start: true } }])));
    await startScreen();
    expect(starts(fake)).toHaveLength(0);
  });

  it('with all attempts used there is no button', async () => {
    const fake = api(2);
    open(PATH);
    expect(await screen.findByText(q('detail.start.limitReached'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: q('detail.start.button') })).toBeNull();
    expect(starts(fake)).toHaveLength(0);
  });

  it('"Spustit kvíz" starts once; Back and Forward onto the attempt page ask again', async () => {
    const fake = api();
    const user = userEvent.setup();
    open(DETAIL);
    await pressStart(user);
    await firstQuestion();
    expect(starts(fake)).toHaveLength(1);
    // Used up: a reload of this entry, or the player shown again on it, has nothing to start from.
    expect(currentState()).toBeNull();
    await go(-1);
    await screen.findByRole('link', { name: q('detail.start.button') });
    await go(1);
    await startScreen();
    expect(currentLocation()).toBe(PATH);
    expect(starts(fake)).toHaveLength(1);
  });

  it('after handing in, Back leads to the detail, not to the finished attempt', async () => {
    const fake = api();
    const user = userEvent.setup();
    open(DETAIL);
    await pressStart(user);
    await firstQuestion();
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    await go(-1);
    await waitFor(() => expect(currentLocation()).toBe(DETAIL));
    expect(starts(fake)).toHaveLength(1);
  });

  it('"Zkusit znovu" in the result starts an attempt', async () => {
    const fake = api(1);
    const user = userEvent.setup();
    open('/quizzes/results/r1');
    await user.click(await screen.findByRole('link', { name: t('result.tryAgain') }));
    await firstQuestion();
    expect(starts(fake)).toHaveLength(1);
  });
});
