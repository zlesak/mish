// @vitest-environment jsdom
// The session ends during an attempt and the user closes the re-login dialog: the player's own requests leave it closed.
// Its own file: each test signs a page's auth client in anew and ends it.
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAuthClient } from '@mish/auth';
import type { AnswerSave, AttemptSubmit } from '@mish/api-client/assessment';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, started } from '../render';
import { memoryStore, queueBackend, queueKey, type QueueRecord } from '../../src/player/localQueue';
import { Submission } from '../../src/player/submission';
import { attempt, fakeApi, json, problem, result, timing, type FakeCall, type Handler } from './fakeApi';

await import('../../src/player/EndingDialog');

beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => undefined));
afterEach(() => {
  cleanup();
  Submission.dropAll();
  vi.restoreAllMocks();
});

const DISMISSED = { status: 'expired', dismissed: true };
const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** A signed-in student whose session can only end: the refresh is refused. */
async function signedIn() {
  const i18n = await loadI18n();
  const auth = fakeAuth(tokensFor('bart-sub', ['student'], 'Bart'));
  await auth.restore();
  auth.port.refresh.mockRejectedValue(
    Object.assign(new Error('invalid_grant'), { name: 'ErrorResponse', error: 'invalid_grant' }),
  );
  return { i18n, client: getAuthClient(), t: (key: string) => i18n.t(`quiz-player:${key}`) };
}

function api(routes: Record<string, Handler>) {
  const fake = fakeApi({
    'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: 0, maxAttempts: null, running: null }),
    'POST /api/attempts': () => json(attempt(), 201),
    'GET /api/attempts/a1': () => json(attempt()),
    ...routes,
  });
  vi.stubGlobal('fetch', fake.api);
  return fake;
}

const q1 = () => screen.getByRole('group', { name: /Která kost je nejdelší/ });
const saved = (call: FakeCall) =>
  json({ ...timing(900), questionId: 'q1', savedSeq: (call.body as AnswerSave).clientSeq });
const refused = () => problem(401, 'UNAUTHENTICATED');

