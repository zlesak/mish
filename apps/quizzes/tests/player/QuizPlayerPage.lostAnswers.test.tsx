// @vitest-environment jsdom
// Whoever loses an answer learns which one: the quiz handed in from another window, the time over, and a browser that
// keeps no answers (no local queue), where the page left before is all that holds them.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { AnswerSave, AttemptSubmit } from '@mish/api-client/assessment';
import { memoryStore, queueBackend } from '../../src/player/localQueue';
import { leftPages, Submission } from '../../src/player/submission';
import { START_STATE } from '../../src/routes';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, goTo, loadI18n, started, warmUp } from '../render';
import { attempt, fakeApi, json, problem, result, timing, type Handler } from './fakeApi';

await import('../../src/player/EndingDialog');

const PATH = '/quizzes/quiz1/attempt';
const SAVE = '/api/attempts/a1/answers/q1';
const offline = () => Promise.reject(new TypeError('Failed to fetch'));
const quiz = {
  id: 'quiz1',
  name: 'Kosti stehna',
  state: 'published',
  questionCount: 6,
  timeLimit: 20,
  maxAttempts: null,
};

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const named = () => t('player.lost.list', { count: 1, numbers: '1' });

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
  vi.stubGlobal('fetch', server({}).api);
  await warmUp(i18n, PATH);
});
beforeEach(() => {
  vi.spyOn(queueBackend, 'open').mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  Submission.dropAll();
  vi.restoreAllMocks();
});

function server(routes: Record<string, Handler>) {
  const fake = fakeApi({
    'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: 0, maxAttempts: null, running: null }),
    'POST /api/attempts': () => json(attempt(), 201),
    'GET /api/attempts/a1': () => json(attempt()),
    'GET /api/quizzes/quiz1/summary': () => json(quiz),
    ...routes,
  });
  vi.stubGlobal('fetch', fake.api);
  return fake;
}

/** The first question answered on a fresh attempt. */
async function answered() {
  render(started(i18n, PATH));
  fireEvent.click(await screen.findByRole('radio', { name: 'Femur' }));
}

describe('handed in from another window', () => {
  // The other window handed in "Tibia"; this one could not send "Femur".
  const theirs = () => json({ ...result(), notCounted: ['q1'] });

  async function dialog() {
    const shown = await screen.findByRole('alertdialog', {}, { timeout: 5000 });
    expect(shown.textContent).toContain(t('player.lost.submitted'));
    expect(shown.textContent).toContain(named());
    expect(shown.textContent).not.toContain(t('player.expired.text'));
    fireEvent.click(within(shown).getByRole('button', { name: t('player.closed.show') }));
    await vi.waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
  }

  it('after a press', async () => {
    const fake = server({ [`PUT ${SAVE}`]: offline, 'POST /api/attempts/a1/submit': theirs });
    await answered();
    fireEvent.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    fireEvent.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await dialog();
    const [sent] = fake.callsTo('POST', '/api/attempts/a1/submit');
    expect((sent!.body as AttemptSubmit).answers.map((a) => a.questionId)).toEqual(['q1']);
  });

  it('after the end of the time', async () => {
    server({
      'POST /api/attempts': () => json(attempt(timing(3)), 201),
      [`PUT ${SAVE}`]: offline,
      'POST /api/attempts/a1/submit': theirs,
    });
    await answered();
    await dialog();
  }, 10_000);
});

