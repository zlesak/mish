// @vitest-environment jsdom
// What a result offers to whom (#670, ASM-069, ASM-070): "Zkusit znovu" only to a student at their own result and only
// while the API says a new attempt can be started; the name of another person's result; the same texts for both.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { QuizResult } from '@mish/api-client/assessment';
import cs from '../../../../packages/i18n/locales/cs/quiz-player.json';
import en from '../../../../packages/i18n/locales/en/quiz-player.json';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, testQueryClient, warmUp } from '../render';
import { fakeApi, json, problem, result } from '../player/fakeApi';

// Who is looking. The page's auth client keeps its first person for the whole file, so the page's view of the reader is
// set here instead; the requests still carry that client's token.
const reader = vi.hoisted(() => ({ sub: 'bart-sub', roles: ['student'] as string[] }));
vi.mock('../../src/common/viewer', () => ({
  useViewer: () => ({
    status: 'signed-in',
    user: { id: reader.sub },
    isTeacher: reader.roles.includes('teacher'),
    isAdmin: reader.roles.includes('admin'),
  }),
}));

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const PATH = '/quizzes/results/r1';

interface World {
  result?: QuizResult;
  summary?: Record<string, unknown> | number;
  attempts?: Record<string, unknown> | number;
}
const summaryOf = (over: Record<string, unknown> = {}) => ({
  id: 'quiz1',
  name: 'Kosti stehna',
  state: 'published',
  maxAttempts: 3,
  ...over,
});
const stateOf = (over: Record<string, unknown> = {}) => ({
  quizId: 'quiz1',
  attemptsUsed: 1,
  maxAttempts: 3,
  running: null,
  ...over,
});

function serve({ result: body = result(), summary = summaryOf(), attempts = stateOf() }: World = {}) {
  const answer = (value: Record<string, unknown> | number) => () =>
    typeof value === 'number' ? problem(value, 'NOT_FOUND') : json(value);
  const fake = fakeApi({
    'GET /api/results/r1': () => json(body),
    'GET /api/quizzes/quiz1/summary': answer(summary),
    'GET /api/attempts': answer(attempts),
  });
  vi.stubGlobal('fetch', fake.api);
  return fake;
}

function signIn(roles: string[], sub = 'bart-sub') {
  Object.assign(reader, { roles, sub });
}
const retry = () => screen.queryByRole('link', { name: t('result.tryAgain') });
/** The page is up and nothing it asked is still on the way. */
async function settled() {
  await screen.findByRole('link', { name: t('common.backToQuiz') });
  await new Promise((resolve) => setTimeout(resolve, 50));
}

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'])).restore();
  serve();
  await warmUp(i18n, PATH);
});
afterEach(() => cleanup());

