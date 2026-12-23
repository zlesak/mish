// @vitest-environment jsdom
// The attempt page as the student `bart` uses it (#89, R44, R48), against a fake assessment API at the fetch level.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { showToast } from '@mish/ui/toast';
import type {
  AnswerSave,
  AttemptSubmit,
  SavedAnswer,
  SingleChoiceAttemptQuestion,
  StudentAnswer,
} from '@mish/api-client/assessment';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, goTo, loadI18n, remote, warmUp } from '../render';
import { playerClock } from '../../src/player/countdown';
import { attempt, fakeApi, json, problem, questions, result, timing, type FakeCall } from './fakeApi';
import { memoryStore, queueBackend, queueKey, type QueueRecord } from '../../src/player/localQueue';
import { useLayoutEffect } from 'react';
import { I18nextProvider } from '@mish/i18n';
import { Page } from '../render';
import { AttemptView } from '../../src/player/AttemptView';
import { AnswerSaver } from '../../src/player/saves';

// #234: the toast entry is a light stand-in that loads the queue on the first toast; the notice is judged by the call.
vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn(),
}));

// The viewer as a stand-in that shows what it was given: letters only, the highlighted area, the correct area.
const viewerProps = vi.hoisted(() => ({ last: null as null | Record<string, unknown> }));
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
    viewerProps.last = props;
    const areas = props['areas'] as { letter: string; textureId: string }[];
    const select = props['onAreaSelect'] as (a: unknown, pick: unknown) => void;
    return (
      <div
        data-testid="viewer"
        data-highlighted={(props['highlightedArea'] as { letter?: string } | null)?.letter ?? ''}
      >
        {areas.map((a) => (
          <button
            key={a.letter}
            type="button"
            // A click on the model: the viewer's pick carries the texture and the UV of the hit (AN-7).
            onClick={() =>
              select(a, { modelId: 'm1', textureId: a.textureId, color: '#000000', questionId: null, uv: [0.123, 0.5] })
            }
          >
            {`model-${a.letter}`}
          </button>
        ))}
      </div>
    );
  },
}));
// T2 (AN-7): the page's learning collector, null (flag off) unless a test sets one.
const learning = vi.hoisted(() => ({
  collector: null as null | { push: (e: unknown) => void },
  pushed: [] as unknown[],
}));
vi.mock('@mish/learning', () => ({ useLearningCollector: () => learning.collector }));
// The lazy model chunk resolves from the module cache (CONTEXT: preload lazy chunks in component tests).
await import('../../src/player/TextureScene');
await import('../../src/player/EndingDialog');

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const PATH = '/quizzes/quiz1/attempt';

/** The save endpoint of a server that honours clientSeq (ASM-054) and answers with the time left. */
function saving(remaining: number | null = 900) {
  const saved = new Map<string, number>();
  return (call: FakeCall) => {
    const questionId = call.path.split('/').pop()!;
    const body = call.body as AnswerSave;
    if (body.clientSeq > (saved.get(questionId) ?? 0)) saved.set(questionId, body.clientSeq);
    return json({ ...timing(remaining), questionId, savedSeq: saved.get(questionId) });
  };
}

function api(over: Record<string, (call: FakeCall) => Response | Promise<Response>> = {}) {
  return fakeApi({
    'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: 0, maxAttempts: null, running: null }),
    'POST /api/attempts': () => json(attempt(), 201),
    ...over,
  });
}

const question = async (text: string) => {
  await screen.findByText(text);
  return screen.getByRole('group', { name: new RegExp(text.replace(/[.?]/g, '\\$&')) });
};
const submitCalls = (fake: ReturnType<typeof fakeApi>) => fake.callsTo('POST', '/api/attempts/a1/submit');
/** What the timer shows to the eye (#450): "Zbývá m:ss"; its words for screen readers are a hidden sibling. */
const timerShows = () => screen.getByRole('timer').querySelector('[aria-hidden="true"]')?.textContent;
const timerText = (time: string) => t('player.timer.text', { time });

// React's `act` wants this flag; Testing Library sets it only when the test globals exist, which vitest does not provide.
// Without it every update that lands while an `act` scope is open (an async fetch of the page) prints "not configured to
// support act(...)". Testing Library still turns it off for the length of a `waitFor` and back.
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
beforeAll(() => {
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  delete actEnvironment.IS_REACT_ACT_ENVIRONMENT;
});
beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
  vi.stubGlobal('fetch', api().api);
  await warmUp(i18n, PATH);
});
// The page's savers outlive the page on purpose (DEVCR-V11-3 R2-MAJOR-1: no stop on unmount), so a save of one test
// still waiting for its retry (1, 2, 4… s, real timers) would go to the fetch of a later test and be counted there.
// Every saver a page set up is stopped after its test: retries cancelled, late responses ignored.
const savers = new Set<AnswerSaver>();
beforeEach(() => {
  viewerProps.last = null;
  learning.collector = null;
  const setEvents = AnswerSaver.prototype.setEvents;
  vi.spyOn(AnswerSaver.prototype, 'setEvents').mockImplementation(function (this: AnswerSaver, events) {
    savers.add(this);
    setEvents.call(this, events);
  });
});
afterEach(() => {
  cleanup();
  for (const saver of savers) saver.stop();
  savers.clear();
  vi.restoreAllMocks();
});