describe('left inside the application with an answer that was not sent, and opened again once the attempt is over', () => {
  const closed = () => json(attempt({ ...timing(0), state: 'closed', resultId: 'r1' }));

  async function left(routes: Record<string, Handler>) {
    let over = false;
    const fake = server({
      [`PUT ${SAVE}`]: offline,
      'GET /api/attempts/a1': () => (over ? closed() : json(attempt())),
      ...routes,
    });
    await answered();
    await act(async () => void (await goTo('/quizzes/quiz9')));
    over = true;
    return fake;
  }

  it('the page says which answer was not counted, once, and then offers the start', async () => {
    await left({});
    // It sends no more, and says it no second time.
    const retire = vi.spyOn(leftPages.get('a1')!, 'retire');
    await act(async () => void (await goTo(PATH)));
    expect(await screen.findByText(t('player.lost.title'))).toBeTruthy();
    expect(screen.getByText(named())).toBeTruthy();
    expect(screen.getByText(t('player.lost.closed'))).toBeTruthy();
    expect(leftPages.size).toBe(0);
    expect(retire).toHaveBeenCalledTimes(1);
    await act(async () => void (await goTo('/quizzes/quiz9')));
    await act(async () => void (await goTo(PATH)));
    await screen.findByRole('button', { name: i18n.t('quizzes:detail.start.button') });
    expect(screen.queryByText(named())).toBeNull();
  });

  it('also when a new attempt was asked for: it is not started over the message', async () => {
    const fake = await left({});
    await act(async () => void (await goTo(PATH, { state: START_STATE })));
    expect(await screen.findByText(named())).toBeTruthy();
    expect(fake.callsTo('POST', '/api/attempts')).toHaveLength(1);
  });

  it('an answer that did arrive is not named', async () => {
    const answer = { type: 'SINGLE_CHOICE', itemId: 'a1' } as const;
    await left({
      'GET /api/attempts/a1': () =>
        json(attempt({ state: 'closed', resultId: 'r1', savedAnswers: [{ questionId: 'q1', savedSeq: 1, answer }] })),
    });
    await act(async () => void (await goTo(PATH)));
    await vi.waitFor(() => expect(leftPages.size).toBe(0));
    expect(screen.queryByText(t('player.lost.title'))).toBeNull();
  });

  it('the attempt ends on the question whether to continue: "Pokračovat" says which answer was not counted', async () => {
    const running = { attemptId: 'a1', answeredCount: 0, questionCount: 6, ...timing(900) };
    let back = false;
    await left({
      'GET /api/attempts': () =>
        json({ quizId: 'quiz1', attemptsUsed: 1, maxAttempts: null, running: back ? running : null }),
    });
    back = true;
    await act(async () => void (await goTo(PATH)));
    fireEvent.click(await screen.findByRole('button', { name: t('player.resume.continue') }));
    expect(await screen.findByText(named())).toBeTruthy();
    expect(leftPages.size).toBe(0);
  });

  describe.each([
    ['without storage', () => null],
    ['with storage', () => memoryStore()],
  ])('%s: left before the reading that finds it closed has come', (_which, storage) => {
    /** Leaves while the attempt is read, lets the reading end, and comes back. */
    async function leftAgain(running: boolean) {
      const store = storage();
      vi.spyOn(queueBackend, 'open').mockReturnValue(store);
      let back = false;
      const held: (() => void)[] = [];
      const summary = { attemptId: 'a1', answeredCount: 0, questionCount: 6, ...timing(900) };
      await left({
        'GET /api/attempts': () =>
          json({ quizId: 'quiz1', attemptsUsed: 1, maxAttempts: null, running: back && running ? summary : null }),
        'GET /api/attempts/a1': () => new Promise((resolve) => held.push(() => resolve(closed()))),
      });
      if (store) {
        // Only the record holds it: the browser was closed meanwhile.
        await vi.waitFor(() => expect(store.records.size).toBe(1));
        leftPages.get('a1')!.retire();
        leftPages.clear();
      }
      back = true;
      await act(async () => void (await goTo(PATH)));
      if (running) fireEvent.click(await screen.findByRole('button', { name: t('player.resume.continue') }));
      await vi.waitFor(() => expect(held.length).toBeGreaterThan(0));
      await act(async () => void (await goTo('/quizzes/quiz9')));
      back = false;
      const release = async () => act(async () => held.splice(0).forEach((answer) => answer()));
      await release();
      await act(async () => void (await goTo(PATH)));
      // Nothing to read when the earlier visit has used it up.
      await vi.waitFor(() => expect(held.length).toBeGreaterThan(0)).catch(() => undefined);
      await release();
    }

    it.each([
      ['on the question whether to continue', true],
      ['while the page loads', false],
    ])('%s: the next visit names the answer', async (_when, running) => {
      await leftAgain(running);
      expect(await screen.findByText(named())).toBeTruthy();
    });
  });

  it('another quiz asks nothing about it and says nothing', async () => {
    const fake = await left({ 'GET /api/quizzes/quiz2/summary': () => json({ ...quiz, id: 'quiz2' }) });
    const reads = fake.callsTo('GET', '/api/attempts/a1').length;
    await act(async () => void (await goTo('/quizzes/quiz2/attempt')));
    await screen.findByRole('button', { name: i18n.t('quizzes:detail.start.button') });
    expect(fake.callsTo('GET', '/api/attempts/a1')).toHaveLength(reads);
    expect(leftPages.has('a1')).toBe(true);
  });

  it('an attempt that still runs by its own reading has lost nothing: the page that was left goes on', async () => {
    await left({ 'GET /api/attempts/a1': () => json(attempt()) });
    await act(async () => void (await goTo(PATH)));
    await screen.findByRole('button', { name: i18n.t('quizzes:detail.start.button') });
    expect(screen.queryByText(named())).toBeNull();
    expect(leftPages.has('a1')).toBe(true);
  });
});

it('back online a waiting answer goes at once, not with the next try', async () => {
  let online = false;
  const fake = server({
    [`PUT ${SAVE}`]: ({ body }) =>
      online
        ? json({ ...timing(900), questionId: 'q1', savedSeq: (body as AnswerSave).clientSeq, stored: true })
        : problem(503, 'SERVICE_UNAVAILABLE'),
  });
  await answered();
  await screen.findByText(t('player.offline.title'));
  const before = fake.callsTo('PUT', SAVE).length;
  online = true;
  await act(async () => void window.dispatchEvent(new Event('online')));
  expect(fake.callsTo('PUT', SAVE)).toHaveLength(before + 1);
});
