// @vitest-environment jsdom
// The trial of a quiz (QZ-080…, ASM-090…): the student's player and result over an attempt held in the page, against a
// fake API at the fetch level.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { SIGN_OUT_CHECK_EVENT, type SignOutCheck } from '@mish/ui/leave-guard';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote, warmUp } from '../render';
import { fakeApi, json, problem, questions, result, type FakeCall } from '../player/fakeApi';
import { playerClock } from '../../src/player/countdown';
import { memoryStore, queueBackend } from '../../src/player/localQueue';
import { Submission } from '../../src/player/submission';
import { LOW_QUERY } from '../../src/player/AttemptColumns';

const viewer = vi.hoisted(() => ({ select: null as null | (() => void) }));
vi.mock('@mish/3d-viewer', () => ({
  fromQuizModel: (
    model: { modelId: string },
    q: { textureId: string; letters: { letter: string; color: string }[] },
  ) => ({
    model: { id: model.modelId, url: 'x', textures: [{ id: q.textureId, url: 'y' }] },
    areas: q.letters.map((l) => ({ textureId: q.textureId, color: l.color, label: l.letter, letter: l.letter })),
    name: null,
  }),
  ModelViewer: (props: Record<string, unknown>) => {
    const areas = props['areas'] as { letter: string; textureId: string }[];
    const select = props['onAreaSelect'] as (a: unknown, pick: unknown) => void;
    viewer.select = () => select(areas[0], { textureId: areas[0]!.textureId, uv: [0.1, 0.2] });
    return <div data-testid="viewer" />;
  },
}));
const learning = vi.hoisted(() => ({ pushed: [] as unknown[] }));
vi.mock('@mish/learning', () => ({
  useLearningCollector: () => ({ push: (e: unknown) => learning.pushed.push(e) }),
}));
await import('../../src/trial/TrialPage');
await import('../../src/player/TextureScene');
await import('../../src/player/EndingDialog');

const PATH = '/quizzes/quiz1/trial';
let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);

const trial = (over: Record<string, unknown> = {}) => ({
  quizId: 'quiz1',
  quizVersion: 3,
  quizName: 'Kosti stehna',
  chapterId: null,
  chapterName: null,
  timeLimit: 0,
  passPercent: 60,
  scored: true,
  startable: true,
  questions,
  leftOut: [],
  ...over,
});
const scored = (over: Record<string, unknown> = {}) => {
  const { totalScore, maxScore, percentage, items } = result();
  return json({
    totalScore,
    maxScore,
    percentage,
    items,
    passPercent: 60,
    studentsSeeAnswers: false,
    ...over,
  });
};

function api(over: Record<string, (call: FakeCall) => Response | Promise<Response>> = {}) {
  const fake = fakeApi({
    'POST /api/attempts/trials': () => json(trial()),
    'POST /api/attempts/trials/score': () => scored(),
    ...over,
  });
  vi.stubGlobal('fetch', fake.api);
  return fake;
}

const store = memoryStore();
beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.spyOn(queueBackend, 'open').mockReturnValue(store);
  api();
  await warmUp(i18n, PATH);
});
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
  vi.spyOn(queueBackend, 'open').mockReturnValue(store);
  Submission.dropAll();
  learning.pushed = [];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const toSummary = async () => fireEvent.click(await screen.findByRole('button', { name: t('player.nav.summary') }));
const handIn = async () => {
  await toSummary();
  fireEvent.click(screen.getByRole('button', { name: t('player.submit.confirm') }));
};