describe('starting and resuming (R44, R48)', () => {
  it('ASM-004: without a running attempt it starts one and shows the first question under the quiz name', async () => {
    const fake = api();
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    expect(await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeTruthy();
    expect(await question('Která kost je nejdelší?')).toBeTruthy();
    expect(fake.callsTo('POST', '/api/attempts')[0]?.body).toEqual({ quizId: 'quiz1' });
    expect(screen.getByText(t('player.progress', { answered: 0, total: 6 }))).toBeTruthy();
  });

  it('ASM-058: a running attempt is offered to continue ("4 z 8") and read, never started again', async () => {
    const fake = api({
      'GET /api/attempts': () =>
        json({
          quizId: 'quiz1',
          attemptsUsed: 1,
          maxAttempts: null,
          running: {
            ...timing(300),
            attemptId: 'a1',
            quizId: 'quiz1',
            number: 1,
            state: 'in-progress',
            questionCount: 8,
            answeredCount: 4,
            resultId: null,
          },
        }),
      'GET /api/attempts/a1': () =>
        json(
          attempt({
            savedAnswers: [{ questionId: 'q1', savedSeq: 3, answer: { type: 'SINGLE_CHOICE', itemId: 'a2' } }],
          }),
        ),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    expect(await screen.findByRole('heading', { level: 2, name: t('player.resume.title') })).toBeTruthy();
    expect(screen.getByText(t('player.resume.text', { answered: 4, total: 8 }))).toBeTruthy();
    expect(screen.getByText(t('player.resume.time', { time: '5:00' }))).toBeTruthy();
    expect(screen.getByText(t('player.resume.time', { time: '5 minut' }))).toBeTruthy(); // the same in words (#450)
    await user.click(screen.getByRole('button', { name: t('player.resume.continue') }));
    const q1 = await question('Která kost je nejdelší?');
    // The saved answer is back (same answers after a closed window).
    expect((within(q1).getByRole('radio', { name: 'Tibia' }) as HTMLInputElement).checked).toBe(true);
    expect(fake.callsTo('POST', '/api/attempts')).toHaveLength(0);
  });

  /** A running attempt "4 z 8" to resume; `read` is what the attempt's read answers. */
  const resumable = (read: () => Response) =>
    api({
      'GET /api/attempts': () =>
        json({
          quizId: 'quiz1',
          attemptsUsed: 1,
          maxAttempts: null,
          running: {
            ...timing(300),
            attemptId: 'a1',
            quizId: 'quiz1',
            number: 1,
            state: 'in-progress',
            questionCount: 8,
            answeredCount: 4,
            resultId: null,
          },
        }),
      'GET /api/attempts/a1': read,
    });

  it('#584: "Pokračovat" that finds the attempt submitted after the student left moves nobody', async () => {
    let release!: (r: Response) => void;
    const fake = resumable(() => new Promise<Response>((resolve) => (release = resolve)) as unknown as Response);
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await user.click(await screen.findByRole('button', { name: t('player.resume.continue') }));
    await waitFor(() => expect(fake.callsTo('GET', '/api/attempts/a1')).toHaveLength(1));
    await act(async () => void (await goTo('/quizzes/results')));
    await act(async () => {
      release(json(attempt({ state: 'submitted', resultId: 'r1' })));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(currentLocation()).toBe('/quizzes/results');
  });

  it('#385 D: "Pokračovat v kvízu" by keyboard moves the focus to the first question\'s legend (#quiz-step), not to <body>', async () => {
    vi.stubGlobal('fetch', resumable(() => json(attempt())).api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    const button = await screen.findByRole('button', { name: t('player.resume.continue') });
    button.focus();
    await user.keyboard('{Enter}');
    await question('Která kost je nejdelší?');
    await waitFor(() => expect(document.activeElement?.id).toBe('quiz-step'));
    expect(document.activeElement?.tagName).toBe('LEGEND');
  });

  it('#385 D: an attempt started without the resume question leaves the focus where the navigation put it', async () => {
    vi.stubGlobal('fetch', api().api);
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    expect(document.activeElement?.id).not.toBe('quiz-step');
  });

  it('#385 D, #384: "Pokračovat v kvízu" on an attempt closed meanwhile puts the focus into the end dialog', async () => {
    vi.stubGlobal('fetch', resumable(() => json(attempt({ ...timing(0), state: 'closed', resultId: 'r7' }))).api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    const button = await screen.findByRole('button', { name: t('player.resume.continue') });
    button.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('alertdialog', { name: t('player.closed.title') });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });

  it('a closed attempt (closed by the server on this read) goes straight to its result', async () => {
    vi.stubGlobal('fetch', api({ 'POST /api/attempts': () => json(attempt({ state: 'closed', resultId: 'r9' })) }).api);
    render(remote(i18n, PATH));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r9'));
  });

  it('a refused start (attempts used up) says why, with the way back', async () => {
    vi.stubGlobal(
      'fetch',
      api({ 'POST /api/attempts': () => problem(422, 'ATTEMPT_LIMIT_REACHED', { params: { maxAttempts: 2 } }) }).api,
    );
    render(remote(i18n, PATH));
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('quizzes:attempt.title') })).toBeTruthy();
    expect(await screen.findByText(t('player.loadFailed'))).toBeTruthy();
    expect(screen.getByText(/2 pokusy/)).toBeTruthy();
    expect(screen.getByRole('link', { name: t('common.backToQuiz') }).getAttribute('href')).toBe('/quizzes/quiz1');
    // #385: on a plain load the error is announced (an alert) and takes no focus; the navigation placed it.
    expect(screen.getByText(t('player.loadFailed')).closest('[role="alert"]')).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });
});

describe('time (R44)', () => {
  it('ASM-009: the countdown starts from the time left of the attempt, not from the whole limit', async () => {
    vi.stubGlobal(
      'fetch',
      api({ 'POST /api/attempts': () => json(attempt({ ...timing(300), timeLimit: 20 }), 201) }).api,
    );
    render(remote(i18n, PATH));
    const timer = await screen.findByRole('timer');
    expect(timerShows()).toBe(timerText('5:00'));
    expect(timer.getAttribute('aria-live')).toBe('off'); // never announced by itself, only via the warning (#89 risks)
  });

  it('ASM-012: a quiz without a limit has no timer', async () => {
    vi.stubGlobal(
      'fetch',
      api({ 'POST /api/attempts': () => json(attempt({ ...timing(null), timeLimit: 0 }), 201) }).api,
    );
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    expect(screen.queryByRole('timer')).toBeNull();
  });

  it('ASM-011: a minute before the end the student is warned once', async () => {
    vi.stubGlobal('fetch', api({ 'POST /api/attempts': () => json(attempt(timing(50)), 201) }).api);
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('player.timer.warningTitle'))).toBeTruthy();
    expect(screen.getAllByText(t('player.timer.warningTitle'))).toHaveLength(1);
    expect(timerShows()).toMatch(/^Zbývá 0:(50|49)$/);
    expect(screen.getByRole('timer').hasAttribute('data-warn')).toBe(true);
  });

  it('ASM-010 (#450): the timer ticks every second without re-rendering the runner', () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(playerClock, 'now').mockImplementation(() => Date.now());
      vi.stubGlobal('fetch', api().api);
      let pageRenders = 0;
      const CountingPage = (props: Parameters<typeof Page>[0]) => {
        pageRenders += 1;
        return Page(props);
      };
      render(
        <I18nextProvider i18n={i18n}>
          <AttemptView Page={CountingPage} attempt={attempt(timing(247))} onResult={() => undefined} />
        </I18nextProvider>,
      );
      act(() => void vi.advanceTimersByTime(10)); // the effects after the first paint
      const before = pageRenders;
      expect(timerShows()).toBe(timerText('4:07'));
      for (const expected of ['4:06', '4:05', '4:04', '4:03', '4:02']) {
        act(() => void vi.advanceTimersByTime(1000));
        expect(timerShows()).toBe(timerText(expected));
      }
      expect(pageRenders).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ASM-013, ASM-014: at the end the quiz is submitted once, without the summary, with the answer being typed', async () => {
    let now = 1_000_000;
    // The attempt's own clock only (React and React Aria keep the real one).
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    // Counts the countdown's ticks, to let it tick on after the submission without a fixed sleep.
    let ticks = 0;
    const realSetInterval = window.setInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) =>
      realSetInterval(() => {
        ticks += 1;
        fn();
      }, ms)) as typeof window.setInterval);
    const fake = api({
      // The save after the pause in typing may start, but never gets through (slow network): only the submission can
      // carry the answer.
      'PUT /api/attempts/a1/answers/q3': () => new Promise<Response>(() => undefined),
      'POST /api/attempts/a1/submit': () => json(result({ completion: 'submitted' }), 201),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 3 }) }));
    const field = within(await question('Jak se jmenuje stehenní kost?')).getByRole('textbox');
    await user.type(field, 'mozek'); // the cursor stays in the field

    now += 900_000; // the server's 900 s are over by the page's monotonic clock
    expect(await screen.findByRole('alertdialog', {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: t('player.expired.title') })).toBeTruthy();
    const after = ticks;
    // Let the countdown tick on twice more: still one submission (ASM-013).
    await waitFor(() => expect(ticks).toBeGreaterThanOrEqual(after + 2), { timeout: 4000 });
    expect(submitCalls(fake)).toHaveLength(1);
    expect((submitCalls(fake)[0]!.body as AttemptSubmit).answers).toEqual([
      { questionId: 'q3', answer: { type: 'OPEN_TEXT', text: 'mozek' } },
    ]);
    expect(submitCalls(fake)[0]!.headers.get('Idempotency-Key')).toBeTruthy();
    expect(screen.queryByText(t('player.summary.missingTitle', { count: 5 }))).toBeNull();
    await user.click(screen.getByRole('button', { name: t('player.expired.show') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
  }, 20_000); // waits for real 1 s ticks of the countdown (state-gated, no fixed sleep)
});

describe('time and ordering (#250)', () => {
  it('ASM-013, ASM-026: the time runs out on an open ordering question – the automatic submission carries the order shown', async () => {
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    const fake = api({
      'PUT /api/attempts/a1/answers/q5': () => new Promise<Response>(() => undefined),
      'POST /api/attempts/a1/submit': () => json(result({ completion: 'submitted' }), 201),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 5 }) }));
    await question('Seřaďte od hlavy.');
    now += 900_000;
    expect(await screen.findByRole('alertdialog', {}, { timeout: 4000 })).toBeTruthy();
    expect(submitCalls(fake)).toHaveLength(1);
    expect((submitCalls(fake)[0]!.body as AttemptSubmit).answers).toEqual([
      { questionId: 'q5', answer: { type: 'ORDERING', order: ['o3', 'o1', 'o2'] } },
    ]);
  }, 20_000);
});

describe('ordering and a submission on its way (#250, DEVCR-quiz-empty NIT-1, NIT-3)', () => {
  it('NIT-1: the time runs out on an ordering step – its order goes only with the submission, no save races it into a "closed" dialog', async () => {
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    let release: (r: Response) => void = () => undefined;
    const fake = api({
      // a save arriving after the submission's transaction would be refused as closed
      'PUT /api/attempts/a1/answers/q5': () => problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r1' } }),
      'POST /api/attempts/a1/submit': () => new Promise<Response>((resolve) => (release = resolve)),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 5 }) }));
    await question('Seřaďte od hlavy.');
    now += 900_000;
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1), { timeout: 4000 });
    expect((submitCalls(fake)[0]!.body as AttemptSubmit).answers).toEqual([
      { questionId: 'q5', answer: { type: 'ORDERING', order: ['o3', 'o1', 'o2'] } },
    ]);
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')).toHaveLength(0);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    release(json(result({ completion: 'submitted' }), 201));
    expect(await screen.findByRole('heading', { name: t('player.expired.title') })).toBeTruthy();
    expect(screen.queryByText(t('player.closed.title'))).toBeNull();
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')).toHaveLength(0);
  }, 20_000);

  it('NIT-1: an automatic submission refused for good (422) saves the ordering draft it carried', async () => {
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    const fake = api({
      'PUT /api/attempts/a1/answers/q5': saving(),
      'POST /api/attempts/a1/submit': () => problem(422, 'ANSWER_INVALID'),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 5 }) }));
    await question('Seřaďte od hlavy.');
    now += 900_000;
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1), { timeout: 4000 });
    await waitFor(() =>
      expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5').map((c) => c.body)).toEqual([
        { clientSeq: 1, answer: { type: 'ORDERING', order: ['o3', 'o1', 'o2'] } },
      ]),
    );
  }, 20_000);

  it('NIT-3: leaving an ordering step while a submission is on its way saves nothing', async () => {
    let release: (r: Response) => void = () => undefined;
    const fake = api({
      'PUT /api/attempts/a1/answers/q5': saving(),
      'POST /api/attempts/a1/submit': () => new Promise<Response>((resolve) => (release = resolve)),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 5 }) }));
    await question('Seřaďte od hlavy.');
    await user.click(screen.getByRole('button', { name: t('player.nav.next') }));
    await question('Označte oblast.');
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')).toHaveLength(0);
    release(json(result(), 201));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')).toHaveLength(0);
  });
});