describe('"Zkusit znovu" (ASM-069)', () => {
  it('a student at their own result of a quiz that can be started again', async () => {
    signIn(['student']);
    serve();
    render(remote(i18n, PATH));
    const link = await screen.findByRole('link', { name: t('result.tryAgain') });
    expect(link.getAttribute('href')).toBe('/quizzes/quiz1/attempt');
  });

  it('#1058: not at a quiz closed by its date; a passed date that only informs still offers it', async () => {
    signIn(['student']);
    serve({ summary: summaryOf({ pastDue: true, closeAfterDue: true }) });
    render(remote(i18n, PATH));
    await settled();
    expect(retry()).toBeNull();
    cleanup();
    serve({ summary: summaryOf({ pastDue: true, closeAfterDue: false }) });
    render(remote(i18n, PATH));
    expect(await screen.findByRole('link', { name: t('result.tryAgain') })).toBeTruthy();
  });

  it('without a limit of attempts, whatever was used', async () => {
    signIn(['student']);
    serve({ summary: summaryOf({ maxAttempts: null }), attempts: stateOf({ attemptsUsed: 40 }) });
    render(remote(i18n, PATH));
    expect(await screen.findByRole('link', { name: t('result.tryAgain') })).toBeTruthy();
  });

  it.each([
    ['all attempts are used', { attempts: stateOf({ attemptsUsed: 3 }) }],
    // The limit of the quiz as it is now decides the start, not the one the last attempt was made under.
    ['the limit was lowered since', { summary: summaryOf({ maxAttempts: 1 }) }],
    ['an attempt is running already', { attempts: stateOf({ running: { attemptId: 'a2' } }) }],
    ['the quiz is a draft again', { summary: summaryOf({ state: 'draft' }) }],
    ['the quiz is deleted or not the reader’s to see', { summary: 404 }],
    ['the attempts cannot be read', { attempts: 500 }],
  ] as [string, World][])('not offered when %s', async (_, world) => {
    signIn(['student']);
    serve(world);
    render(remote(i18n, PATH));
    await settled();
    expect(retry()).toBeNull();
  });

  it.each([
    ['a teacher at their own attempt', ['student', 'teacher'], 'bart-sub', undefined],
    ['an admin at their own attempt', ['student', 'admin'], 'bart-sub', undefined],
    ['a teacher at a student’s result', ['student', 'teacher'], 'alice-sub', 'Bart'],
    ['an admin at a student’s result', ['student', 'admin'], 'carol-sub', 'Bart'],
  ] as const)('not offered to %s, and nothing is asked for it', async (_, roles, sub, userName) => {
    signIn([...roles], sub);
    const fake = serve({ result: result(userName === undefined ? {} : { userName }) });
    render(remote(i18n, PATH));
    await settled();
    expect(retry()).toBeNull();
    expect(fake.calls.map((c) => c.path)).toEqual(['/api/results/r1']);
  });

  it('a student is not offered it at a result of somebody else', async () => {
    signIn(['student'], 'lisa-sub');
    serve();
    render(remote(i18n, PATH));
    await settled();
    expect(retry()).toBeNull();
  });

  it('asks again when the result is opened: a cached state from before the last attempt offers nothing', async () => {
    signIn(['student']);
    const fake = serve({ attempts: stateOf({ attemptsUsed: 1 }) });
    const client = testQueryClient();
    const first = render(remote(i18n, PATH, client));
    await screen.findByRole('link', { name: t('result.tryAgain') });
    first.unmount();
    fake.routes['GET /api/attempts'] = () => json(stateOf({ attemptsUsed: 3 }));
    render(remote(i18n, PATH, client));
    await waitFor(() => expect(fake.callsTo('GET', '/api/attempts')).toHaveLength(2));
    await settled();
    expect(retry()).toBeNull();
  });
});

describe('nothing already shown moves when "Zkusit znovu" arrives (ASM-069)', () => {
  const row = () => screen.getByRole('link', { name: t('common.backToQuiz') }).parentElement!;
  const cells = () => [...row().children].map((c) => `${c.tagName}:${c.textContent}`);
  const back = 'A:Zpět na kvíz';

  it('"Zpět na kvíz" stays first; the place of the retry is held before the answer and after a refusal', async () => {
    signIn(['student']);
    const fake = serve();
    let answer!: (r: Response) => void;
    fake.routes['GET /api/attempts'] = () => new Promise<Response>((resolve) => (answer = resolve));
    render(remote(i18n, PATH));
    const link = await screen.findByRole('link', { name: t('common.backToQuiz') });
    // Held by an element that looks the same and says nothing to anybody.
    expect(cells()).toEqual([back, 'SPAN:Zkusit znovu']);
    expect(row().children[1]!.getAttribute('aria-hidden')).toBe('true');
    await waitFor(() => expect(fake.callsTo('GET', '/api/attempts')).toHaveLength(1));
    answer(json(stateOf()));
    await screen.findByRole('link', { name: t('result.tryAgain') });
    expect(cells()).toEqual([back, 'A:Zkusit znovu']);
    expect(row().children[0]).toBe(link);
  });

  it('after a negative answer the place stays held', async () => {
    signIn(['student']);
    serve({ attempts: stateOf({ attemptsUsed: 3 }) });
    render(remote(i18n, PATH));
    await settled();
    expect(cells()).toEqual([back, 'SPAN:Zkusit znovu']);
  });

  it('a reader who is never offered it gets no held place', async () => {
    signIn(['student', 'teacher']);
    serve();
    render(remote(i18n, PATH));
    await settled();
    expect(cells()).toEqual([back]);
  });
});

