// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { onlineManager, QueryClient } from '@tanstack/react-query';
import { queryDefaults } from '@mish/api-client';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, testQueryClient } from '../render';

let i18n: I18n;
const quiz = {
  id: 'q1',
  name: 'Kosti stehna',
  description: '<i>Popis</i> kvízu',
  state: 'published',
  ownerId: 'alice-sub',
  chapterId: 'c1',
  chapterName: 'Dolní končetina',
  timeLimit: 20,
  maxAttempts: 3,
  questionCount: 6,
  maxScore: 15,
  showCorrectAnswers: true,
  hasTextureQuestion: false,
  version: 4,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = { type: 'about:blank', title: 'x', status: 404, code: 'NOT_FOUND' };
let attempts: unknown = { quizId: 'q1', attemptsUsed: 1, maxAttempts: 3, running: null };
let results: unknown = { total: 0, page: 0, elements: [] };
const serveQuiz = async (input: RequestInfo | URL) => {
  const { pathname } = new URL(String(input), 'https://app');
  if (pathname === '/api/quizzes/q1/summary') return json(quiz);
  if (pathname === '/api/attempts') return json(attempts);
  if (pathname === '/api/results') return json(results);
  return json(problem, 404);
};
const fetchSpy = vi.fn(serveQuiz);
const paths = () => fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app').pathname);

beforeAll(async () => {
  i18n = await loadI18n();
  await import('../../src/detail/QuizDetail');
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockImplementation(serveQuiz);
  fetchSpy.mockClear();
  onlineManager.setOnline(true);
});
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quizzes:${key}`, options);

describe('quiz detail for a student (#40)', () => {
  it('says the limit of a running attempt as the attempt’s, not as hers', async () => {
    const before = attempts;
    onTestFinished(() => void (attempts = before));
    const running = { attemptId: 'a1', answeredCount: 0, questionCount: 6, timeLimit: 30, remainingSeconds: 1000 };
    attempts = { quizId: 'q1', attemptsUsed: 1, running };
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(t('detail.facts.attemptTime', { minutes: 30 }))).toBeTruthy();
    expect(screen.queryByText(t('detail.facts.ownTime', { minutes: 30 }))).toBeNull();
  });

  it.each([
    [30, 'detail.facts.ownTime', 'detail.start.hint'],
    [0, 'detail.facts.ownNoTime', null],
  ])('QZ-095: says her own time (%i minutes) instead of the quiz limit', async (own, fact, hint) => {
    const before = attempts;
    onTestFinished(() => void (attempts = before));
    attempts = { quizId: 'q1', attemptsUsed: 0, running: null, ownTimeLimit: own };
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(t(fact, { minutes: own }))).toBeTruthy();
    expect(screen.queryByText(t('detail.facts.time', { minutes: 20 }))).toBeNull();
    if (hint) expect(screen.getByText(t(hint, { minutes: own }))).toBeTruthy();
    else expect(screen.queryByText(t('detail.start.hint', { minutes: 20 }))).toBeNull();
  });

  it('shows the parameters, the used attempts, the correct-answers setting and Spustit kvíz to the player', async () => {
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeTruthy();
    // Plain text, never markup.
    expect(screen.getByText('<i>Popis</i> kvízu')).toBeTruthy();
    expect(await screen.findByText(t('detail.facts.time', { minutes: 20 }))).toBeTruthy();
    expect(await screen.findByText(new RegExp(t('detail.facts.attemptsUsed', { used: 1 })))).toBeTruthy();
    const facts = screen.getByText(t('detail.facts.time', { minutes: 20 })).closest('ul')!;
    expect([...facts.querySelectorAll('li')].map((li) => li.textContent?.replaceAll('\u00a0', ' '))).toEqual([
      t('detail.facts.questions', { count: 6 }),
      t('detail.facts.points', { count: 15 }),
      t('detail.facts.time', { minutes: 20 }),
      `${t('detail.params.attemptsMax', { max: 3 })} (${t('detail.facts.attemptsUsed', { used: 1 })})`,
      `${t('detail.params.pass')} ${t('detail.params.passValue', { percent: '60 %' })}`,
    ]);
    // Dates of the quiz are for staff.
    expect(screen.queryByText(t('detail.params.created'))).toBeNull();
    const dt = screen.getByText(t('detail.params.showCorrect'));
    expect(dt.nextElementSibling?.textContent).toBe(t('detail.params.yes'));
    const start = await screen.findByRole('link', { name: t('detail.start.button') });
    expect(start.getAttribute('href')).toBe('/quizzes/q1/attempt');
    expect(screen.getByRole('link', { name: 'Dolní končetina' }).getAttribute('href')).toBe('/chapters/c1');
    expect(await screen.findByText(t('detail.last.none'))).toBeTruthy();
    // The student never asks for the quiz with its questions (getQuiz is for teachers).
    expect(paths()).not.toContain('/api/quizzes/q1');
    // No teacher actions.
    expect(screen.queryByRole('button', { name: t('detail.teacher.publish') })).toBeNull();
    expect(screen.queryByRole('link', { name: t('detail.teacher.edit') })).toBeNull();
  });

  it('Spustit kvíz comes after the description and the facts, before the parameters (#670)', async () => {
    render(remote(i18n, '/quizzes/q1'));
    const start = await screen.findByRole('link', { name: t('detail.start.button') });
    const follows = (a: Node, b: Node) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(follows(screen.getByText('<i>Popis</i> kvízu'), start)).toBeTruthy();
    expect(follows(screen.getByText(t('detail.facts.time', { minutes: 20 })), start)).toBeTruthy();
    expect(follows(start, screen.getByText(t('detail.params.showCorrect')))).toBeTruthy();
    // #1000: the limit to pass is said before the start.
    expect(
      follows(screen.getByText(new RegExp(t('detail.params.passValue', { percent: '60 %' }))), start),
    ).toBeTruthy();
  });

  /** Holds back `GET /api/attempts` until `answer`; `state.current` is what a later read gets. */
  function heldAttempts() {
    let release!: (r: Response) => void;
    const first = new Promise<Response>((resolve) => (release = resolve));
    let next: Promise<Response> | undefined = first;
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'https://app');
      if (pathname !== '/api/attempts') return serveQuiz(input);
      return next ?? new Promise<Response>(() => undefined);
    });
    return {
      answer: (r: Response) => {
        next = undefined;
        release(r);
      },
    };
  }
  const running = { attemptId: 'a1', answeredCount: 4, questionCount: 6 };

  it.each([
    ['none running', { quizId: 'q1', attemptsUsed: 1, running: null }, 'detail.start.button'],
    ['one running', { quizId: 'q1', attemptsUsed: 1, running }, 'detail.start.resume'],
    ['all used', { quizId: 'q1', attemptsUsed: 3, running: null }, 'detail.start.limitReached'],
  ])(
    'what follows the start waits for the attempts, so that nothing shown moves (#670): %s',
    async (_, state, shown) => {
      const held = heldAttempts();
      render(remote(i18n, '/quizzes/q1'));
      expect(await screen.findByText('<i>Popis</i> kvízu')).toBeTruthy();
      expect(screen.getByText(t('common.loading')).getAttribute('role')).toBe('status');
      expect(screen.queryByText(t('detail.params.showCorrect'))).toBeNull();
      // What is needed before starting is there at once.
      expect(screen.getByText(t('detail.facts.time', { minutes: 20 }))).toBeTruthy();
      expect(screen.queryByRole('heading', { name: t('detail.last.title') })).toBeNull();
      // Nothing of any shape of the start is guessed, also not unseen.
      expect(screen.queryByText(t('detail.start.button'))).toBeNull();
      held.answer(json(state));
      expect(await screen.findByText(t(shown))).toBeTruthy();
      expect(screen.getByText(t('detail.params.showCorrect'))).toBeTruthy();
      expect(screen.getByRole('heading', { name: t('detail.last.title') })).toBeTruthy();
    },
  );

  it('a failed read of the attempts shows the parameters, and a later read does not take them away', async () => {
    const held = heldAttempts();
    const client = testQueryClient();
    render(remote(i18n, '/quizzes/q1', client));
    await screen.findByText('<i>Popis</i> kvízu');
    held.answer(json({ ...problem, status: 503, code: 'SERVICE_UNAVAILABLE' }, 503));
    expect(await screen.findByText(t('detail.attemptsState.error'))).toBeTruthy();
    const dt = screen.getByText(t('detail.params.showCorrect'));
    // Read again and not answered: what is on the page stays as it is.
    await act(async () => {
      void client.refetchQueries();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByText(t('detail.params.showCorrect'))).toBe(dt);
    expect(screen.getByText(t('detail.attemptsState.error'))).toBeTruthy();
  });

  it('a running attempt offers Pokračovat with its progress', async () => {
    attempts = {
      quizId: 'q1',
      attemptsUsed: 1,
      running: { attemptId: 'a1', answeredCount: 4, questionCount: 6 },
    };
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('link', { name: t('detail.start.resume') })).toBeTruthy();
    expect(screen.getByText(t('detail.start.resumeInfo', { answered: 4, total: 6 }))).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
  });

  it('#1058: a running attempt with a limit shows the time left; without a limit none', async () => {
    const running = { attemptId: 'a1', answeredCount: 4, questionCount: 6 };
    attempts = { quizId: 'q1', attemptsUsed: 1, running: { ...running, remainingSeconds: 247 } };
    render(remote(i18n, '/quizzes/q1'));
    await screen.findByRole('link', { name: t('detail.start.resume') });
    const left = i18n.t('quiz-player:player.resume.time', { time: '4:07' });
    expect(await screen.findByText(left)).toBeTruthy();
    cleanup();
    attempts = { quizId: 'q1', attemptsUsed: 1, running: { ...running, remainingSeconds: null } };
    render(remote(i18n, '/quizzes/q1'));
    await screen.findByRole('link', { name: t('detail.start.resume') });
    expect(
      screen.queryByText(new RegExp(i18n.t('quiz-player:player.resume.time', { time: '' }).slice(0, 10))),
    ).toBeNull();
  });

  it('#1021: while an attempt goes on, says its limit, and that new attempts have another', async () => {
    attempts = {
      quizId: 'q1',
      attemptsUsed: 1,
      running: { attemptId: 'a1', answeredCount: 4, questionCount: 6, passPercent: 60 },
    };
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) =>
      new URL(String(input), 'https://app').pathname === '/api/quizzes/q1/summary'
        ? json({ ...quiz, passPercent: 90 })
        : serveQuiz(input),
    );
    render(remote(i18n, '/quizzes/q1'));
    await screen.findByRole('link', { name: t('detail.start.resume') });
    const pass = screen.getByText(new RegExp(t('detail.params.passValue', { percent: '60 %' })));
    expect(pass.textContent.replaceAll('\u00a0', ' ')).toContain(t('detail.params.passNext', { percent: '90 %' }));
  });

  it('all attempts used: no start, and the last result with a link', async () => {
    attempts = { quizId: 'q1', attemptsUsed: 3, maxAttempts: 3, running: null };
    results = {
      total: 1,
      page: 0,
      elements: [
        {
          id: 'r1',
          quizId: 'q1',
          totalScore: 199,
          maxScore: 250,
          percentage: 79.6,
          passPercent: 80,
          completion: 'expired',
        },
      ],
    };
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) =>
      new URL(String(input), 'https://app').pathname === '/api/quizzes/q1/summary'
        ? json({ ...quiz, passPercent: 80 })
        : serveQuiz(input),
    );
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(t('detail.start.limitReached'))).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
    const link = await screen.findByRole('link', { name: t('detail.last.link') });
    expect(link.getAttribute('href')).toBe('/quizzes/results/r1');
    expect(screen.getByText(new RegExp(t('detail.last.expired')))).toBeTruthy();
    expect(screen.getByText(new RegExp(t('detail.params.passValue', { percent: '80 %' })))).toBeTruthy();
    expect(screen.getByText(t('detail.last.score', { score: 199, max: 250, percent: '79 %' }))).toBeTruthy();
  });

  it('a draft or a deleted quiz (404 for a student, D7) is the page of content that cannot be opened', async () => {
    fetchSpy.mockImplementationOnce(async () => json(problem, 404));
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
    expect(screen.getByText(`${i18n.t('common:unavailable.text')} ${i18n.t('common:unavailable.code')}`)).toBeTruthy();
    expect(screen.getByRole('link', { name: t('detail.backToList') }).getAttribute('href')).toBe('/quizzes');
  });
});

describe('the attempts that are slow, failing or remembered (#670)', () => {
  const none = { quizId: 'q1', attemptsUsed: 1, running: null };
  const running = { quizId: 'q1', attemptsUsed: 1, running: { attemptId: 'a1', answeredCount: 4, questionCount: 6 } };
  const sleep = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const unavailable = () => json({ ...problem, status: 503, code: 'SERVICE_UNAVAILABLE' }, 503);
  const answering = (attemptsAnswer: () => Response | Promise<Response>) =>
    fetchSpy.mockImplementation(async (input) =>
      new URL(String(input), 'https://app').pathname === '/api/attempts' ? attemptsAnswer() : serveQuiz(input),
    );
  const hanging = () => new Promise<Response>(() => undefined);
  const parameters = () => screen.queryByText(t('detail.params.showCorrect'));
  /** The parameters are shown, and the start is neither offered nor said to have failed: it is still loading. */
  const startStillLoading = () => {
    expect(parameters()).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
    expect(screen.queryByText(t('detail.attemptsState.error'))).toBeNull();
    const about = screen.getByRole('region', { name: t('detail.about') });
    expect(within(about).getByText(t('common.loading'))).toBeTruthy();
  };

  it('after the first failure the parameters do not wait for the retries', async () => {
    answering(unavailable);
    const client = new QueryClient({
      defaultOptions: { ...queryDefaults, queries: { ...queryDefaults.queries, retryDelay: 60_000 } },
    });
    render(remote(i18n, '/quizzes/q1', client));
    await screen.findByText(t('detail.params.showCorrect'));
    startStillLoading();
    client.clear();
  });

  it('offline: the parameters do not wait for the connection', async () => {
    attempts = none;
    fetchSpy.mockImplementation(async (input) => {
      // Gone between the quiz and its attempts.
      if (new URL(String(input), 'https://app').pathname === '/api/quizzes/q1/summary') onlineManager.setOnline(false);
      return serveQuiz(input);
    });
    render(remote(i18n, '/quizzes/q1'));
    await screen.findByText(t('detail.params.showCorrect'));
    startStillLoading();
    await act(async () => onlineManager.setOnline(true));
    expect(await screen.findByRole('link', { name: t('detail.start.button') })).toBeTruthy();
  });

  it('a hanging read holds the parameters for about two seconds, no longer', async () => {
    answering(hanging);
    render(remote(i18n, '/quizzes/q1'));
    await screen.findByText('<i>Popis</i> kvízu');
    await sleep(1000);
    expect(parameters()).toBeNull();
    await screen.findByText(t('detail.params.showCorrect'), {}, { timeout: 2000 });
    startStillLoading();
  });

  it('on a return, what was read before is not offered until it is read again', async () => {
    attempts = none;
    const client = testQueryClient();
    const first = render(remote(i18n, '/quizzes/q1', client));
    await screen.findByRole('link', { name: t('detail.start.button') });
    first.unmount();
    let answer!: (r: Response) => void;
    answering(() => new Promise<Response>((resolve) => (answer = resolve)));
    render(remote(i18n, '/quizzes/q1', client));
    await screen.findByText('<i>Popis</i> kvízu');
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
    expect(parameters()).toBeNull();
    await act(async () => answer(json(running)));
    expect(await screen.findByRole('link', { name: t('detail.start.resume') })).toBeTruthy();
  });

  it('on a return offline, the start stays loading rather than showing what was read before', async () => {
    attempts = none;
    const client = testQueryClient();
    const first = render(remote(i18n, '/quizzes/q1', client));
    await screen.findByRole('link', { name: t('detail.start.button') });
    first.unmount();
    onlineManager.setOnline(false);
    render(remote(i18n, '/quizzes/q1', client));
    await screen.findByText(t('detail.params.showCorrect'));
    startStillLoading();
  });

  it('on a return after a failed read, the start is loading, not failed', async () => {
    answering(unavailable);
    const client = testQueryClient();
    const first = render(remote(i18n, '/quizzes/q1', client));
    await screen.findByText(t('detail.attemptsState.error'));
    first.unmount();
    let answer!: (r: Response) => void;
    answering(() => new Promise<Response>((resolve) => (answer = resolve)));
    render(remote(i18n, '/quizzes/q1', client));
    await screen.findByText('<i>Popis</i> kvízu');
    expect(screen.queryByText(t('detail.attemptsState.error'))).toBeNull();
    expect(screen.getByText(t('common.loading'))).toBeTruthy();
    await act(async () => answer(unavailable()));
    expect(await screen.findByText(t('detail.attemptsState.error'))).toBeTruthy();
  });
});

describe('#638: a quiz once said to be gone stays gone until a read succeeds', () => {
  const usual = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(usual));
  const open = async () => {
    const client = testQueryClient();
    render(remote(i18n, '/quizzes/q1', client));
    await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' });
    const read = () =>
      act(async () => {
        await client.refetchQueries();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    const answer = async (status: number) => {
      fetchSpy.mockImplementation(async (input) => {
        const { pathname } = new URL(String(input), 'https://app');
        if (pathname === '/api/quizzes/q1/summary')
          return status === 200 ? json(quiz) : json({ ...problem, status }, status);
        return usual(input);
      });
      await read();
    };
    return { answer, read };
  };

  it.each([403, 404])(
    '%s, then an outage: nothing of it comes back; a later successful read shows it',
    async (status) => {
      const { answer, read } = await open();
      await answer(status);
      expect(screen.queryByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeNull();
      await answer(503);
      await read();
      expect(screen.queryByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeNull();
      await answer(200);
      expect(screen.queryByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeTruthy();
    },
  );

  it('an unlimited quiz with a running attempt says it once, at the start', async () => {
    const running = { quizId: 'q1', attemptsUsed: 1, running: { attemptId: 'a1', answeredCount: 4, questionCount: 6 } };
    fetchSpy.mockImplementation(async (input) => {
      const { pathname } = new URL(String(input), 'https://app');
      if (pathname === '/api/quizzes/q1/summary') return json({ ...quiz, maxAttempts: null });
      return pathname === '/api/attempts' ? json({ ...running, maxAttempts: null }) : serveQuiz(input);
    });
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('link', { name: t('detail.start.resume') })).toBeTruthy();
    expect(screen.getByText(t('detail.facts.attemptsUnlimited'))).toBeTruthy();
    expect(screen.queryByText(new RegExp(t('detail.facts.attemptsUsed', { used: 1 })))).toBeNull();
  });
});

describe('the date of a quiz (#1058, QZ-093)', () => {
  const serveDue = (due: Record<string, unknown>) =>
    fetchSpy.mockImplementation(async (input) =>
      new URL(String(input), 'https://app').pathname === '/api/quizzes/q1/summary'
        ? json({ ...quiz, dueAt: '2027-01-15T22:59:00.000Z', ...due })
        : serveQuiz(input),
    );
  const note = (key: string) => {
    const [before, after] = t(`due.${key}`, { date: '\u0000' }).split('\u0000');
    return (_: string, element: Element | null) =>
      element?.tagName === 'P' && element.textContent!.startsWith(before!) && element.textContent!.endsWith(after!);
  };

  it.each([
    ['before', { pastDue: false, closeAfterDue: false }, true],
    ['beforeClosing', { pastDue: false, closeAfterDue: true }, true],
    ['after', { pastDue: true, closeAfterDue: false }, true],
    ['afterClosing', { pastDue: true, closeAfterDue: true }, false],
  ])('says %s and offers a start only where one is possible', async (key, due, startable) => {
    serveDue(due);
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(note(key))).toBeTruthy();
    expect(await screen.findByText(new RegExp(t('detail.facts.attemptsUsed', { used: 1 })))).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') }) !== null).toBe(startable);
  });

  it('keeps the way back into a started attempt of a closed quiz', async () => {
    serveDue({ pastDue: true, closeAfterDue: true });
    attempts = {
      quizId: 'q1',
      attemptsUsed: 1,
      maxAttempts: 3,
      running: { attemptId: 'a1', answeredCount: 1, questionCount: 6, remainingSeconds: null },
    };
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('link', { name: t('detail.start.resume') })).toBeTruthy();
    // Only who has such an attempt reads that it can be finished.
    expect(screen.getByText(note('afterClosingRunning'))).toBeTruthy();
    expect(screen.queryByText(note('afterClosing'))).toBeNull();
    attempts = { quizId: 'q1', attemptsUsed: 1, maxAttempts: 3, running: null };
  });
});