describe('#584: a submission that ends after the student left', () => {
  it('moves nobody, and a message names the quiz', async () => {
    let release: (r: Response) => void = () => undefined;
    const fake = api({
      'POST /api/attempts/a1/submit': () => new Promise<Response>((resolve) => (release = resolve)),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    await act(async () => void (await goTo('/quizzes/results')));
    vi.mocked(showToast).mockClear();
    await act(async () => {
      release(json(result(), 201));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(currentLocation()).toBe('/quizzes/results');
    expect(vi.mocked(showToast).mock.calls).toStrictEqual([
      [{ tone: 'success', title: t('player.submit.done'), description: 'Kosti stehna' }],
    ]);
  });
});

describe('time, round 2 (DEVCR NIT-1, NIT-3, M1)', () => {
  it('ASM-013: a manual submission on its way blocks the automatic one (one POST, the guard in submit)', async () => {
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    let release: (r: Response) => void = () => undefined;
    const fake = api({
      'POST /api/attempts/a1/submit': () => new Promise<Response>((resolve) => (release = resolve)),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    now += 900_000; // the time runs out while the manual submission is still on its way
    await waitFor(() => expect(timerShows()).toBe(timerText('0:00')), { timeout: 4000 });
    expect(submitCalls(fake)).toHaveLength(1);
    release(json(result(), 201));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    expect(submitCalls(fake)).toHaveLength(1);
  }, 20_000);

  it('NIT-3: a failed automatic submission is retried with the same Idempotency-Key until the server answers', async () => {
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    let failures = 1;
    const fake = api({
      'POST /api/attempts/a1/submit': () =>
        failures-- > 0 ? Promise.reject(new TypeError('Failed to fetch')) : json(result(), 201),
    });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    now += 900_000;
    expect(await screen.findByText(t('player.submit.retrying'), {}, { timeout: 4000 })).toBeTruthy();
    expect(await screen.findByRole('alertdialog', {}, { timeout: 6000 })).toBeTruthy();
    const keys = submitCalls(fake).map((c) => c.headers.get('Idempotency-Key'));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  }, 20_000);

  it('R2-1: a failed automatic submission that is not transient (422) is sent once; "Odeslat znovu" comes back', async () => {
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    let ticks = 0;
    const realSetInterval = window.setInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number) =>
      realSetInterval(() => {
        ticks += 1;
        fn();
      }, ms)) as typeof window.setInterval);
    const fake = api({ 'POST /api/attempts/a1/submit': () => problem(422, 'ANSWER_INVALID') });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    now += 900_000;
    expect(await screen.findByText(t('player.submit.failedTitle'), {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: t('player.submit.again') }).length).toBeGreaterThan(0);
    // Longer than the first retry delay of a transient failure, counted in countdown ticks (no fixed sleep).
    const after = ticks;
    await waitFor(() => expect(ticks).toBeGreaterThanOrEqual(after + 3), { timeout: 6000 });
    expect(submitCalls(fake)).toHaveLength(1);
    expect(screen.queryByText(t('player.submit.retrying'))).toBeNull();
  }, 20_000);

  it('R2-3: focus coming back during a submission on its way asks nothing and shows no "closed" dialog', async () => {
    // Past the resync's 5 s spacing whatever ran before (the page clock only).
    vi.spyOn(playerClock, 'now').mockReturnValue(1_000_000);
    let release: (r: Response) => void = () => undefined;
    const fake = api({
      'POST /api/attempts/a1/submit': () => new Promise<Response>((resolve) => (release = resolve)),
      // What a resync would find: the server has already taken the submission.
      'GET /api/attempts/a1': () => json(attempt({ state: 'submitted', resultId: 'r1' })),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => undefined);
    expect(fake.callsTo('GET', '/api/attempts/a1')).toHaveLength(0);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    release(json(result(), 201));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('#338: a save refused as closed while the automatic submission is on its way leaves the end to the submission', async () => {
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    let refuseSave: (r: Response) => void = () => undefined;
    let releaseSubmit: (r: Response) => void = () => undefined;
    let releaseRead: (r: Response) => void = () => undefined;
    const fake = api({
      // The save after the pause in typing reaches the server only after the submission closed the attempt.
      'PUT /api/attempts/a1/answers/q3': () => new Promise<Response>((resolve) => (refuseSave = resolve)),
      'POST /api/attempts/a1/submit': () => new Promise<Response>((resolve) => (releaseSubmit = resolve)),
      // What a read finds then: closed by the submission, the typed answer not among the saved ones.
      'GET /api/attempts/a1': () => new Promise<Response>((resolve) => (releaseRead = resolve)),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 3 }) }));
    const field = within(await question('Jak se jmenuje stehenní kost?')).getByRole('textbox');
    await user.type(field, 'mozek');
    await waitFor(() => expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q3')).toHaveLength(1));
    now += 900_000;
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1), { timeout: 4000 });
    // The order of CI trace 49170764645: PUT 409 → submit 201 → GET attempt. The saver stops on the 409: handled.
    const stop = vi.spyOn(AnswerSaver.prototype, 'stop');
    await act(async () => refuseSave(problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r1' } })));
    await waitFor(() => expect(stop).toHaveBeenCalled());
    await act(async () => releaseSubmit(json(result({ completion: 'submitted' }), 201)));
    expect(await screen.findByRole('heading', { name: t('player.expired.title') })).toBeTruthy();
    await act(async () =>
      releaseRead(json(attempt({ ...timing(0), state: 'submitted', resultId: 'r1', savedAnswers: [] }))),
    );
    await act(async () => undefined);
    expect(screen.getByRole('heading', { name: t('player.expired.title') })).toBeTruthy();
    expect(screen.queryByText(t('player.closed.title'))).toBeNull();
    expect(screen.queryByTestId('uncounted')).toBeNull();
  }, 20_000);

  it('#338: a save refused as closed with no submission of the page on its way still shows the closing', async () => {
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    const fake = api({
      'PUT /api/attempts/a1/answers/q3': () => problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r7' } }),
      'GET /api/attempts/a1': () => json(attempt({ ...timing(0), state: 'closed', resultId: 'r7', savedAnswers: [] })),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 3 }) }));
    const field = within(await question('Jak se jmenuje stehenní kost?')).getByRole('textbox');
    await user.type(field, 'mozek');
    // Closed by the server (or another tab) before this page's time ran out: no submission of its own.
    const dialog = await screen.findByRole('alertdialog', { name: t('player.closed.title') });
    expect(await within(dialog).findByText(t('player.lost.list', { count: 1, numbers: '3' }))).toBeTruthy();
    expect(submitCalls(fake)).toHaveLength(0);
    expect(screen.queryByRole('heading', { name: t('player.expired.title') })).toBeNull();
    now += 900_000; // the time running out later submits nothing
    await act(async () => undefined);
    expect(submitCalls(fake)).toHaveLength(0);
  });

  it('#338: a save refused as closed during a submission that then fails for good shows the closing', async () => {
    let refuseSave: (r: Response) => void = () => undefined;
    let releaseSubmit: (r: Response) => void = () => undefined;
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': () => new Promise<Response>((resolve) => (refuseSave = resolve)),
      'POST /api/attempts/a1/submit': () => new Promise<Response>((resolve) => (releaseSubmit = resolve)),
      'GET /api/attempts/a1': () => json(attempt({ ...timing(0), state: 'closed', resultId: 'r7', savedAnswers: [] })),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await waitFor(() => expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q1')).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    const stop = vi.spyOn(AnswerSaver.prototype, 'stop');
    await act(async () => refuseSave(problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r7' } })));
    await waitFor(() => expect(stop).toHaveBeenCalled());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    // The submission brings no end of its own: the closing the save found is shown then, not lost.
    await act(async () => releaseSubmit(problem(422, 'ANSWER_INVALID')));
    expect(await screen.findByRole('alertdialog', { name: t('player.closed.title') })).toBeTruthy();
  });

  it('NIT-1: back in the tab the page asks the server how much is left and counts from the smaller value', async () => {
    // The page clock (performance.now) 1 s after the page loaded: the first check is never held back by the 5 s
    // spacing of checks, however young the page is. Set by the test, so it does not depend on when the file started;
    // it moves 1 ms per read, so every new time re-renders (a repeated value would leave the timer text as it was).
    let now = 1_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => (now += 1));
    const fake = api({ 'GET /api/attempts/a1': () => json(attempt(timing(120))) });
    const reads = () => fake.callsTo('GET', '/api/attempts/a1');
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    expect(timerShows()).toBe(timerText('15:00'));
    // Focus until the page asks: its listener comes with an effect after the first paint. The 5 s spacing keeps the
    // focus events after the first effective one from asking again.
    await waitFor(() => {
      act(() => void window.dispatchEvent(new Event('focus')));
      expect(reads()).toHaveLength(1);
    });
    await waitFor(() => expect(timerShows()).toMatch(/^Zbývá (2:00|1:59)$/));
    expect(reads()).toHaveLength(1);
    // Within 5 s of that check the next focus asks nothing; after them it asks again.
    now += 3_000;
    await act(async () => void window.dispatchEvent(new Event('focus')));
    expect(reads()).toHaveLength(1);
    now += 3_000;
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(reads()).toHaveLength(2));
  });
});

describe('answering and saving (R48)', () => {
  it('ASM-054: a choice is saved at once with clientSeq continuing from the saved one, then "Uloženo"', async () => {
    const fake = api({
      'POST /api/attempts': () =>
        json(
          attempt({
            savedAnswers: [{ questionId: 'q1', savedSeq: 4, answer: { type: 'SINGLE_CHOICE', itemId: 'a2' } }],
          }),
          201,
        ),
      'PUT /api/attempts/a1/answers/q1': saving(),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    expect(await within(q1).findByText(t('player.save.saved'))).toBeTruthy();
    await waitFor(() =>
      expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q1')[0]?.body).toEqual({
        clientSeq: 5,
        answer: { type: 'SINGLE_CHOICE', itemId: 'a1' },
      }),
    );
  });

  it('ASM-023: the number of an answered question says so; progress counts it', async () => {
    vi.stubGlobal('fetch', api({ 'PUT /api/attempts/a1/answers/q2': saving() }).api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.next') }));
    const q2 = await question('Které kosti jsou v noze?');
    await user.click(within(q2).getByRole('checkbox', { name: 'Fibula' }));
    expect(screen.getByRole('button', { name: t('player.nav.questionAnswered', { n: 2 }) })).toBeTruthy();
    expect(screen.getByText(t('player.progress', { answered: 1, total: 6 }))).toBeTruthy();
    expect(within(q2).getByText(t('player.state.answered'))).toBeTruthy();
  });

  it('ASM-023 (#250): unticking every option makes the question unanswered again – state, number, progress and summary agree; the clearing is saved', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q2': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.next') }));
    const q2 = await question('Které kosti jsou v noze?');
    await user.click(within(q2).getByRole('checkbox', { name: 'Fibula' }));
    await user.click(within(q2).getByRole('checkbox', { name: 'Fibula' }));
    expect(within(q2).getByText(t('player.state.unanswered'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 2 }) })).toBeTruthy();
    expect(screen.getByText(t('player.progress', { answered: 0, total: 6 }))).toBeTruthy();
    await waitFor(() =>
      expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q2').map((c) => c.body)).toEqual([
        { clientSeq: 1, answer: { type: 'MULTIPLE_CHOICE', itemIds: ['b3'] } },
        { clientSeq: 2, answer: { type: 'MULTIPLE_CHOICE', itemIds: [] } },
      ]),
    );
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    expect(
      await screen.findByRole('heading', { level: 2, name: t('player.summary.missingTitle', { count: 6 }) }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: t('player.summary.goTo', { n: 2 }) })).toBeTruthy();
  });

  it('ASM-023 (#250): a deleted open answer and a matching with every pair removed are unanswered again', async () => {
    vi.stubGlobal(
      'fetch',
      api({ 'PUT /api/attempts/a1/answers/q3': saving(), 'PUT /api/attempts/a1/answers/q4': saving() }).api,
    );
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 3 }) }));
    const field = within(await question('Jak se jmenuje stehenní kost?')).getByRole('textbox');
    await user.type(field, 'x');
    expect(screen.getByRole('button', { name: t('player.nav.questionAnswered', { n: 3 }) })).toBeTruthy();
    await user.clear(field);
    await user.type(field, '   ');
    expect(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 3 }) })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('player.nav.next') }));
    const q4 = await question('Přiřaďte.');
    const select = within(q4).getByRole('combobox', {
      name: t('player.matching.select', { item: 'Trochanter major' }),
    });
    await user.selectOptions(select, 'm. gluteus medius');
    await user.selectOptions(select, t('player.matching.none'));
    expect(within(q4).getByText(t('player.state.unanswered'))).toBeTruthy();
    expect(screen.getByText(t('player.progress', { answered: 0, total: 6 }))).toBeTruthy();
  });

  it('#250: the whole option card is the label of its input – a click anywhere on it ticks and unticks, single choice too', async () => {
    vi.stubGlobal(
      'fetch',
      api({ 'PUT /api/attempts/a1/answers/q1': saving(), 'PUT /api/attempts/a1/answers/q2': saving() }).api,
    );
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    const radio = within(q1).getByRole('radio', { name: 'Tibia' });
    const radioCard = radio.closest('label')!;
    expect(radioCard.textContent).toBe('Tibia');
    await user.click(radioCard);
    expect((radio as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: t('player.nav.next') }));
    const q2 = await question('Které kosti jsou v noze?');
    const box = within(q2).getByRole('checkbox', { name: 'Ulna' }) as HTMLInputElement;
    const card = box.closest('label');
    expect(card, 'the card is a <label> around the checkbox').not.toBeNull();
    expect(card!.parentElement!.children).toHaveLength(3); // one card per option
    expect(card!.textContent).toBe('Ulna');
    // no nested interactive element in a card: the input is the only one
    expect(card!.querySelectorAll('input, button, a, select, textarea, [tabindex]')).toHaveLength(1);
    await user.click(card!);
    expect(box.checked).toBe(true);
    expect(card!.dataset['on']).toBe('true');
    await user.click(card!);
    expect(box.checked).toBe(false);
    // the keyboard is unchanged: Space on the focused checkbox toggles it
    box.focus();
    await user.keyboard(' ');
    expect(box.checked).toBe(true);
  });

  it('R2-2: an answer the server refused counts as not answered in the progress, the numbers and the summary', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q1': () => problem(422, 'ANSWER_INVALID') });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    expect(await within(q1).findByText(t('player.state.refused'))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 1 }) })).toBeTruthy();
    expect(screen.getByText(t('player.progress', { answered: 0, total: 6 }))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    expect(await screen.findByRole('button', { name: t('player.summary.goTo', { n: 1 }) })).toBeTruthy();
  });

  it('matching with selects and ordering with Up/Down buttons, all by keyboard', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q4': saving(), 'PUT /api/attempts/a1/answers/q5': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 4 }) }));
    const q4 = await question('Přiřaďte.');
    await user.selectOptions(
      within(q4).getByRole('combobox', { name: t('player.matching.select', { item: 'Trochanter major' }) }),
      'm. gluteus medius',
    );
    expect(within(q4).getByText(t('player.state.partial', { done: 1, total: 2 }))).toBeTruthy();
    await waitFor(() =>
      expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q4')[0]?.body).toEqual({
        clientSeq: 1,
        answer: { type: 'MATCHING', matches: { l1: 'r1' } },
      }),
    );

    await user.click(screen.getByRole('button', { name: t('player.nav.next') }));
    const q5 = await question('Seřaďte od hlavy.');
    within(q5)
      .getByRole('button', { name: t('player.ordering.up', { item: 'Hlavice' }) })
      .focus();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')[0]?.body).toEqual({
        clientSeq: 1,
        answer: { type: 'ORDERING', order: ['o1', 'o3', 'o2'] },
      }),
    );
    expect(within(q5).getByRole('status').textContent).toBe(
      t('player.ordering.moved', { item: 'Hlavice', position: 1, total: 3 }),
    );
  });

  it('ASM-026 (#250): a visited ordering question is answered when the student leaves it – the order shown is saved; no confirm button', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q5': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    expect(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 5 }) })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 5 }) }));
    const q5 = await question('Seřaďte od hlavy.');
    expect(within(q5).queryByRole('button', { name: /Potvrdit/ })).toBeNull();
    expect(within(q5).getByText(t('player.state.unanswered'))).toBeTruthy(); // open, not left yet
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: t('player.nav.next') }));
    await question('Označte oblast.');
    await waitFor(() =>
      expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5').map((c) => c.body)).toEqual([
        { clientSeq: 1, answer: { type: 'ORDERING', order: ['o3', 'o1', 'o2'] } }, // exactly the order on screen
      ]),
    );
    expect(screen.getByRole('button', { name: t('player.nav.questionAnswered', { n: 5 }) })).toBeTruthy();
    // back and away again without a change: nothing new is sent
    await user.click(screen.getByRole('button', { name: t('player.nav.previous') }));
    await question('Seřaďte od hlavy.');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    expect(
      await screen.findByRole('heading', { level: 2, name: t('player.summary.missingTitle', { count: 5 }) }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('player.summary.goTo', { n: 5 }) })).toBeNull();
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')).toHaveLength(1);
  });

  it('ASM-026 (#250): a stored partial order is shown completed – leaving saves exactly what was shown', async () => {
    const fake = api({
      'POST /api/attempts': () =>
        json(
          attempt({ savedAnswers: [{ questionId: 'q5', savedSeq: 2, answer: { type: 'ORDERING', order: ['o1'] } }] }),
          201,
        ),
      'PUT /api/attempts/a1/answers/q5': saving(),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionAnswered', { n: 5 }) }));
    const q5 = await question('Seřaďte od hlavy.');
    expect(
      within(q5)
        .getAllByRole('listitem')
        .map((li) => li.textContent?.replace(/[↑↓]/g, '')),
    ).toEqual(['1.Hlavice', '2.Tělo', '3.Krček']);
    await user.click(screen.getByRole('button', { name: t('player.nav.previous') }));
    await question('Přiřaďte.');
    await waitFor(() =>
      expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5').map((c) => c.body)).toEqual([
        { clientSeq: 3, answer: { type: 'ORDERING', order: ['o1', 'o3', 'o2'] } },
      ]),
    );
  });

  it('ASM-026 (#250): leaving an ordering question by the header "Odeslat kvíz" or a number also saves it; one never opened stays unanswered', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q5': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    expect(await screen.findByRole('button', { name: t('player.summary.goTo', { n: 5 }) })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('player.summary.goTo', { n: 5 }) }));
    await question('Seřaďte od hlavy.');
    await user.click(screen.getByRole('button', { name: t('player.submit.button') }));
    expect(
      await screen.findByRole('heading', { level: 2, name: t('player.summary.missingTitle', { count: 5 }) }),
    ).toBeTruthy();
    await waitFor(() => expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')).toHaveLength(1));
  });

  it('ASM-014: leaving the question by any means sends what was typed (even without leaving the field)', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q3': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 3 }) }));
    await user.type(within(await question('Jak se jmenuje stehenní kost?')).getByRole('textbox'), 'femur');
    // A click event without a focus change (no blur): only the question's unmount can send the draft.
    fireEvent.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 4 }) }));
    await waitFor(() =>
      expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q3')[0]?.body).toEqual({
        clientSeq: 1,
        answer: { type: 'OPEN_TEXT', text: 'femur' },
      }),
    );
  });

  it('#39: after moving to another question the focus is on its legend', async () => {
    vi.stubGlobal('fetch', api().api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.next') }));
    await question('Které kosti jsou v noze?');
    expect(document.activeElement?.tagName).toBe('LEGEND');
    expect(document.activeElement?.textContent).toContain('Které kosti jsou v noze?');
  });

  it('#41: the texture question is answered by letter with the keyboard alone, the model highlights it', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q6': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 6 }) }));
    const q6 = await question('Označte oblast.');
    const letters = within(q6).getByRole('group', { name: t('player.texture.letters') });
    within(letters)
      .getByRole('radio', { name: t('player.texture.letter', { letter: 'A' }) })
      .focus();
    await user.keyboard('{ArrowRight}'); // radio group: arrows move and select
    await waitFor(() =>
      expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q6').at(-1)?.body).toEqual({
        clientSeq: expect.any(Number),
        answer: { type: 'TEXTURE_CLICK', letter: 'B' },
      }),
    );
    expect(within(q6).getByText(t('player.texture.selected', { letter: 'B' }))).toBeTruthy();
    expect((await within(q6).findByTestId('viewer')).dataset['highlighted']).toBe('B');
    expect(viewerProps.last?.['areaLabels']).toBe('letters');
    expect(viewerProps.last?.['areaList']).toBe('hidden'); // one letter control on the page: the radios (M3-9 follow-up)
    expect(viewerProps.last).not.toHaveProperty('correctArea'); // nothing of a key during the attempt
    // #251: the question's texture is shown and the selection drawn on it – never switched to another texture.
    expect(viewerProps.last?.['activeTextureId']).toBe('t-oblasti');
    expect(viewerProps.last?.['highlightOn']).toBe('shown');
  });

  it('#41: clicking an area on the model picks its letter', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q6': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 6 }) }));
    const q6 = await question('Označte oblast.');
    await user.click(await within(q6).findByRole('button', { name: 'model-C' }));
    expect(
      (within(q6).getByRole('radio', { name: t('player.texture.letter', { letter: 'C' }) }) as HTMLInputElement)
        .checked,
    ).toBe(true);
  });

  it('AN-7 (R81): a click on the model goes to T2 as an area-select of this quiz; a letter radio does not', async () => {
    learning.pushed = [];
    learning.collector = { push: (e) => void learning.pushed.push(e) };
    const fake = api({ 'PUT /api/attempts/a1/answers/q6': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 6 }) }));
    const q6 = await question('Označte oblast.');
    await user.click(await within(q6).findByRole('button', { name: 'model-C' }));
    await user.click(within(q6).getByRole('radio', { name: t('player.texture.letter', { letter: 'A' }) }));
    expect(learning.pushed).toEqual([
      {
        kind: 'area-select',
        modelId: 'm1',
        textureId: 't-oblasti',
        uv: [0.123, 0.5],
        context: 'quiz',
        quizId: 'quiz1',
      },
    ]);
  });

  it('R48: without connection the save is kept and retried, with a banner', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q1': () => Promise.reject(new TypeError('Failed to fetch')) });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    expect(await screen.findByText(t('player.offline.title'))).toBeTruthy();
    expect(within(q1).getByText(t('player.save.retrying'))).toBeTruthy();
    // A polite status, not an alert that interrupts at every retry (DEVCR-M3-9 NIT-5).
    expect(screen.getByText(t('player.offline.title')).closest('[aria-live]')?.getAttribute('aria-live')).toBe(
      'polite',
    );
  });

  it("M12: the open answer takes at most 1000 characters (R42), the server's limit", async () => {
    vi.stubGlobal('fetch', api().api);
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    fireEvent.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 3 }) }));
    const field = within(await question('Jak se jmenuje stehenní kost?')).getByRole('textbox');
    expect(field.getAttribute('maxlength')).toBe('1000');
  });

  it('ASM-047: a save after the attempt was closed shows the closing and leads to the result', async () => {
    vi.stubGlobal(
      'fetch',
      api({ 'PUT /api/attempts/a1/answers/q1': () => problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r7' } }) })
        .api,
    );
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('player.closed.show') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r7'));
  });

  it('S12: texts of the quiz are plain text, never HTML', async () => {
    const hostile = '<img src=x onerror="window.__pwned=1">KANAREK-1';
    vi.stubGlobal(
      'fetch',
      api({
        'POST /api/attempts': () =>
          json(
            attempt({
              questions: [
                {
                  ...(questions[0] as SingleChoiceAttemptQuestion),
                  questionText: hostile,
                  options: [
                    { itemId: 'a1', text: '<b>tučně</b>' },
                    { itemId: 'a2', text: 'x' },
                  ],
                },
              ],
            }),
            201,
          ),
      }).api,
    );
    const { container } = render(remote(i18n, PATH));
    expect(await screen.findByText(hostile)).toBeTruthy();
    expect(screen.getByText('<b>tučně</b>')).toBeTruthy();
    expect(container.querySelector('img, b')).toBeNull();
  });
});