describe('only on an answer of this visit (ASM-069)', () => {
  /** Opens the result, sees the retry, leaves; the client keeps both answers. */
  async function visited() {
    signIn(['student']);
    const fake = serve();
    const client = testQueryClient();
    const first = render(remote(i18n, PATH, client));
    await screen.findByRole('link', { name: t('result.tryAgain') });
    first.unmount();
    return { fake, client };
  }

  it.each([
    ['the attempts are not answered yet', 'GET /api/attempts', () => new Promise<Response>(() => undefined)],
    ['the quiz is gone by now', 'GET /api/quizzes/quiz1/summary', () => problem(404, 'NOT_FOUND')],
    ['the attempts cannot be read now', 'GET /api/attempts', () => problem(503, 'SERVICE_UNAVAILABLE')],
    ['the quiz cannot be read now', 'GET /api/quizzes/quiz1/summary', () => problem(503, 'SERVICE_UNAVAILABLE')],
  ] as const)('reopened with a positive answer kept: no link when %s', async (_, route, handler) => {
    const { fake, client } = await visited();
    fake.routes[route] = handler;
    render(remote(i18n, PATH, client));
    await settled();
    expect(retry()).toBeNull();
  });

  /** The window left and focused again: both are asked anew. */
  async function refocus(fake: ReturnType<typeof serve>) {
    const before = fake.callsTo('GET', '/api/attempts').length;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(fake.callsTo('GET', '/api/attempts')).toHaveLength(before + 1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    focusManager.setFocused(undefined);
  }

  it('a passing outage keeps the link of this visit, and the keyboard on it', async () => {
    signIn(['student']);
    const fake = serve();
    render(remote(i18n, PATH));
    const link = await screen.findByRole('link', { name: t('result.tryAgain') });
    link.focus();
    fake.routes['GET /api/attempts'] = () => problem(503, 'SERVICE_UNAVAILABLE');
    await refocus(fake);
    expect(retry()).toBe(link);
    expect(document.activeElement).toBe(link);
  });

  it.each([403, 404])('takes the link away when the API says %i', async (status) => {
    signIn(['student']);
    const fake = serve();
    render(remote(i18n, PATH));
    await screen.findByRole('link', { name: t('result.tryAgain') });
    fake.routes['GET /api/quizzes/quiz1/summary'] = () => problem(status, 'NOT_FOUND');
    await refocus(fake);
    expect(retry()).toBeNull();
  });
});

describe('a result of somebody else (ASM-070)', () => {
  const student = (name: string) => t('result.student', { name });

  it('names the student at every step, outside the document title', async () => {
    signIn(['student', 'teacher'], 'alice-sub');
    serve({ result: result({ userName: 'Bartoloměj Nejedlý' }) });
    render(remote(i18n, PATH));
    expect(await screen.findByText(student('Bartoloměj Nejedlý'))).toBeTruthy();
    screen.getByRole('button', { name: t('result.stepIncorrect', { n: 2 }) }).click();
    expect(await screen.findByRole('article')).toBeTruthy();
    expect(screen.getByText(student('Bartoloměj Nejedlý'))).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).not.toContain('Nejedlý');
  });

  it('a student the directory does not know any more', async () => {
    signIn(['student', 'admin'], 'carol-sub');
    serve({ result: result({ userName: null }) });
    render(remote(i18n, PATH));
    expect(await screen.findByText(student(t('result.unknownStudent')))).toBeTruthy();
  });

  it('one’s own result (the API sends no name) has no such line', async () => {
    signIn(['student']);
    serve();
    render(remote(i18n, PATH));
    await settled();
    expect(screen.queryByText(new RegExp(`^${student('')}`))).toBeNull();
  });
});

describe('the same texts for both readers (ASM-045, ASM-070)', () => {
  it.each([
    [59, 60, 'failed', 'Nesplněno'],
    [60, 60, 'passed', 'Splněno'],
    // #1021: the limit of the attempt; below it always failed, above it the bands stay.
    [82, 80, 'good', 'Dobrá práce!'],
    [92, 95, 'failed', 'Nesplněno'],
  ])('%i %% of a limit %i reads "%s"', async (percentage, passPercent, grade, text) => {
    signIn(['student']);
    serve({ result: result({ percentage, passPercent, totalScore: percentage, maxScore: 100 }) });
    render(remote(i18n, PATH));
    expect(await screen.findByText(t(`result.grade.${grade}`))).toBeTruthy();
    expect(t(`result.grade.${grade}`)).toBe(text);
    expect(screen.getByText(t('result.passMark', { percent: `${passPercent} %` }))).toBeTruthy();
  });

  it.each([
    ['cs', cs, /(?<!\p{L})(vaše|vaší|vaši|vašeho|vidíte|jste)(?!\p{L})/iu],
    ['en', en, /\b(you|your|yours)\b/i],
  ])('%s: no text of the result addresses the reader as the one who answered', (_, catalogue, pattern) => {
    expect(JSON.stringify(catalogue.result).match(pattern)?.[0]).toBeUndefined();
  });
});