describe('the session ends while the quiz is filled in', () => {
  it('a closed re-login dialog stays closed, the page says why answers wait, and they go out after signing in', async () => {
    const { i18n, client, t } = await signedIn();
    let ended = true;
    const untimed = attempt({ ...timing(null), timeLimit: undefined });
    const fake = api({
      'POST /api/attempts': () => json(untimed, 201),
      'GET /api/attempts/a1': () => json(untimed),
      'PUT /api/attempts/a1/answers/q1': (call) => (ended ? refused() : saved(call)),
    });
    const user = userEvent.setup();
    render(started(i18n, '/quizzes/quiz1/attempt'));
    await screen.findByText('Která kost je nejdelší?');
    // Under the shell's guard, which says so in the page.
    expect(document.querySelector('[data-require-role]')).not.toBeNull();
    const puts = () => fake.callsTo('PUT', '/api/attempts/a1/answers/q1');

    await user.click(within(q1()).getByRole('radio', { name: 'Tibia' }));
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'), { timeout: 5000 });
    act(() => client.dismissReauthentication());
    const sent = puts().length;
    const reads = fake.callsTo('GET', '/api/attempts/a1').length;

    // The retry comes after a second; a changed answer and a return to the window ask nothing either.
    await wait(1500);
    await user.click(within(q1()).getAllByRole('radio')[0]!);
    act(() => void window.dispatchEvent(new Event('focus')));
    await wait(50);
    expect(client.getState()).toMatchObject(DISMISSED);
    expect(puts()).toHaveLength(sent);
    expect(fake.callsTo('GET', '/api/attempts/a1')).toHaveLength(reads);
    expect(screen.getByText(t('player.signedOut.title'))).toBeTruthy();
    expect(screen.queryByText(t('player.offline.title'))).toBeNull();
    // No time limit, so nothing about its end.
    expect(document.body.textContent).not.toContain(t('player.signedOut.late'));

    // By now the next try is some seconds away (the delays double): signing in sends at once.
    await wait(3200);
    ended = false;
    await act(async () => void (await client.reauthenticate()));
    await vi.waitFor(() => expect(puts().length).toBeGreaterThan(sent), { timeout: 500 });
  }, 15_000);

  /** The time of a 3 s attempt runs out with the dialog closed; `late` is what the server says after signing in. */
  async function timeRunsOut(late: (call: FakeCall) => Response) {
    const { i18n, client, t } = await signedIn();
    let ended = true;
    const short = () => json(attempt(timing(4)), 201);
    const fake = api({
      'POST /api/attempts': short,
      'GET /api/attempts/a1': () => json(attempt(timing(4))),
      'PUT /api/attempts/a1/answers/q1': refused,
      'POST /api/attempts/a1/submit': (call) => (ended ? refused() : late(call)),
    });
    const user = userEvent.setup();
    render(started(i18n, '/quizzes/quiz1/attempt'));
    await screen.findByText('Která kost je nejdelší?');
    await user.click(within(q1()).getByRole('radio', { name: 'Tibia' }));
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'), { timeout: 2000 });
    act(() => client.dismissReauthentication());
    // The end of the time: the hand-in asks once.
    await vi.waitFor(() => expect(client.getState()).toEqual({ status: 'expired', user: expect.anything() }), {
      timeout: 5000,
    });
    act(() => client.dismissReauthentication());
    const submits = () => fake.callsTo('POST', '/api/attempts/a1/submit');
    const before = submits().length;
    await wait(3500);
    expect(client.getState()).toMatchObject(DISMISSED);
    expect(submits()).toHaveLength(before);
    // One banner says why nothing goes out, and nothing about an end that is still to come.
    expect(screen.getAllByText(t('player.signedOut.title'))).toHaveLength(1);
    expect(screen.queryByText(t('player.timer.warningTitle'))).toBeNull();
    expect(document.body.textContent).toContain(t('player.signedOut.submit'));
    expect(document.body.textContent).toContain(t('player.signedOut.late'));
    expect(document.body.textContent).not.toContain(t('player.submit.retrying'));
    ended = false;
    await act(async () => void (await client.reauthenticate()));
    await vi.waitFor(() => expect(submits().length).toBe(before + 1), { timeout: 500 });
    expect((submits().at(-1)!.body as AttemptSubmit).answers).toMatchObject([{ questionId: 'q1' }]);
    return { t };
  }

  it('time runs out: the dialog comes back once, and the hand-in goes at once after signing in', async () => {
    await timeRunsOut(() => json(result(), 201));
  }, 20_000);

  it('signed in after the server closed the attempt: the answer that did not count is named', async () => {
    const closed = { ...result({ completion: 'expired' }), notCounted: ['q1'] };
    const { t } = await timeRunsOut(() =>
      json({ ...closed, items: closed.items.map((i) => (i.questionId === 'q1' ? { ...i, answer: null } : i)) }),
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(t('player.lost.closed'));
    expect(within(dialog).getByTestId('uncounted').textContent).toContain('1');
  }, 20_000);
});

describe('the session ends before "Odeslat kvíz"', () => {
  it('one close of the dialog holds, the page says to press again, and only that press hands in', async () => {
    const { i18n, client, t } = await signedIn();
    let ended = false;
    const untimed = attempt({ ...timing(null), timeLimit: undefined });
    const fake = api({
      'POST /api/attempts': () => json(untimed, 201),
      'GET /api/attempts/a1': () => (ended ? refused() : json(untimed)),
      'GET /api/x': () => (ended ? refused() : json({})),
      'POST /api/attempts/a1/submit': () => (ended ? refused() : json(result(), 201)),
    });
    const user = userEvent.setup();
    render(started(i18n, '/quizzes/quiz1/attempt'));
    await screen.findByText('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    ended = true;
    void client.authFetch('/api/x');
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'), { timeout: 5000 });
    act(() => client.dismissReauthentication());
    const submits = () => fake.callsTo('POST', '/api/attempts/a1/submit');

    await user.click(screen.getByRole('button', { name: t('player.submit.confirm') }));
    await vi.waitFor(() => expect(client.getState()).toEqual({ status: 'expired', user: expect.anything() }));
    act(() => client.dismissReauthentication());
    await wait(200);
    expect(client.getState()).toMatchObject(DISMISSED);
    expect(submits()).toHaveLength(0);
    expect(screen.getByText(t('player.submit.signedOutTitle'))).toBeTruthy();
    expect(screen.getByText(t('player.submit.signedOutText'))).toBeTruthy();
    expect(document.body.textContent).not.toContain(t('player.submit.failedText'));

    ended = false;
    await act(async () => void (await client.reauthenticate()));
    await wait(200);
    expect(submits()).toHaveLength(0);
    // Signed in by now: only the press is left to say.
    expect(screen.getByText(t('player.submit.signedInAgainText'))).toBeTruthy();
    expect(screen.queryByText(t('player.submit.signedOutText'))).toBeNull();
    await user.click(document.getElementById('quiz-submit-again')!);
    await vi.waitFor(() => expect(submits()).toHaveLength(1));
  }, 15_000);

  it('a hand-in the server may hold is not said to be missing after a session that ended', async () => {
    const { i18n, client, t } = await signedIn();
    let ended = false;
    const untimed = attempt({ ...timing(null), timeLimit: undefined });
    let answered = false;
    const fake = api({
      'POST /api/attempts': () => json(untimed, 201),
      'GET /api/attempts/a1': () => (ended ? refused() : json(untimed)),
      'POST /api/attempts/a1/submit': () => {
        if (ended) return refused();
        answered = true;
        throw new TypeError('Failed to fetch');
      },
    });
    const user = userEvent.setup();
    render(started(i18n, '/quizzes/quiz1/attempt'));
    await screen.findByText('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(screen.getByRole('button', { name: t('player.submit.confirm') }));
    await screen.findByText(t('player.left.submitUnknown'));
    expect(answered).toBe(true);

    ended = true;
    await user.click(document.getElementById('quiz-submit-again')!);
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'));
    // Longer than the read before a hand-in waits: the submission goes, and ends with the dialog.
    await wait(3200);
    act(() => client.dismissReauthentication());
    await wait(200);
    expect(screen.getByText(t('player.left.submitUnknown'))).toBeTruthy();
    expect(screen.queryByText(t('player.submit.signedOutTitle'))).toBeNull();
    expect(fake.callsTo('POST', '/api/attempts/a1/submit').length).toBeGreaterThan(0);
    const over = i18n.t('errors:UNAUTHENTICATED');
    expect(document.body.textContent).toContain(over);
    // Signed in again, the session did not end any more.
    ended = false;
    await act(async () => void (await client.reauthenticate()));
    await wait(100);
    expect(screen.getByText(t('player.left.submitUnknown'))).toBeTruthy();
    expect(document.body.textContent).toContain(t('player.submit.unknownText'));
    expect(document.body.textContent).not.toContain(over);
  }, 15_000);
});

const record = (): QueueRecord => ({
  key: queueKey('bart-sub', 'a1', 'tab-0'),
  userId: 'bart-sub',
  attemptId: 'a1',
  tabId: 'tab-0',
  quizId: 'quiz1',
  deadline: null,
  skewMs: 0,
  updatedAt: Date.now(),
  entries: { q1: { seq: 1, answer: { type: 'SINGLE_CHOICE', itemId: 'a1' } } },
});

describe('the session ends on "Pokračovat v kvízu?"', () => {
  it('the closed dialog stays closed, and a waiting answer goes out after signing in', async () => {
    const { i18n, client } = await signedIn();
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const running = { ...attempt(), questionCount: 8, answeredCount: 0 };
    let ended = false;
    const fake = api({
      'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: 1, maxAttempts: null, running }),
      'PUT /api/attempts/a1/answers/q1': saved,
      'GET /api/x': () => (ended ? refused() : json({})),
    });
    render(remote(i18n, '/quizzes/quiz1/attempt'));
    await screen.findByRole('heading', { level: 2, name: i18n.t('quiz-player:player.resume.title') });
    await wait(50);
    await store.put(record());
    ended = true;
    void client.authFetch('/api/x');
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'));
    act(() => client.dismissReauthentication());
    const calls = fake.calls.length;
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
    });
    await wait(100);
    expect(client.getState()).toMatchObject(DISMISSED);
    expect(fake.calls).toHaveLength(calls);
    ended = false;
    await act(async () => void (await client.reauthenticate()));
    await vi.waitFor(() => expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q1')).toHaveLength(1));
  }, 15_000);

  it('a connection that returns twice while the dialog is open does not reopen it once closed', async () => {
    const { i18n, client } = await signedIn();
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const running = { ...attempt(), questionCount: 8, answeredCount: 0 };
    const fake = api({
      'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: 1, maxAttempts: null, running }),
      'GET /api/attempts/a1': refused,
    });
    render(remote(i18n, '/quizzes/quiz1/attempt'));
    await screen.findByRole('heading', { level: 2, name: i18n.t('quiz-player:player.resume.title') });
    await wait(50);
    await store.put(record());
    act(() => void window.dispatchEvent(new Event('online')));
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'));
    act(() => void window.dispatchEvent(new Event('online')));
    const calls = fake.calls.length;
    act(() => client.dismissReauthentication());
    await wait(100);
    expect(client.getState()).toMatchObject(DISMISSED);
    expect(fake.calls).toHaveLength(calls);
  });
});