describe('summary and submission (ASM-024, ASM-025, ASM-022)', () => {
  it('ASM-024: the summary lists unanswered questions with links back; "Opravdu odeslat" sends', async () => {
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': saving(),
      'POST /api/attempts/a1/submit': () => json(result(), 201),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await user.click(screen.getByRole('button', { name: t('player.submit.button') }));
    expect(
      await screen.findByRole('heading', { level: 2, name: t('player.summary.missingTitle', { count: 5 }) }),
    ).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Otázka \d$/ }).map((b) => b.textContent)).toEqual([
      'Otázka 2',
      'Otázka 3',
      'Otázka 4',
      'Otázka 5',
      'Otázka 6',
    ]);
    expect(submitCalls(fake)).toHaveLength(0);
    // A link back to a missing question, answer it, the list shrinks (ASM-025).
    await user.click(screen.getByRole('button', { name: 'Otázka 2' }));
    const q2 = await question('Které kosti jsou v noze?');
    expect(q2).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    expect(submitCalls(fake)).toHaveLength(1);
  });

  it('ASM-025: with everything answered the summary says so and the button is "Odeslat kvíz"', async () => {
    const all = questions.map((q) => ({
      questionId: q.questionId,
      savedSeq: 1,
      answer:
        q.type === 'SINGLE_CHOICE'
          ? { type: 'SINGLE_CHOICE' as const, itemId: 'a1' }
          : q.type === 'MULTIPLE_CHOICE'
            ? { type: 'MULTIPLE_CHOICE' as const, itemIds: ['b1'] }
            : q.type === 'OPEN_TEXT'
              ? { type: 'OPEN_TEXT' as const, text: 'femur' }
              : q.type === 'MATCHING'
                ? { type: 'MATCHING' as const, matches: { l1: 'r1', l2: 'r2' } }
                : q.type === 'ORDERING'
                  ? { type: 'ORDERING' as const, order: ['o1', 'o2', 'o3'] }
                  : { type: 'TEXTURE_CLICK' as const, letter: 'A' },
    }));
    vi.stubGlobal('fetch', api({ 'POST /api/attempts': () => json(attempt({ savedAnswers: all }), 201) }).api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    expect(
      await screen.findByRole('heading', { level: 2, name: t('player.summary.doneTitle', { count: 6 }) }),
    ).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: t('player.nav.label') });
    expect(
      within(nav)
        .getAllByRole('button')
        .filter((b) => b.dataset['done'] !== undefined),
    ).toHaveLength(6);
    expect(screen.getAllByRole('button', { name: t('player.submit.button') })).toHaveLength(1);
  });

  it('ASM-022: a failed submission keeps the answers and lets the student send again', async () => {
    let fail = true;
    const fake = api({
      'POST /api/attempts/a1/submit': () => (fail ? problem(503, 'SERVICE_UNAVAILABLE') : json(result(), 201)),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    expect(await screen.findByText(t('player.submit.failedTitle'))).toBeTruthy();
    fail = false;
    const again = screen.getAllByRole('button', { name: t('player.submit.again') });
    await user.click(again[0]!);
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    expect(submitCalls(fake)).toHaveLength(2);
  });
});