describe('a trial of a quiz', () => {
  it('shows the player with the mark, keeps the answers in the page and scores them at the end', async () => {
    const fake = api();
    render(remote(i18n, PATH));
    fireEvent.click(await screen.findByRole('radio', { name: 'Tibia' }));
    expect(screen.getByText(t('trial.mark'))).toBeTruthy();
    expect(screen.queryByText(t('player.save.saved'))).toBeNull();
    expect(screen.queryByText(t('player.save.saving'))).toBeNull();

    const check = new CustomEvent<SignOutCheck>(SIGN_OUT_CHECK_EVENT, { detail: {} });
    act(() => void window.dispatchEvent(check));
    expect(check.detail.attempt).toBeUndefined();
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);

    await handIn();
    expect(await screen.findByRole('heading', { name: t('result.score') })).toBeTruthy();
    expect(screen.getByText(t('trial.mark'))).toBeTruthy();
    expect(screen.getByText(t('trial.hiddenFromStudents'))).toBeTruthy();
    expect(screen.queryByText(t('result.attempt'))).toBeNull();
    expect(screen.queryByText(t('result.submittedAt'))).toBeNull();

    expect(fake.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/attempts/trials',
      'POST /api/attempts/trials/score',
    ]);
    const body = fake.calls[1]!.body as { quizVersion: number; answers: unknown[]; presentation: unknown[] };
    expect(body.quizVersion).toBe(3);
    expect(body.answers).toEqual([{ questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'a2' } }]);
    expect(body.presentation).toContainEqual({ questionId: 'q4', order: ['r2', 'r1'] });
    expect(body.presentation).toContainEqual({ questionId: 'q5', order: ['o3', 'o1', 'o2'] });
    expect(body.presentation).toContainEqual({ questionId: 'q6', colors: '#00ff00#0000ff#ff0000' });
    expect(await store.list()).toEqual([]);
    expect(Object.keys(localStorage)).toEqual([]);
    expect(Object.keys(sessionStorage)).toEqual([]);
  });

  it('a click on the model is not recorded', async () => {
    api({ 'POST /api/attempts/trials': () => json(trial({ questions: [{ ...questions[5]!, number: 1 }] })) });
    render(remote(i18n, PATH));
    await screen.findByTestId('viewer');
    act(() => viewer.select!());
    expect(learning.pushed).toEqual([]);
  });

  it('names the questions it left out, and says so when there is nothing to try', async () => {
    api({ 'POST /api/attempts/trials': () => json(trial({ leftOut: [2, 5] })) });
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('trial.leftOut', { count: 2, numbers: '2, 5' }))).toBeTruthy();
    cleanup();

    api({ 'POST /api/attempts/trials': () => json(trial({ questions: [], leftOut: [1] })) });
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('trial.empty'))).toBeTruthy();
  });

  it('a quiz without an evaluation: says so at the start and at the end, and asks for no score', async () => {
    const fake = api({ 'POST /api/attempts/trials': () => json(trial({ scored: false })) });
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('trial.unscored'))).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Tibia' }));
    await handIn();
    await screen.findByRole('button', { name: t('trial.again') });
    await waitFor(() => expect(focused()).toBe(t('trial.unscored')));
    expect(titled()).toBe(own());
    expect(screen.getByText(t('trial.mark'))).toBeTruthy();
    expect(screen.queryByRole('heading', { name: t('result.score') })).toBeNull();
    expect(fake.callsTo('POST', '/api/attempts/trials/score')).toHaveLength(0);
  });

  it('the right answers hidden during the trial: ends without an evaluation', async () => {
    let scored = true;
    api({
      'POST /api/attempts/trials': () => json(trial({ scored })),
      'POST /api/attempts/trials/score': () => {
        scored = false;
        return problem(403, 'NOT_PERMITTED');
      },
    });
    render(remote(i18n, PATH));
    await handIn();
    expect(await screen.findByRole('button', { name: t('trial.again') })).toBeTruthy();
    expect(screen.getByText(t('trial.unscored'))).toBeTruthy();
    expect(screen.queryByText(t('player.submit.confirm'))).toBeNull();
  });

  // Its own title in every state: the sweep wants none shared with the page of the quiz.
  const titled = () => screen.getByRole('heading', { level: 1 }).textContent;
  const own = () => t('trial.named', { name: 'Kosti stehna' });

  it('has its own title while loading, with the questions, the result and with nothing to try', async () => {
    let answer: (response: Response) => void = () => {};
    api({ 'POST /api/attempts/trials': () => new Promise<Response>((resolve) => (answer = resolve)) });
    render(remote(i18n, PATH));
    await waitFor(() => expect(titled()).toBe(t('trial.title')));
    await act(async () => answer(json(trial())));
    await screen.findByRole('radio', { name: 'Tibia' });
    expect(titled()).toBe(own());
    await handIn();
    await screen.findByRole('heading', { name: t('result.score') });
    expect(titled()).toBe(own());
    cleanup();

    api({ 'POST /api/attempts/trials': () => json(trial({ questions: [], leftOut: [1] })) });
    render(remote(i18n, PATH));
    await screen.findByText(t('trial.empty'));
    expect(titled()).toBe(own());
  });

  const focused = () => document.activeElement?.textContent;

  it('a 403 while the trial is still scored is not taken for one without an evaluation', async () => {
    const fake = api({ 'POST /api/attempts/trials/score': () => problem(403, 'NOT_PERMITTED') });
    render(remote(i18n, PATH));
    await handIn();
    await waitFor(() => expect(fake.callsTo('POST', '/api/attempts/trials')).toHaveLength(2));
    // The player shows the refused hand-in.
    expect(await screen.findByText(t('player.submit.failedTitle'))).toBeTruthy();
    expect(screen.queryByText(t('trial.unscored'))).toBeNull();
  });

  it('a quiz deleted during the trial: says so and leads back to the quizzes', async () => {
    api({ 'POST /api/attempts/trials/score': () => problem(404, 'NOT_FOUND') });
    render(remote(i18n, PATH));
    await handIn();
    await waitFor(() => expect(focused()).toBe(t('trial.gone')));
    expect(titled()).toBe(own());
    expect(screen.getByRole('link', { name: t('common.toList') }).getAttribute('href')).toBe('/quizzes');
    expect(screen.queryByRole('link', { name: t('common.backToQuiz') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('trial.again') })).toBeNull();
  });

  it('a quiz students cannot start: says so in the player and with the result', async () => {
    const said = () => screen.findByText(i18n.t('quizzes:detail.teacher.repair.textPublished'));
    api({ 'POST /api/attempts/trials': () => json(trial({ startable: false })) });
    render(remote(i18n, PATH));
    expect(await said()).toBeTruthy();
    await handIn();
    await screen.findByRole('heading', { name: t('result.score') });
    expect(await said()).toBeTruthy();
  });

  it('it stopped being startable for another teacher: the words of a real start', async () => {
    api({ 'POST /api/attempts/trials/score': () => problem(422, 'QUIZ_NEEDS_REPAIR') });
    render(remote(i18n, PATH));
    await handIn();
    await waitFor(() => expect(focused()).toBe(i18n.t('errors:QUIZ_NEEDS_REPAIR')));
  });

  // The bar of a phone has no room under the name: the mark takes the place of the state of saving.
  it.each([
    ['a phone', (query: string) => query.includes('40rem') && query !== LOW_QUERY],
    ['a low window', () => true],
  ])('the mark on %s stands outside the hidden name', async (_, matches) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: matches(query),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    api();
    render(remote(i18n, PATH));
    await screen.findByRole('radio', { name: 'Tibia' });
    expect(screen.getAllByText(t('trial.mark'))).toHaveLength(1);
    expect(screen.getByText(t('trial.mark')).closest('[data-attempt]')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('a quiz changed meanwhile: says so and starts anew', async () => {
    const fake = api({ 'POST /api/attempts/trials/score': () => problem(409, 'VERSION_CONFLICT') });
    render(remote(i18n, PATH));
    await handIn();
    await waitFor(() => expect(focused()).toBe(t('trial.changed')));
    expect(titled()).toBe(own());
    fireEvent.click(screen.getByRole('button', { name: t('trial.again') }));
    await screen.findByRole('radio', { name: 'Tibia' });
    expect(fake.callsTo('POST', '/api/attempts/trials')).toHaveLength(2);
  });

  it('the time limit runs and hands in by itself', async () => {
    let now = 0;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    const fake = api({ 'POST /api/attempts/trials': () => json(trial({ timeLimit: 1 })) });
    render(remote(i18n, PATH));
    await screen.findByRole('timer');
    now = 61_000;
    await waitFor(() => expect(fake.callsTo('POST', '/api/attempts/trials/score')).toHaveLength(1), {
      timeout: 3000,
    });
    fireEvent.click(await screen.findByRole('button', { name: t('player.expired.show') }));
    expect(await screen.findByRole('heading', { name: t('result.score') })).toBeTruthy();
    expect(currentLocation()).toBe(PATH);
  });
});