describe('the attempt never shows a key', () => {
  it('S1: nothing of the key reaches the page during the attempt (no correct answer, no area name)', async () => {
    vi.stubGlobal('fetch', api().api);
    const { container } = render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    fireEvent.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 6 }) }));
    await question('Označte oblast.');
    await act(async () => undefined);
    expect(container.textContent).not.toMatch(/KANAREK|Správn/);
  });
});

describe('offline queue (R65, #137)', () => {
  // `delay: null`: user-event leaves no idle window between its steps in which a network retry of these tests (real
  // timers) would update the page outside act (DEVCR NIT-8).
  // The page under test is the tab `tab-2`; records of an earlier load or another tab are seeded as `tab-1` (#234).
  const KEY = queueKey('bart-sub', 'a1', 'tab-2');
  beforeEach(() => void vi.spyOn(queueBackend, 'tabId').mockReturnValue('tab-2'));
  const femur = { type: 'SINGLE_CHOICE', itemId: 'a1' } as const;
  const tibia = { type: 'SINGLE_CHOICE', itemId: 'a2' } as const;
  const running = (remaining: number) => ({
    quizId: 'quiz1',
    attemptsUsed: 1,
    maxAttempts: null,
    running: {
      ...timing(remaining),
      attemptId: 'a1',
      quizId: 'quiz1',
      number: 1,
      state: 'in-progress',
      questionCount: 6,
      answeredCount: 1,
      resultId: null,
    },
  });
  const notRunning = { quizId: 'quiz1', attemptsUsed: 1, maxAttempts: null, running: null };
  /** A record as the page writes it: the device clock anchored on the fixtures' server time. */
  const stored = (entries: QueueRecord['entries'], tabId = 'tab-1'): QueueRecord => ({
    key: queueKey('bart-sub', 'a1', tabId),
    userId: 'bart-sub',
    attemptId: 'a1',
    tabId,
    quizId: 'quiz1',
    deadline: timing(900).deadline,
    skewMs: Date.parse(timing(900).serverNow) - Date.now(),
    updatedAt: Date.now(),
    entries,
  });
  const goOnline = () => act(() => void window.dispatchEvent(new Event('online')));
  const continueAttempt = async (user: ReturnType<typeof userEvent.setup>) =>
    user.click(await screen.findByRole('button', { name: t('player.resume.continue') }));
  /**
   * A server that holds what was saved (ASM-054: only a higher clientSeq replaces): the attempt read returns it, so a
   * replay after "Pokračovat" sends only what the resume screen did not deliver (#384).
   */
  const server = (savedAnswers: SavedAnswer[] = [], remaining = 900) => {
    const saved = new Map(savedAnswers.map((s) => [s.questionId, s]));
    return {
      saved,
      read: () => json(attempt({ ...timing(remaining), savedAnswers: [...saved.values()] })),
      save: (call: FakeCall) => {
        const questionId = call.path.split('/').pop()!;
        const body = call.body as AnswerSave;
        if (body.clientSeq > (saved.get(questionId)?.savedSeq ?? 0))
          saved.set(questionId, { questionId, savedSeq: body.clientSeq, answer: body.answer });
        return json({ ...timing(remaining), questionId, savedSeq: saved.get(questionId)!.savedSeq });
      },
    };
  };
  const puts = (fake: ReturnType<typeof fakeApi>, questionId: string) =>
    fake.callsTo('PUT', `/api/attempts/a1/answers/${questionId}`);

  it('ASM-062: an answer saved while offline waits in the queue under user + attempt and goes at once on `online`', async () => {
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let online = false;
    const save = saving();
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': (call) =>
        online ? save(call) : Promise.reject(new TypeError('Failed to fetch')),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    expect(await screen.findByText(t('player.offline.title'))).toBeTruthy();
    expect(screen.getByText(new RegExp(t('player.offline.pending', { count: 1 })))).toBeTruthy();
    await waitFor(() => expect(store.records.get(KEY)?.entries).toEqual({ q1: { answer: femur, seq: 1 } }));
    // No token, no result, nothing but the answers and the attempt's timing.
    expect(Object.keys(store.records.get(KEY)!).sort()).toEqual(
      ['attemptId', 'deadline', 'entries', 'key', 'quizId', 'skewMs', 'tabId', 'updatedAt', 'userId'].sort(),
    );
    const before = fake.callsTo('PUT', '/api/attempts/a1/answers/q1').length;
    online = true;
    await goOnline(); // not after the backoff (1 s+): right now
    await waitFor(() => expect(within(q1).getByText(t('player.save.saved'))).toBeTruthy());
    const puts = fake.callsTo('PUT', '/api/attempts/a1/answers/q1');
    expect(puts.length).toBe(before + 1);
    expect((puts.at(-1)!.body as AnswerSave).clientSeq).toBe(1); // the same change again (idempotent)
    await waitFor(() => expect(store.records.has(KEY)).toBe(false));
    expect(screen.queryByText(t('player.offline.title'))).toBeNull();
  });

  it('ASM-062: reopened (reload, closed tab) the queued answer is back and sent again with its own clientSeq', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 4 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const srv = server([{ questionId: 'q1', savedSeq: 3, answer: tibia }]);
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': srv.read,
      'PUT /api/attempts/a1/answers/q1': srv.save,
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    // #384: the resume screen sends it already; "Pokračovat" then has nothing left to send.
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1));
    expect(puts(fake, 'q1')[0]!.body).toEqual({ clientSeq: 4, answer: femur });
    await continueAttempt(user);
    const q1 = await question('Která kost je nejdelší?');
    await waitFor(() =>
      expect((within(q1).getByRole('radio', { name: 'Femur' }) as HTMLInputElement).checked).toBe(true),
    );
    await waitFor(() => expect(store.records.has(KEY)).toBe(false));
    expect(puts(fake, 'q1')).toHaveLength(1);
  });

  it('ASM-062 (#384): an answer the resume screen could not deliver is restored and sent again at "Pokračovat"', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 4 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let online = false;
    const srv = server([{ questionId: 'q1', savedSeq: 3, answer: tibia }]);
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': srv.read,
      'PUT /api/attempts/a1/answers/q1': (call) => (online ? srv.save(call) : Promise.reject(new TypeError('x'))),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1)); // tried on the resume screen, no connection
    online = true;
    await continueAttempt(user);
    const q1 = await question('Která kost je nejdelší?');
    // The player restores it and sends it again with its own clientSeq (the replay of the page load is unchanged).
    await waitFor(() =>
      expect((within(q1).getByRole('radio', { name: 'Femur' }) as HTMLInputElement).checked).toBe(true),
    );
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(2));
    expect(puts(fake, 'q1')[1]!.body).toEqual({ clientSeq: 4, answer: femur });
    await waitFor(() => expect(store.records.has(KEY)).toBe(false));
  });

  it('#234: two tabs left answers offline – both are sent again, merged by the highest seq, and taken over by this tab', async () => {
    const tibiaNew = { type: 'SINGLE_CHOICE', itemId: 'a3' } as const;
    const store = memoryStore([
      stored({ q1: { answer: femur, seq: 2 } }, 'tab-1'),
      stored(
        { q1: { answer: tibiaNew, seq: 4 }, q2: { answer: { type: 'MULTIPLE_CHOICE', itemIds: ['b1'] }, seq: 1 } },
        'tab-3',
      ),
    ]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const srv = server([{ questionId: 'q1', savedSeq: 1, answer: tibia }]);
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': srv.read,
      'PUT /api/attempts/a1/answers/q1': srv.save,
      'PUT /api/attempts/a1/answers/q2': srv.save,
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    // #384: sent from the resume screen already, merged the same way.
    await waitFor(() => expect(puts(fake, 'q2')).toHaveLength(1));
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1));
    expect(puts(fake, 'q1')[0]!.body).toEqual({ clientSeq: 4, answer: tibiaNew });
    await continueAttempt(user);
    await question('Která kost je nejdelší?');
    // Taken over by this tab at "Pokračovat" (nothing left to send: the record of this tab is deleted too).
    await waitFor(() => expect(store.records.size).toBe(0));
    expect(puts(fake, 'q1')).toHaveLength(1);
    expect(puts(fake, 'q2')).toHaveLength(1);
  });

  it('#234: answers another tab wrote after this page loaded (before "Pokračovat") are merged, not deleted', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 2 } }, 'tab-1')]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const srv = server();
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': srv.read,
      'PUT /api/attempts/a1/answers/q1': srv.save,
      'PUT /api/attempts/a1/answers/q2': srv.save,
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    const button = await screen.findByRole('button', { name: t('player.resume.continue') });
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1)); // #384: sent from the resume screen
    // The other tab (still open) records one more offline answer while this page shows the resume question.
    await store.put(
      stored(
        { q1: { answer: femur, seq: 2 }, q2: { answer: { type: 'MULTIPLE_CHOICE', itemIds: ['b1'] }, seq: 1 } },
        'tab-1',
      ),
    );
    await user.click(button);
    await question('Která kost je nejdelší?');
    await waitFor(() => expect(puts(fake, 'q2')).toHaveLength(1));
    await waitFor(() => expect(store.records.size).toBe(0)); // merged into this tab's record, then nothing to send
    expect(puts(fake, 'q1')).toHaveLength(1);
  });

  it('#384, ASM-062: the resume screen sends the queued answers at once – no "Pokračovat" – and says how many wait', async () => {
    const choice: StudentAnswer = { type: 'MULTIPLE_CHOICE', itemIds: ['b1'] };
    const store = memoryStore([stored({ q1: { answer: femur, seq: 4 }, q2: { answer: choice, seq: 1 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const srv = server([{ questionId: 'q1', savedSeq: 3, answer: tibia }]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = api({
      'GET /api/attempts': () => {
        const state = running(600);
        return json({ ...state, running: { ...state.running, answeredCount: srv.saved.size } });
      },
      'GET /api/attempts/a1': srv.read,
      'PUT /api/attempts/a1/answers/q1': async (call) => {
        await gate;
        return srv.save(call);
      },
      'PUT /api/attempts/a1/answers/q2': srv.save,
    });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    expect(await screen.findByRole('heading', { level: 2, name: t('player.resume.title') })).toBeTruthy();
    expect(await screen.findByText(t('player.resume.waiting', { count: 2 }))).toBeTruthy();
    expect(screen.getByText(t('player.resume.text', { answered: 1, total: 6 }))).toBeTruthy();
    await act(async () => release());
    expect(await screen.findByText(t('player.resume.sent', { count: 2 }))).toBeTruthy();
    expect(screen.queryByText(t('player.resume.waiting', { count: 1 }))).toBeNull();
    expect(puts(fake, 'q1')[0]!.body).toEqual({ clientSeq: 4, answer: femur });
    expect(puts(fake, 'q2')[0]!.body).toEqual({ clientSeq: 1, answer: choice });
    // The count of answered questions is the server's again, after the delivery.
    expect(await screen.findByText(t('player.resume.text', { answered: 2, total: 6 }))).toBeTruthy();
    // Still the resume question: nothing was started or opened for the student.
    expect(screen.getByRole('button', { name: t('player.resume.continue') })).toBeTruthy();
    expect(fake.callsTo('POST', '/api/attempts')).toHaveLength(0);
  });

  it('#384: without connection on the resume screen the answer waits (and says so) and goes on `online`, still without "Pokračovat"', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 4 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let online = false;
    const offline = () => Promise.reject(new TypeError('Failed to fetch'));
    const srv = server();
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': () => (online ? srv.read() : offline()),
      'PUT /api/attempts/a1/answers/q1': (call) => (online ? srv.save(call) : offline()),
    });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('player.resume.waiting', { count: 1 }))).toBeTruthy();
    expect(puts(fake, 'q1')).toHaveLength(0);
    online = true;
    await goOnline();
    expect(await screen.findByText(t('player.resume.sent', { count: 1 }))).toBeTruthy();
    expect(puts(fake, 'q1')).toHaveLength(1);
    expect(srv.saved.get('q1')).toEqual({ questionId: 'q1', savedSeq: 4, answer: femur });
    expect(screen.getByRole('button', { name: t('player.resume.continue') })).toBeTruthy();
  });

  it('#384 (DEVCR MAJOR-1): a later `online` with the server unreachable does not claim a delivered answer waits again', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 4 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let up = true;
    const srv = server();
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': () => (up ? srv.read() : Promise.reject(new TypeError('Failed to fetch'))),
      'PUT /api/attempts/a1/answers/q1': srv.save,
    });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('player.resume.sent', { count: 1 }))).toBeTruthy();
    expect(srv.saved.get('q1')?.savedSeq).toBe(4);
    up = false;
    const reads = fake.callsTo('GET', '/api/attempts/a1').length;
    await goOnline();
    await waitFor(() => expect(fake.callsTo('GET', '/api/attempts/a1').length).toBe(reads + 1));
    await act(async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });
    // The answer is on the server: the status keeps saying so.
    expect(screen.queryByText(t('player.resume.waiting', { count: 1 }))).toBeNull();
    expect(screen.getByText(t('player.resume.sent', { count: 1 }))).toBeTruthy();
  });

  it('#384 (DEVCR MINOR-2): `online` twice during a delivery – passes never overlap, one PUT, counted once', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 4 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const srv = server();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': srv.read,
      'PUT /api/attempts/a1/answers/q1': async (call) => {
        await gate;
        return srv.save(call);
      },
    });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1));
    await goOnline();
    await goOnline();
    await act(async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });
    expect(puts(fake, 'q1')).toHaveLength(1); // the first pass is still waiting for its PUT
    await act(async () => release());
    expect(await screen.findByText(t('player.resume.sent', { count: 1 }))).toBeTruthy();
    // One more pass ran after the first (it found nothing to send).
    await waitFor(() => expect(fake.callsTo('GET', '/api/attempts/a1').length).toBeGreaterThanOrEqual(2));
    await act(async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });
    expect(puts(fake, 'q1')).toHaveLength(1);
    expect(screen.getByText(t('player.resume.sent', { count: 1 }))).toBeTruthy();
  });

  it('#384 (DEVCR MINOR-1): a replay the server ignores (it holds a newer answer) is not reported as sent, nor as waiting', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 4 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': () => json(attempt({ savedAnswers: [{ questionId: 'q1', savedSeq: 3, answer: tibia }] })),
      // another tab saved seq 6 meanwhile: this replay changes nothing
      'PUT /api/attempts/a1/answers/q1': () => json({ ...timing(600), questionId: 'q1', savedSeq: 6 }),
    });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1));
    // The delivery pass ends with the server's state read again.
    await waitFor(() => expect(fake.callsTo('GET', '/api/attempts').length).toBe(2));
    await act(async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });
    expect(screen.queryByText(t('player.resume.waiting', { count: 1 }))).toBeNull();
    expect(screen.queryByText(t('player.resume.sent', { count: 1 }))).toBeNull();
  });

  it('#384, ASM-063: a queued answer refused as closed on the resume screen – the page names it as not counted', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 1 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let closed = false;
    const fake = api({
      'GET /api/attempts': () => json(running(10)),
      'GET /api/attempts/a1': () =>
        json(
          closed ? attempt({ ...timing(0), state: 'closed', resultId: 'r5', savedAnswers: [] }) : attempt(timing(10)),
        ),
      'PUT /api/attempts/a1/answers/q1': () => {
        closed = true;
        return problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r5' } });
      },
    });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    expect(await screen.findByRole('heading', { level: 2, name: t('player.lost.title') })).toBeTruthy();
    expect(screen.getByText(t('player.lost.list', { count: 1, numbers: '1' }))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('player.lost.show') }).getAttribute('href')).toBe('/quizzes/results/r5');
    await waitFor(() => expect(store.records.size).toBe(0));
    expect(fake.callsTo('POST', '/api/attempts')).toHaveLength(0);
  });

  it('#385: "Pokračovat" on an attempt that closed with a queued answer not counted – the focus goes to the lost card\'s heading', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 1 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let closed = false;
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': () =>
        json(closed ? attempt({ ...timing(0), state: 'closed', resultId: 'r5', savedAnswers: [] }) : attempt()),
      // No connection on the resume screen: the answer still waits when the student continues.
      'PUT /api/attempts/a1/answers/q1': () => Promise.reject(new TypeError('Failed to fetch')),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    const button = await screen.findByRole('button', { name: t('player.resume.continue') });
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1));
    closed = true;
    button.focus();
    await user.keyboard('{Enter}');
    const heading = await screen.findByRole('heading', { level: 2, name: t('player.lost.title') });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('#385: "Pokračovat" whose read fails – the focus goes to the error notice, not to <body>', async () => {
    vi.spyOn(queueBackend, 'open').mockReturnValue(memoryStore());
    let failing = false;
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': () => (failing ? problem(400, 'BAD_REQUEST') : json(attempt())),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    const button = await screen.findByRole('button', { name: t('player.resume.continue') });
    failing = true;
    button.focus();
    await user.keyboard('{Enter}');
    const notice = await screen.findByText(t('player.loadFailed'));
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement?.contains(notice)).toBe(true);
    expect(notice.closest('[role="alert"]')).toBeNull();
  });

  /** The resume screen finds the attempt closed by itself (`online`), with a queued answer it does not hold. */
  const closesOnline = () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 1 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let closed = false;
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': () =>
        json(closed ? attempt({ ...timing(0), state: 'closed', resultId: 'r5', savedAnswers: [] }) : attempt()),
      'PUT /api/attempts/a1/answers/q1': () =>
        closed
          ? problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r5' } })
          : Promise.reject(new TypeError('Failed to fetch')),
    });
    vi.stubGlobal('fetch', fake.api);
    return { fake, close: () => void (closed = true) };
  };

  it('#385 (DEVCR MINOR-7): the resume screen closing by itself does not take the focus from where the student has it', async () => {
    const { fake, close } = closesOnline();
    const outside = document.body.appendChild(document.createElement('button'));
    try {
      render(remote(i18n, PATH));
      await screen.findByRole('button', { name: t('player.resume.continue') });
      await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1));
      outside.focus();
      close();
      await goOnline();
      expect(await screen.findByRole('heading', { level: 2, name: t('player.lost.title') })).toBeTruthy();
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
  });

  it('#385 (DEVCR MINOR-7): the resume screen closing by itself with the focus gone with it moves the focus to the lost card', async () => {
    const { fake, close } = closesOnline();
    render(remote(i18n, PATH));
    await screen.findByRole('button', { name: t('player.resume.continue') });
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1));
    // The focus is on the resume screen (its link back), which the lost card replaces.
    screen.getByRole('link', { name: t('common.backToQuiz') }).focus();
    close();
    await goOnline();
    const heading = await screen.findByRole('heading', { level: 2, name: t('player.lost.title') });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('#384, ASM-010: the resume screen counts down; past the deadline it says the time is up and "Pokračovat" shows the end dialog', async () => {
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    vi.spyOn(queueBackend, 'open').mockReturnValue(memoryStore());
    const fake = api({
      'GET /api/attempts': () => json(running(130)),
      // past deadline + 15 s the server closes the attempt on this read (from the saved answers)
      'GET /api/attempts/a1': () => json(attempt({ ...timing(0), state: 'closed', resultId: 'r7' })),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    expect(await screen.findByText(t('player.resume.time', { time: '2:10' }))).toBeTruthy();
    now += 70_000;
    expect(await screen.findByText(t('player.resume.time', { time: '1:00' }), {}, { timeout: 3000 })).toBeTruthy();
    now += 60_000;
    expect(await screen.findByText(t('player.resume.timeUp'), {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByText(/Čas běží dál/)).toBeNull();
    await continueAttempt(user);
    const dialog = await screen.findByRole('alertdialog', { name: t('player.closed.title') });
    expect(within(dialog).getByText(t('player.closed.text'))).toBeTruthy();
    expect(currentLocation()).toBe(PATH);
    await user.click(within(dialog).getByRole('button', { name: t('player.closed.show') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r7'));
  }, 15_000); // real 1 s ticks of the resume screen (state-gated, no fixed sleep)

  it('ASM-062: a queued answer the server already has (or a newer one from another tab) is not sent again', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 3 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const fake = api({
      'GET /api/attempts': () => json(running(600)),
      'GET /api/attempts/a1': () => json(attempt({ savedAnswers: [{ questionId: 'q1', savedSeq: 5, answer: tibia }] })),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    await continueAttempt(user);
    const q1 = await question('Která kost je nejdelší?');
    expect((within(q1).getByRole('radio', { name: 'Tibia' }) as HTMLInputElement).checked).toBe(true);
    await act(async () => undefined);
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q1')).toHaveLength(0);
  });

  it('ASM-063, ASM-064: reopened after the attempt closed, the page names the answers not counted, starts nothing and forgets them', async () => {
    const store = memoryStore([
      stored({ q1: { answer: femur, seq: 2 }, q2: { answer: { type: 'MULTIPLE_CHOICE', itemIds: ['b1'] }, seq: 1 } }),
    ]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const fake = api({
      'GET /api/attempts': () => json(notRunning),
      'GET /api/attempts/a1': () =>
        json(
          attempt({
            ...timing(0),
            state: 'closed',
            resultId: 'r5',
            // q2 arrived in time (same answer, the server's key order); q1 never did
            savedAnswers: [{ questionId: 'q2', savedSeq: 1, answer: { itemIds: ['b1'], type: 'MULTIPLE_CHOICE' } }],
          }),
        ),
    });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    expect(await screen.findByRole('heading', { level: 2, name: t('player.lost.title') })).toBeTruthy();
    expect(screen.getByText(t('player.lost.list', { count: 1, numbers: '1' }))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('player.lost.show') }).getAttribute('href')).toBe('/quizzes/results/r5');
    expect(fake.callsTo('POST', '/api/attempts')).toHaveLength(0);
    await waitFor(() => expect(store.records.size).toBe(0));
    // #385: a lost card of a plain load leaves the focus alone (nothing the student pressed went away).
    expect(document.activeElement).toBe(document.body);
    expect(screen.getByRole('heading', { level: 2, name: t('player.lost.title') }).hasAttribute('tabindex')).toBe(
      false,
    );
  });

  it('ASM-063: the time ran out offline; back online the late submission says which answers were not counted', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 1 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let online = false;
    const offline = () => Promise.reject(new TypeError('Failed to fetch'));
    const fake = api({
      'GET /api/attempts': () => json(running(0)),
      'GET /api/attempts/a1': () => json(attempt(timing(0))),
      'PUT /api/attempts/a1/answers/q1': offline,
      // past deadline + 15 s the server closes from the saved answers: q1 is not in the result
      'POST /api/attempts/a1/submit': () =>
        online
          ? json(
              result({
                id: 'r6',
                completion: 'expired',
                items: result().items.map((i) =>
                  i.questionId === 'q1' ? { ...i, outcome: 'unanswered', points: 0, answer: null } : i,
                ),
              }),
            )
          : offline(),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    await continueAttempt(user);
    await waitFor(() => expect(submitCalls(fake).length).toBeGreaterThan(0));
    expect((submitCalls(fake)[0]!.body as AttemptSubmit).answers).toEqual([{ questionId: 'q1', answer: femur }]);
    expect(store.records.has(KEY)).toBe(true); // still waiting: closing the tab now would not lose it
    online = true;
    const tries = submitCalls(fake).length;
    await goOnline();
    // Sent on the `online` event itself, not by the backoff timer (≥ 1 s): only microtasks have run since.
    await act(async () => {
      for (let i = 0; i < 50; i++) await Promise.resolve();
    });
    expect(submitCalls(fake).length).toBe(tries + 1);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(t('player.lost.list', { count: 1, numbers: '1' }))).toBeTruthy();
    expect(within(dialog).queryByText(t('player.expired.text'))).toBeNull();
    // #384: the failure of the offline tries does not stay under the dialog, nor does "Odeslat znovu".
    expect(screen.queryByText(t('player.submit.failedTitle'))).toBeNull();
    expect(screen.queryByRole('button', { name: t('player.submit.again') })).toBeNull();
    await waitFor(() => expect(store.records.has(KEY)).toBe(false));
  });

  it('#384: the time ran out offline and the attempt closed meanwhile (409) – the closing dialog, no send error under it', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 1 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let online = false;
    const offline = () => Promise.reject(new TypeError('Failed to fetch'));
    const fake = api({
      'GET /api/attempts': () => json(running(0)),
      'GET /api/attempts/a1': () =>
        online
          ? json(attempt({ ...timing(0), state: 'closed', resultId: 'r7', savedAnswers: [] }))
          : json(attempt(timing(0))),
      'PUT /api/attempts/a1/answers/q1': offline,
      'POST /api/attempts/a1/submit': () =>
        online ? problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r7' } }) : offline(),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    await continueAttempt(user);
    expect(await screen.findByText(t('player.submit.failedTitle'))).toBeTruthy();
    online = true;
    await goOnline();
    const dialog = await screen.findByRole('alertdialog', { name: t('player.closed.title') });
    expect(await within(dialog).findByTestId('uncounted')).toHaveProperty(
      'textContent',
      t('player.lost.list', { count: 1, numbers: '1' }),
    );
    expect(screen.queryByText(t('player.submit.failedTitle'))).toBeNull();
    expect(screen.queryByRole('button', { name: t('player.submit.again') })).toBeNull();
  });

  it('ASM-063: an automatic submission in time counts everything – no "not counted" notice', async () => {
    const store = memoryStore([stored({ q1: { answer: femur, seq: 1 } })]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const fake = api({
      'GET /api/attempts': () => json(running(0)),
      'GET /api/attempts/a1': () => json(attempt(timing(0))),
      'PUT /api/attempts/a1/answers/q1': saving(0),
      'POST /api/attempts/a1/submit': () => json(result({ id: 'r6', completion: 'submitted' })),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    await continueAttempt(user);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(t('player.expired.text'))).toBeTruthy();
    expect(within(dialog).queryByTestId('uncounted')).toBeNull();
  });

  it('ASM-064: the submission deletes the local record', async () => {
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let online = false;
    const save = saving();
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': (call) =>
        online ? save(call) : Promise.reject(new TypeError('Failed to fetch')),
      'POST /api/attempts/a1/submit': () => json(result(), 201),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await waitFor(() => expect(store.records.has(KEY)).toBe(true));
    online = true;
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    await waitFor(() => expect(store.records.has(KEY)).toBe(false));
  });

  it('ASM-047, ASM-063: a save refused as closed names the answer that did not make it', async () => {
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': () => problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r7' } }),
      'GET /api/attempts/a1': () => json(attempt({ ...timing(0), state: 'closed', resultId: 'r7', savedAnswers: [] })),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(await within(dialog).findByText(t('player.lost.list', { count: 1, numbers: '1' }))).toBeTruthy();
    await waitFor(() => expect(store.records.size).toBe(0));
  });

  /** q1 and q2 answered without connection (saves waiting for their retry). */
  const answerOffline = async (user: ReturnType<typeof userEvent.setup>) => {
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    fireEvent.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 2 }) }));
    const q2 = await question('Které kosti jsou v noze?');
    await user.click(within(q2).getByRole('checkbox', { name: 'Fibula' }));
    await within(q2).findByText(t('player.save.retrying'));
  };

  it('DEVCR MAJOR-2: after a 409 the dialog lists only answers the closed attempt does not hold (time is the reason)', async () => {
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let closed = false;
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': () => Promise.reject(new TypeError('Failed to fetch')),
      'PUT /api/attempts/a1/answers/q2': () =>
        closed
          ? problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r7' } })
          : Promise.reject(new TypeError('Failed to fetch')),
      // q1's first save did arrive (its response was lost): the closed attempt holds it, not q2
      'GET /api/attempts/a1': () =>
        json(
          attempt({
            ...timing(0),
            state: 'closed',
            resultId: 'r7',
            savedAnswers: [{ questionId: 'q1', savedSeq: 1, answer: femur }],
          }),
        ),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    await answerOffline(user);
    closed = true;
    await goOnline();
    const dialog = await screen.findByRole('alertdialog', { name: t('player.closed.title') });
    expect(await within(dialog).findByTestId('uncounted')).toHaveProperty(
      'textContent',
      t('player.lost.list', { count: 1, numbers: '2' }),
    );
    expect(within(dialog).getByText(t('player.lost.closed'))).toBeTruthy();
    await waitFor(() => expect(store.records.size).toBe(0));
  });

  it('DEVCR MAJOR-2: after a 409 with everything held, the plain closing text and no list', async () => {
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': () => problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r7' } }),
      'GET /api/attempts/a1': () =>
        json(
          attempt({
            ...timing(0),
            state: 'closed',
            resultId: 'r7',
            savedAnswers: [{ questionId: 'q1', savedSeq: 1, answer: femur }],
          }),
        ),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    const dialog = await screen.findByRole('alertdialog', { name: t('player.closed.title') });
    await waitFor(() => expect(store.records.size).toBe(0)); // the read has finished
    expect(within(dialog).getByText(t('player.closed.text'))).toBeTruthy();
    expect(within(dialog).queryByTestId('uncounted')).toBeNull();
  });

  it('DEVCR MAJOR-2, NIT-3: a resync that finds the attempt submitted elsewhere lists what it lacks, without blaming time', async () => {
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let submittedElsewhere = false;
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': () => Promise.reject(new TypeError('Failed to fetch')),
      'PUT /api/attempts/a1/answers/q2': () => Promise.reject(new TypeError('Failed to fetch')),
      'GET /api/attempts/a1': () =>
        submittedElsewhere
          ? json(
              attempt({
                state: 'submitted',
                resultId: 'r8',
                savedAnswers: [{ questionId: 'q1', savedSeq: 0, answer: femur }],
              }),
            )
          : json(attempt()),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    await answerOffline(user);
    submittedElsewhere = true;
    await act(async () => void window.dispatchEvent(new Event('focus')));
    const dialog = await screen.findByRole('alertdialog', { name: t('player.closed.title') });
    expect(within(dialog).getByTestId('uncounted').textContent).toBe(t('player.lost.list', { count: 1, numbers: '2' }));
    expect(within(dialog).getByText(t('player.lost.submitted'))).toBeTruthy();
    expect(within(dialog).queryByText(t('player.lost.closed'))).toBeNull();
    await waitFor(() => expect(store.records.size).toBe(0));
  });

  it('DEVCR MAJOR-2: when the closed attempt cannot be read, nothing is claimed and the record stays for the next visit', async () => {
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let reads = 0;
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': () => problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r7' } }),
      'GET /api/attempts/a1': () => {
        reads += 1;
        return problem(503, 'SERVICE_UNAVAILABLE');
      },
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    const dialog = await screen.findByRole('alertdialog', { name: t('player.closed.title') });
    await waitFor(() => expect(reads).toBeGreaterThan(0));
    await act(async () => undefined);
    expect(within(dialog).queryByTestId('uncounted')).toBeNull();
    expect(store.records.get(KEY)?.entries).toEqual({ q1: { answer: femur, seq: 1 } });
  });

  it('DEVCR NIT-2: without a local queue the offline banner keeps "do not close the page"; with one it says the browser keeps them', async () => {
    const offline = () => Promise.reject(new TypeError('Failed to fetch'));
    vi.spyOn(queueBackend, 'open').mockReturnValue(null);
    vi.stubGlobal('fetch', api({ 'PUT /api/attempts/a1/answers/q1': offline }).api);
    const user = userEvent.setup({ delay: null });
    const first = render(remote(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    expect(await screen.findByText(new RegExp(t('player.offline.text')))).toBeTruthy();
    expect(screen.queryByText(new RegExp(t('player.offline.kept')))).toBeNull();
    first.unmount();
    vi.spyOn(queueBackend, 'open').mockReturnValue(memoryStore());
    render(remote(i18n, PATH));
    const again = await question('Která kost je nejdelší?');
    await user.click(within(again).getByRole('radio', { name: 'Tibia' }));
    expect(await screen.findByText(new RegExp(t('player.offline.kept')))).toBeTruthy();
    expect(screen.queryByText(new RegExp(t('player.offline.text')))).toBeNull();
  });

  it('DEVCR R2-MAJOR-1: leaving the player inside the app keeps retrying – the answer reaches the server once online', async () => {
    // Fake timers that also advance on their own (Testing Library keeps working); the backoff is then driven exactly.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    try {
      vi.spyOn(queueBackend, 'open').mockReturnValue(null); // no IndexedDB: the retry in memory is all there is
      let online = false;
      const save = saving();
      const fake = api({
        'PUT /api/attempts/a1/answers/q1': (call) =>
          online ? save(call) : Promise.reject(new TypeError('Failed to fetch')),
      });
      vi.stubGlobal('fetch', fake.api);
      const user = userEvent.setup({ delay: null });
      const view = render(remote(i18n, PATH));
      const q1 = await question('Která kost je nejdelší?');
      await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
      expect(await screen.findByText(t('player.offline.title'))).toBeTruthy();
      view.unmount(); // e.g. a chapter link: no beforeunload inside the app
      online = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000); // past the first backoff (1 s), whatever is scheduled
      });
      const puts = () => fake.callsTo('PUT', '/api/attempts/a1/answers/q1');
      await waitFor(() => expect(puts().length).toBeGreaterThan(1));
      expect((puts().at(-1)!.body as AnswerSave).clientSeq).toBe(1); // the same change again (idempotent)
    } finally {
      vi.useRealTimers();
    }
  });

  it('DEVCR R3-MAJOR-1: the saver has the page handlers from the first commit, before any input or response can arrive', () => {
    vi.stubGlobal('fetch', api().api);
    const setEvents = vi.spyOn(AnswerSaver.prototype, 'setEvents');
    let atFirstLayout = -1;
    // A sibling after the player: its layout effect runs in the same commit, after the player's own layout effects and
    // before any passive effect – the moment a click (or an immediate 409) could already reach the saver.
    function Probe() {
      useLayoutEffect(() => {
        atFirstLayout = setEvents.mock.calls.length;
      }, []);
      return null;
    }
    render(
      <I18nextProvider i18n={i18n}>
        <AttemptView Page={Page} attempt={attempt()} onResult={() => undefined} />
        <Probe />
      </I18nextProvider>,
    );
    expect(atFirstLayout).toBeGreaterThan(0);
  });
});
