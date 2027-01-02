// @vitest-environment jsdom
// The attempt page as the student `bart` uses it (#89, R44, R48), against a fake assessment API at the fetch level.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sameContent } from '@mish/api-client';
import type { I18n } from '@mish/i18n';
import { getAuthClient } from '@mish/auth';
import { SIGN_OUT_CHECK_EVENT, type SignOutCheck } from '@mish/ui/leave-guard';
import { showToast, type ToastContent } from '@mish/ui/toast';
import { Submission } from '../../src/player/submission';
import type {
  AnswerSave,
  AttemptSubmit,
  SavedAnswer,
  SingleChoiceAttemptQuestion,
  StudentAnswer,
} from '@mish/api-client/assessment';
import { fakeAuth, tokensFor } from '../auth';
import { START_STATE } from '../../src/routes';
import { currentLocation, goTo, loadI18n, remote, started, warmUp } from '../render';
import { playerClock } from '../../src/player/countdown';
import { attempt, fakeApi, json, problem, questions, result, timing, type FakeCall } from './fakeApi';
import { memoryStore, queueBackend, queueKey, type QueueRecord } from '../../src/player/localQueue';
import { useLayoutEffect } from 'react';
import { I18nextProvider } from '@mish/i18n';
import { Page } from '../render';
import { AttemptView } from '../../src/player/AttemptView';
import { AnswerSaver } from '../../src/player/saves';

// #234: the toast entry is a light stand-in that loads the queue on the first toast; the notice is judged by the call.
// What is on the screen: a toast of an id replaces the one before, `closeToast` takes it back (the queue's own tests
// check that it does).
const toasts = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@mish/ui/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/ui/toast')>()),
  showToast: vi.fn((content: { id?: string; title: string }) => void toasts.set(content.id ?? content.title, content)),
  closeToast: vi.fn((id: string) => void toasts.delete(id)),
}));
const onScreen = () => [...toasts.values()] as ToastContent[];
const titles = () => onScreen().map((c) => c.title);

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
        <button type="button" onClick={() => (props['onFullscreenChange'] as (active: boolean) => void)(true)}>
          model-full
        </button>
        {props['fullscreenContent'] as import('react').ReactNode}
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
let auth: ReturnType<typeof fakeAuth>;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const PATH = '/quizzes/quiz1/attempt';

/** The save endpoint of a server that honours clientSeq (ASM-054) and answers with the time left. */
function saving(remaining: number | null = 900) {
  const saved = new Map<string, number>();
  return (call: FakeCall) => {
    const questionId = call.path.split('/').pop()!;
    const body = call.body as AnswerSave;
    if (body.clientSeq > (saved.get(questionId) ?? 0)) saved.set(questionId, body.clientSeq);
    return json({ ...timing(remaining), questionId, savedSeq: saved.get(questionId), stored: true });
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
  return screen.getByRole('group', { name: new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });
};
/** The first question of a continued attempt, which opens at the first one without an answer (#1057). */
const firstQuestion = async () => {
  const names = [t('player.nav.questionAnswered', { n: 1 }), t('player.nav.questionUnanswered', { n: 1 })];
  fireEvent.click(await screen.findByRole('button', { name: (name) => names.includes(name) }));
  return question('Která kost je nejdelší?');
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
  auth = fakeAuth(tokensFor('bart-sub', ['student'], 'Bart'));
  await auth.restore();
  vi.stubGlobal('fetch', api().api);
  await warmUp(i18n, PATH);
});
// The page's savers outlive the page on purpose (DEVCR-V11-3 R2-MAJOR-1: no stop on unmount), so a save of one test
// still waiting for its retry (1, 2, 4… s, real timers) would go to the fetch of a later test and be counted there.
// Every saver a page set up is stopped after its test: retries cancelled, late responses ignored.
const savers = new Set<AnswerSaver>();
beforeEach(() => {
  // A browser with WebGL 2 (jsdom has none): a question about areas offers its letters (#720).
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ getExtension: () => null } as never);
  toasts.clear();
  Submission.dropAll();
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
    render(started(i18n, PATH));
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
            passPercent: 80,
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
    render(started(i18n, PATH));
    expect(await screen.findByRole('heading', { level: 2, name: t('player.resume.title') })).toBeTruthy();
    expect(screen.getByText(t('player.resume.text', { answered: 4, total: 8 }))).toBeTruthy();
    expect(screen.getByText(t('result.passMark', { percent: '80 %' }))).toBeTruthy();
    expect(screen.getByText(t('player.resume.time', { time: '5:00' }))).toBeTruthy();
    expect(screen.getByText(t('player.resume.time', { time: '5 minut' }))).toBeTruthy(); // the same in words (#450)
    await user.click(screen.getByRole('button', { name: t('player.resume.continue') }));
    const q1 = await firstQuestion();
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
    const button = await screen.findByRole('button', { name: t('player.resume.continue') });
    button.focus();
    await user.keyboard('{Enter}');
    await question('Která kost je nejdelší?');
    await waitFor(() => expect(document.activeElement?.id).toBe('quiz-step'));
    expect(document.activeElement?.tagName).toBe('LEGEND');
  });

  const saved = (...ids: string[]) =>
    ids.map((questionId): SavedAnswer => ({
      questionId,
      savedSeq: 1,
      answer:
        questionId === 'q2' ? { type: 'MULTIPLE_CHOICE', itemIds: ['b1'] } : { type: 'SINGLE_CHOICE', itemId: 'a2' },
    }));
  const resumeWith = async (savedAnswers: SavedAnswer[]) => {
    vi.stubGlobal('fetch', resumable(() => json(attempt({ savedAnswers }))).api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await user.click(await screen.findByRole('button', { name: t('player.resume.continue') }));
  };

  it('#1057: a quiz continued later opens at the first question without an answer', async () => {
    await resumeWith(saved('q1', 'q2'));
    await question('Jak se jmenuje stehenní kost?');
    await waitFor(() => expect(document.activeElement?.id).toBe('quiz-step'));
  });

  it('#1057: with every question answered it opens at the summary', async () => {
    await resumeWith(
      questions.map((q) => ({
        questionId: q.questionId,
        savedSeq: 1,
        answer: { type: 'OPEN_TEXT', text: 'x' } as const,
      })),
    );
    expect(
      await screen.findByRole('heading', { name: t('player.summary.doneTitle', { count: questions.length }) }),
    ).toBeTruthy();
  });

  it('#385 D: an attempt started without the resume question leaves the focus where the navigation put it', async () => {
    vi.stubGlobal('fetch', api().api);
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    expect(document.activeElement?.id).not.toBe('quiz-step');
  });

  it('#385 D, #384: "Pokračovat v kvízu" on an attempt closed meanwhile puts the focus into the end dialog', async () => {
    vi.stubGlobal('fetch', resumable(() => json(attempt({ ...timing(0), state: 'closed', resultId: 'r7' }))).api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
    const button = await screen.findByRole('button', { name: t('player.resume.continue') });
    button.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('alertdialog', { name: t('player.closed.title') });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });

  it('a closed attempt (closed by the server on this read) goes straight to its result', async () => {
    vi.stubGlobal('fetch', api({ 'POST /api/attempts': () => json(attempt({ state: 'closed', resultId: 'r9' })) }).api);
    render(started(i18n, PATH));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r9'));
  });

  it.each([400, 403, 404, 410])(
    '#993: a start refused with %s is the page of content that cannot be opened, with joining by a code',
    async (status) => {
      vi.stubGlobal('fetch', api({ 'POST /api/attempts': () => problem(status, 'NOT_FOUND') }).api);
      render(started(i18n, PATH));
      const name = i18n.t('common:unavailable.title');
      expect(await screen.findByRole('heading', { level: 1, name })).toBeTruthy();
      expect(screen.getByRole('link', { name: i18n.t('common:unavailable.join') })).toBeTruthy();
      expect(screen.queryByText(t('player.loadFailed'))).toBeNull();
    },
  );

  it('#993: a load that failed is read again by "Zkusit znovu", with the keyboard on the page then', async () => {
    let down = true;
    vi.stubGlobal(
      'fetch',
      api({
        'GET /api/attempts': () =>
          down
            ? problem(503, 'INTERNAL_ERROR')
            : json({ quizId: 'quiz1', attemptsUsed: 0, maxAttempts: null, running: null }),
        'POST /api/attempts': () => json(attempt(), 201),
      }).api,
    );
    const user = userEvent.setup();
    render(started(i18n, PATH));
    const retry = await screen.findByRole('button', { name: t('common.retry') });
    down = false;
    await user.click(retry);
    expect(await question('Která kost je nejdelší?')).toBeTruthy();
    expect(screen.queryByText(t('player.loadFailed'))).toBeNull();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  });

  it('a refused start (attempts used up) says why, with the way back', async () => {
    vi.stubGlobal(
      'fetch',
      api({ 'POST /api/attempts': () => problem(422, 'ATTEMPT_LIMIT_REACHED', { params: { maxAttempts: 2 } }) }).api,
    );
    render(started(i18n, PATH));
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('quizzes:attempt.title') })).toBeTruthy();
    expect(await screen.findByText(t('player.loadFailed'))).toBeTruthy();
    expect(screen.getByText(/2 pokusy/)).toBeTruthy();
    expect(screen.getByRole('link', { name: t('common.backToQuiz') }).getAttribute('href')).toBe('/quizzes/quiz1');
    // #993: a refusal stays one however often it is asked.
    expect(screen.queryByRole('button', { name: t('common.retry') })).toBeNull();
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
    render(started(i18n, PATH));
    const timer = await screen.findByRole('timer');
    expect(timerShows()).toBe(timerText('5:00'));
    expect(timer.getAttribute('aria-live')).toBe('off'); // never announced by itself, only via the warning (#89 risks)
  });

  it('ASM-012: a quiz without a limit has no timer', async () => {
    vi.stubGlobal(
      'fetch',
      api({ 'POST /api/attempts': () => json(attempt({ ...timing(null), timeLimit: 0 }), 201) }).api,
    );
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    expect(screen.queryByRole('timer')).toBeNull();
  });

  it('ASM-011: a minute before the end the student is warned once', async () => {
    vi.stubGlobal('fetch', api({ 'POST /api/attempts': () => json(attempt(timing(50)), 201) }).api);
    render(started(i18n, PATH));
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
          <AttemptView
            Page={CountingPage}
            attempt={attempt(timing(247))}
            onResult={() => undefined}
            onLeft={() => undefined}
          />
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
    render(started(i18n, PATH));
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

describe('time and ordering (#250, #1000)', () => {
  it('ASM-026: the time runs out on an ordering question nobody moved – the submission carries no order', async () => {
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    const fake = api({ 'POST /api/attempts/a1/submit': () => json(result({ completion: 'submitted' }), 201) });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 5 }) }));
    await question('Seřaďte od hlavy.');
    now += 900_000;
    expect(await screen.findByRole('alertdialog', {}, { timeout: 4000 })).toBeTruthy();
    expect((submitCalls(fake)[0]!.body as AttemptSubmit).answers).toEqual([]);
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')).toHaveLength(0);
  }, 20_000);
});

describe('ordering and a submission on its way (#250)', () => {
  it('NIT-3: leaving an ordering step while a submission is on its way saves nothing', async () => {
    let release: (r: Response) => void = () => undefined;
    const fake = api({
      'PUT /api/attempts/a1/answers/q5': saving(),
      'POST /api/attempts/a1/submit': () => new Promise<Response>((resolve) => (release = resolve)),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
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

// #676: what signing out would end, as the shell asks for it.
describe('signing out during an attempt', () => {
  function asked() {
    const detail: SignOutCheck = {};
    window.dispatchEvent(new CustomEvent(SIGN_OUT_CHECK_EVENT, { detail }));
    return detail.attempt;
  }

  it('a running attempt is reported, with its time limit; saved answers are not "unsent"', async () => {
    vi.stubGlobal('fetch', api({ 'PUT /api/attempts/a1/answers/q1': saving() }).api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
    const first = await question('Která kost je nejdelší?');
    // The question is on screen a moment before the player listens.
    await waitFor(() => expect(asked()).toEqual({ unsent: false, timed: true }));
    within(first).getAllByRole('radio')[0]!.focus();
    await user.keyboard(' ');
    await waitFor(() => expect(asked()).toEqual({ unsent: false, timed: true }));
  });

  it('without a time limit: not timed', async () => {
    vi.stubGlobal('fetch', api({ 'POST /api/attempts': () => json(attempt(timing(null)), 201) }).api);
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await waitFor(() => expect(asked()).toEqual({ unsent: false, timed: false }));
  });

  it('an answer the server does not have yet is reported, also after the student left the page', async () => {
    let online = false;
    const save = saving();
    vi.stubGlobal(
      'fetch',
      api({
        'PUT /api/attempts/a1/answers/q1': (call) => (online ? save(call) : Promise.reject(new TypeError('offline'))),
      }).api,
    );
    const user = userEvent.setup();
    render(started(i18n, PATH));
    const first = await question('Která kost je nejdelší?');
    await user.click(within(first).getAllByRole('radio')[0]!);
    expect(asked()).toEqual({ unsent: true, timed: true });

    await act(async () => void (await goTo('/quizzes/results')));
    expect(asked()).toEqual({ unsent: true, timed: true });
    online = true;
    // The page is gone, so no `online` sends at once: the saver's own retry does (1, 2, 4 s).
    await waitFor(() => expect(asked()).toBeUndefined(), { timeout: 10_000 });
  }, 20_000);

  it('submitted on a newer page: the page left before speaks no more, and leaves no record', async () => {
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    let online = false;
    const save = saving();
    vi.stubGlobal(
      'fetch',
      api({
        'PUT /api/attempts/a1/answers/q1': (call) => (online ? save(call) : Promise.reject(new TypeError('offline'))),
        'GET /api/attempts/a1': () => json(attempt()),
        'POST /api/attempts/a1/submit': () => json(result(), 201),
      }).api,
    );
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await user.click(within(await question('Která kost je nejdelší?')).getAllByRole('radio')[0]!);
    await act(async () => void (await goTo('/quizzes/quiz9')));
    online = true;
    await act(async () => void (await goTo(PATH, { state: START_STATE })));
    await firstQuestion();
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    expect(asked()).toBeUndefined();
    // Past the old page's first retries: nothing writes its record again.
    await act(() => new Promise((resolve) => setTimeout(resolve, 1_200)));
    expect(store.records.size).toBe(0);
  });

  it('the newer page takes over what the earlier one holds, also without a queue', async () => {
    vi.spyOn(queueBackend, 'open').mockReturnValue(null);
    let online = false;
    const save = saving();
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': (call) => (online ? save(call) : Promise.reject(new TypeError('offline'))),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await user.click(within(await question('Která kost je nejdelší?')).getAllByRole('radio')[0]!);
    await act(async () => void (await goTo('/quizzes/quiz9')));
    online = true;
    const before = fake.callsTo('PUT', '/api/attempts/a1/answers/q1').length;
    await act(async () => void (await goTo(PATH, { state: START_STATE })));
    await question('Která kost je nejdelší?');
    await waitFor(() => expect(asked()).toEqual({ unsent: false, timed: true }));
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q1').length).toBeGreaterThan(before);
  });

  it('time over: a page that was left says nothing of an attempt that has ended', async () => {
    vi.stubGlobal(
      'fetch',
      api({ 'PUT /api/attempts/a1/answers/q1': () => Promise.reject(new TypeError('offline')) }).api,
    );
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await user.click(within(await question('Která kost je nejdelší?')).getAllByRole('radio')[0]!);
    await act(async () => void (await goTo('/quizzes/quiz9')));
    expect(asked()).toEqual({ unsent: true, timed: true });
    const real = Date.now();
    // Past the deadline, then past what the server still takes.
    vi.spyOn(Date, 'now').mockReturnValue(real + 15 * 60_000 + 5_000);
    expect(asked()).toEqual({ unsent: true, timed: false });
    vi.mocked(Date.now).mockReturnValue(real + 16 * 60_000);
    expect(asked()).toBeUndefined();
  });

  it('left with everything saved, or submitted: nothing to report', async () => {
    vi.stubGlobal('fetch', api().api);
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await act(async () => void (await goTo('/quizzes/results')));
    expect(asked()).toBeUndefined();
    cleanup();

    vi.stubGlobal('fetch', api({ 'POST /api/attempts/a1/submit': () => json(result(), 201) }).api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    expect(asked()).toBeUndefined();
  });
});

describe('a record of an attempt that is not the running one', () => {
  it('is marked as closed when the attempt itself cannot be read', async () => {
    const store = memoryStore([
      {
        key: queueKey('bart-sub', 'old', 'tab-0'),
        userId: 'bart-sub',
        attemptId: 'old',
        tabId: 'tab-0',
        quizId: 'quiz1',
        deadline: null,
        skewMs: 0,
        updatedAt: Date.now(),
        entries: { q1: { seq: 1, answer: { type: 'SINGLE_CHOICE', itemId: 'a1' } } },
      },
    ]);
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    vi.stubGlobal('fetch', api({ 'GET /api/attempts/old': () => problem(500, 'INTERNAL_ERROR') }).api);
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await waitFor(() => expect(store.records.get(queueKey('bart-sub', 'old', 'tab-0'))?.closed).toBe(true));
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
    render(started(i18n, PATH));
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
      [{ id: 'quiz-submission:a1', tone: 'success', title: t('player.submit.done'), description: 'Kosti stehna' }],
    ]);
  });
});

describe('#616: a submission that ends after the student left', () => {
  const lost = () => Promise.reject(new TypeError('Failed to fetch'));
  const running = {
    ...timing(900),
    attemptId: 'a1',
    quizId: 'quiz1',
    number: 1,
    state: 'in-progress',
    questionCount: 8,
    answeredCount: 0,
    resultId: null,
  };
  const attempts = (now: object | null) => json({ quizId: 'quiz1', attemptsUsed: 1, maxAttempts: 1, running: now });
  const sleep = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
  const settle = () => sleep(50);
  const leave = () => act(async () => void (await goTo('/quizzes/quiz9')));
  const back = () => act(async () => void (await goTo(PATH)));
  /** "Spustit kvíz" pressed again, from elsewhere. */
  const startAgain = () => act(async () => void (await goTo(PATH, { state: START_STATE })));
  const press = () => act(async () => onScreen()[0]!.action!.onPress());
  const gate = () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, then: <T,>(answer: () => T) => opened.then(answer) as unknown as Response };
  };
  const notSubmitted = () => ({
    id: 'quiz-submission:a1',
    tone: 'warning',
    title: t('player.left.notSubmitted'),
    description: `${t('player.left.notSubmittedText', { name: 'Kosti stehna' })} ${t('player.left.timeRuns')}`,
    action: { label: t('player.left.toAttempt'), onPress: expect.any(Function) },
  });
  const notCertain = () => ({
    id: 'quiz-submission:a1',
    tone: 'warning',
    title: t('player.left.submitUnknown'),
    description: t('player.left.submitUnknownText', { name: 'Kosti stehna' }),
    action: { label: t('player.left.check'), onPress: expect.any(Function) },
  });
  /** The server has the attempt once it was started. */
  function server(submit: () => Response | Promise<Response>, over = {}) {
    let started = false;
    const fake = api({
      'GET /api/attempts': () => attempts(started ? running : null),
      'POST /api/attempts': () => ((started = true), json(attempt(), 201)),
      'GET /api/attempts/a1': () => json(attempt()),
      'POST /api/attempts/a1/submit': () => submit() as Response,
      ...over,
    });
    vi.stubGlobal('fetch', fake.api);
    return fake;
  }
  const open = async () => {
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    return user;
  };
  const submitByHand = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
  };
  /** Submits by hand, leaves, then lets the submission end with `answer`. */
  async function submitLeaveAndAnswer(answer: () => Response | Promise<Response>, over = {}) {
    const held = gate();
    const fake = server(() => held.then(answer), over);
    const user = await open();
    await submitByHand(user);
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    await leave();
    held.open();
    await settle();
    return { fake, user };
  }
  /** The time runs out; returns once the first automatic try is on its way. */
  async function expire(submit: () => Response | Promise<Response>, over = {}) {
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    const fake = server(submit, over);
    await open();
    now += 900_000;
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1), { timeout: 4000 });
    return fake;
  }
  const tries = (fake: ReturnType<typeof fakeApi>, count: number) =>
    waitFor(() => expect(submitCalls(fake)).toHaveLength(count), { timeout: 10_000 });
  const keys = (fake: ReturnType<typeof fakeApi>) => submitCalls(fake).map((c) => c.headers.get('Idempotency-Key'));

  it('refused: nothing was handed in, and the way back continues the attempt with the answers in it', async () => {
    let saved: SavedAnswer[] = [];
    const save = saving();
    const held = gate();
    const fake = server(() => held.then(() => problem(422, 'ANSWER_INVALID')), {
      'PUT /api/attempts/a1/answers/q1': (call: FakeCall) => {
        const { answer, clientSeq } = call.body as AnswerSave;
        saved = [{ questionId: 'q1', answer, savedSeq: clientSeq }];
        return save(call);
      },
      'GET /api/attempts/a1': () => json(attempt({ savedAnswers: saved })),
    });
    const user = await open();
    await user.click(within(await question('Která kost je nejdelší?')).getAllByRole('radio')[1]!);
    await submitByHand(user);
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    await leave();
    held.open();
    await settle();
    expect(onScreen()).toStrictEqual([notSubmitted()]);
    expect(currentLocation()).toBe('/quizzes/quiz9');
    await press();
    await user.click(await screen.findByRole('button', { name: t('player.resume.continue') }));
    const q1 = await firstQuestion();
    expect((within(q1).getAllByRole('radio')[1] as HTMLInputElement).checked).toBe(true);
    expect(fake.callsTo('POST', '/api/attempts')).toHaveLength(1);
  });

  it('refused, and the attempt closed by the time of going back: to the results, no new attempt', async () => {
    const { fake } = await submitLeaveAndAnswer(() => problem(422, 'ANSWER_INVALID'), {
      'GET /api/attempts': () => attempts(null),
    });
    await press();
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results'));
    expect(fake.callsTo('POST', '/api/attempts')).toHaveLength(1);
    expect(titles()).toEqual([]);
  });

  it('the way back pressed on the attempt’s own page continues from the resume question', async () => {
    const held = gate();
    const fake = server(() => held.then(() => problem(422, 'ANSWER_INVALID')));
    const user = await open();
    await submitByHand(user);
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    await leave();
    held.open();
    await settle();
    await back();
    await screen.findByRole('button', { name: t('player.resume.continue') });
    await press();
    await question('Která kost je nejdelší?');
    (document.activeElement as HTMLElement).blur();
    await press(); // in the player: to the question
    await waitFor(() => expect(document.activeElement?.id).toBe('quiz-step'));
  });

  it('the way back pressed on another quiz’s attempt page starts no attempt of this quiz either', async () => {
    const { fake } = await submitLeaveAndAnswer(() => problem(422, 'ANSWER_INVALID'), {
      'GET /api/attempts': () => attempts(null),
    });
    await act(async () => void (await goTo('/quizzes/quiz2/attempt', { state: START_STATE })));
    await question('Která kost je nejdelší?');
    const starts = fake.callsTo('POST', '/api/attempts').length;
    await press();
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results'));
    expect(fake.callsTo('POST', '/api/attempts')).toHaveLength(starts);
  });

  it('refused without a time limit: nothing about time', async () => {
    await submitLeaveAndAnswer(() => problem(422, 'ANSWER_INVALID'), {
      'POST /api/attempts': () => json(attempt(timing(null)), 201),
    });
    expect(onScreen()[0]!.description).toBe(t('player.left.notSubmittedText', { name: 'Kosti stehna' }));
  });

  it.each([
    { what: 'lost', answer: lost },
    { what: 'a 503', answer: () => problem(503, 'SERVICE_UNAVAILABLE') },
    { what: 'a 408', answer: () => problem(408, 'X') },
  ])('the answer $what: it is not certain', async ({ answer }) => {
    await submitLeaveAndAnswer(answer);
    expect(onScreen()).toStrictEqual([notCertain()]);
  });

  it('the session ended: no message for whoever comes next', async () => {
    await submitLeaveAndAnswer(() => problem(401, 'UNAUTHENTICATED'));
    expect(showToast).not.toHaveBeenCalled();
  });

  it('closed already: says so, and no save goes on', async () => {
    const save = () => lost() as unknown as Response;
    const held = gate();
    const fake = server(() => held.then(() => problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r1' } })), {
      'PUT /api/attempts/a1/answers/q1': save,
    });
    const user = await open();
    await user.click(within(await question('Která kost je nejdelší?')).getAllByRole('radio')[0]!);
    await submitByHand(user);
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    await leave();
    held.open();
    await settle();
    expect(titles()).toEqual([t('player.closed.title')]);
    const saves = fake.callsTo('PUT', '/api/attempts/a1/answers/q1').length;
    await sleep(1500); // past the save's first retry
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q1')).toHaveLength(saves);
  });

  it('a save finds the attempt closed on its page and the read fails: the record says it is closed', async () => {
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    server(() => json(result(), 201), {
      'PUT /api/attempts/a1/answers/q1': () => problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r1' } }),
      'GET /api/attempts/a1': () => problem(500, 'INTERNAL_ERROR'),
    });
    const user = await open();
    await user.click(within(await question('Která kost je nejdelší?')).getAllByRole('radio')[0]!);
    await screen.findByRole('alertdialog');
    await waitFor(() => expect([...store.records.values()]).toMatchObject([{ closed: true }]));
  });

  it('closed already, with an answer still waiting in the browser: its record says the attempt is closed', async () => {
    const store = memoryStore();
    vi.spyOn(queueBackend, 'open').mockReturnValue(store);
    const held = gate();
    const fake = server(() => held.then(() => problem(409, 'ATTEMPT_CLOSED', { params: { resultId: 'r1' } })), {
      'PUT /api/attempts/a1/answers/q1': () => lost() as unknown as Response,
    });
    const user = await open();
    await user.click(within(await question('Která kost je nejdelší?')).getAllByRole('radio')[0]!);
    await submitByHand(user);
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    await leave();
    held.open();
    await settle();
    await waitFor(() => expect([...store.records.values()]).toMatchObject([{ closed: true }]));
  });

  it('a save found the attempt closed while the submission was on its way, which then failed: says closed', async () => {
    const held = gate();
    let answerSave = () => {};
    const saveAnswered = new Promise<void>((resolve) => (answerSave = resolve));
    const fake = server(() => held.then(lost), {
      'PUT /api/attempts/a1/answers/q1': () =>
        saveAnswered.then(() => problem(409, 'ATTEMPT_CLOSED')) as unknown as Response,
    });
    const user = await open();
    await user.click(within(await question('Která kost je nejdelší?')).getAllByRole('radio')[0]!);
    await submitByHand(user);
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    await leave();
    answerSave();
    await settle();
    held.open();
    await settle();
    expect(titles()).toEqual([t('player.closed.title')]);
  });

  it('automatic, not certain at first, then stored: the one message says it was submitted', async () => {
    const held = gate();
    let tried = 0;
    const fake = await expire(() => {
      tried += 1;
      if (tried === 1) return held.then(lost);
      return tried === 2 ? lost() : json(result(), 201);
    });
    await leave();
    held.open();
    await tries(fake, 2);
    await settle();
    expect(onScreen()).toStrictEqual([notCertain()]);
    expect(showToast).toHaveBeenCalledTimes(1); // a further failed try does not say it again
    await tries(fake, 3);
    await settle();
    expect(titles()).toEqual([t('player.submit.done')]);
  }, 20_000);

  it('stored with an answer left out: says which question', async () => {
    const held = gate();
    const fake = server(
      () => held.then(() => json({ ...result({ completion: 'expired', items: [] }), notCounted: ['q1'] })),
      {
        'PUT /api/attempts/a1/answers/q1': () => lost() as unknown as Response,
      },
    );
    const user = await open();
    await user.click(within(await question('Která kost je nejdelší?')).getAllByRole('radio')[0]!);
    await submitByHand(user);
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    await leave();
    held.open();
    await settle();
    const list = t('player.lost.list', { count: 1, numbers: '1' });
    expect(onScreen()).toStrictEqual([
      {
        id: 'quiz-submission:a1',
        tone: 'warning',
        title: t('player.lost.title'),
        description: `Kosti stehna. ${list}`,
        action: { label: t('player.left.toResults'), onPress: expect.any(Function) },
      },
    ]);
    await press();
    expect(currentLocation()).toBe('/quizzes/results');
    // Submitted: the answer the server never took is not waiting for anything any more.
    const detail: SignOutCheck = {};
    window.dispatchEvent(new CustomEvent(SIGN_OUT_CHECK_EVENT, { detail }));
    expect(detail.attempt).toBeUndefined();
  });

  it('left while waiting for the next try: not certain at once, and the try still goes', async () => {
    let tried = 0;
    const fake = await expire(() => (++tried === 1 ? lost() : json(result(), 201)));
    await screen.findByText(t('player.submit.retrying'));
    await leave();
    expect(onScreen()).toStrictEqual([notCertain()]);
    await tries(fake, 2);
    await settle();
    expect(titles()).toEqual([t('player.submit.done')]);
    expect(keys(fake)[1]).toBe(keys(fake)[0]);
  }, 20_000);

  it('back online, a left submission goes at once', async () => {
    let tried = 0;
    const fake = await expire(() => (++tried < 4 ? lost() : json(result(), 201)));
    await leave();
    for (const count of [2, 3, 4]) {
      act(() => void window.dispatchEvent(new Event('online')));
      await waitFor(() => expect(submitCalls(fake)).toHaveLength(count), { timeout: 500 });
    }
  });

  it('a page that comes back joins the submission: no second one, and no message beside it', async () => {
    const held = gate();
    let tried = 0;
    const fake = await expire(() => (++tried === 1 ? lost() : held.then(() => json(result(), 201))));
    await leave();
    await back();
    await act(async () => screen.queryByRole('button', { name: t('player.resume.continue') })?.click());
    expect(await screen.findByText(t('player.submit.retrying'))).toBeTruthy();
    expect(titles()).toEqual([]);
    await tries(fake, 2);
    await sleep(1200); // the countdown of the new page has ticked: it sent nothing of its own
    expect(submitCalls(fake)).toHaveLength(2);
    held.open();
    expect(await screen.findByRole('alertdialog', { name: t('player.expired.title') })).toBeTruthy();
    expect(titles()).toEqual([]);
  }, 20_000);

  it('left while waiting after a 401: the tries end and nothing is said', async () => {
    const fake = await expire(() => problem(401, 'UNAUTHENTICATED'));
    await screen.findByText(t('player.submit.retrying'));
    await leave();
    await sleep(1500);
    expect(submitCalls(fake)).toHaveLength(1);
    expect(showToast).not.toHaveBeenCalled();
  }, 20_000);

  it('a changed body goes under a new key, or the server would refuse a stored submission', async () => {
    let release = () => {};
    const saved = new Promise<void>((resolve) => (release = resolve));
    const held = gate();
    let now = 1_000_000;
    vi.spyOn(playerClock, 'now').mockImplementation(() => now);
    let tried = 0;
    const fake = server(() => (++tried === 1 ? held.then(lost) : json(result(), 201)), {
      'PUT /api/attempts/a1/answers/q1': (call: FakeCall) => saved.then(() => saving(0)(call)) as unknown as Response,
    });
    const user = await open();
    await user.click(within(await question('Která kost je nejdelší?')).getAllByRole('radio')[0]!);
    now += 900_000;
    await tries(fake, 1);
    release(); // the save on its way confirms: the next try no longer carries the answer
    await settle();
    held.open();
    await tries(fake, 2);
    const [first, second] = submitCalls(fake);
    expect(second!.body).not.toEqual(first!.body);
    expect(keys(fake)[1]).not.toBe(keys(fake)[0]);
  }, 20_000);

  it('#638: the automatic submission refused after leaving: the message says the time is up, not that it runs', async () => {
    const held = gate();
    await expire(() => held.then(() => problem(422, 'ANSWER_INVALID')));
    await leave();
    held.open();
    await settle();
    expect(onScreen()[0]!.description).toBe(
      `${t('player.left.notSubmittedText', { name: 'Kosti stehna' })} ${t('player.resume.timeUp')}`,
    );
  }, 20_000);

  it.each([
    { what: 'lost', answer: lost },
    { what: 'a 503', answer: () => problem(503, 'SERVICE_UNAVAILABLE') },
  ])('#638: the answer $what with the page open: not certain, never called a failure', async ({ answer }) => {
    server(answer, { 'POST /api/attempts': () => json(attempt(timing(null)), 201) });
    const user = await open();
    await submitByHand(user);
    expect(await screen.findByText(t('player.left.submitUnknown'))).toBeTruthy();
    expect(screen.getByText(t('player.submit.unknownText'), { exact: false })).toBeTruthy();
    expect(screen.queryByText(t('player.submit.failedTitle'))).toBeNull();
  });

  it('#638: the resume question follows the end of a submission still running: the result, no "Pokračovat"', async () => {
    const held = gate();
    let stored = false;
    server(() => held.then(() => ((stored = true), json(result(), 201))), {
      'GET /api/attempts': () => attempts(stored ? null : running),
      'GET /api/attempts/a1': () => json(attempt(stored ? { state: 'submitted', resultId: 'r1' } : {})),
      'POST /api/attempts': () => json(attempt(), 201),
    });
    render(started(i18n, PATH));
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: t('player.resume.continue') }));
    await question('Která kost je nejdelší?');
    await submitByHand(user);
    await leave();
    await back();
    await screen.findByRole('button', { name: t('player.resume.continue') });
    held.open();
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    expect(screen.queryByRole('button', { name: t('player.resume.continue') })).toBeNull();
  });

  describe('refused after a try that got no answer: the server may hold that one', () => {
    /** A manual try without an answer, then one refused; without a time limit. */
    async function second(away: boolean, third?: () => Response) {
      let tried = 0;
      const held = gate();
      const submit = () => {
        tried += 1;
        if (tried === 1) return lost();
        return tried === 2 ? held.then(() => problem(429, 'RATE_LIMITED')) : third!();
      };
      const fake = server(submit, { 'POST /api/attempts': () => json(attempt(timing(null)), 201) });
      const user = await open();
      await submitByHand(user);
      await screen.findByText(t('player.left.submitUnknown'));
      await user.click(screen.getAllByRole('button', { name: t('player.submit.again') })[0]!);
      await tries(fake, 2);
      if (away) await leave();
      held.open();
      await settle();
      return { fake, user };
    }

    it('after leaving: not certain, never that nothing was handed in', async () => {
      await second(true);
      expect(titles()).toEqual([t('player.left.submitUnknown')]);
    });

    it('while the time-up tries go on: a later refusal does not turn it into a failure', async () => {
      let tried = 0;
      const fake = await expire(() => (++tried === 1 ? lost() : problem(429, 'RATE_LIMITED')));
      expect(await screen.findByText(t('player.left.submitUnknown'))).toBeTruthy();
      window.dispatchEvent(new Event('online'));
      await tries(fake, 2);
      await settle();
      expect(screen.getByText(t('player.left.submitUnknown'))).toBeTruthy();
      expect(screen.queryByText(t('player.submit.failedTitle'))).toBeNull();
    }, 20_000);

    it('with the page open: not certain, no end dialog, and submitting again shows the result', async () => {
      const { user } = await second(false, () => json(result(), 200));
      expect(screen.getByText(t('player.left.submitUnknown'))).toBeTruthy();
      expect(screen.getByText(t('player.submit.unknownText'), { exact: false })).toBeTruthy();
      expect(screen.queryByText(t('player.submit.failedTitle'))).toBeNull();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      await user.click(screen.getAllByRole('button', { name: t('player.submit.again') })[0]!);
      await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    });
  });

  describe('a page that comes back, with no local queue', () => {
    /** The earlier page holds the second option of q1 unsent; the server has `stored`. */
    async function rejoin(stored: SavedAnswer) {
      const held = gate();
      let tried = 0;
      let saves = 0;
      let now = 1_000_000;
      vi.spyOn(playerClock, 'now').mockImplementation(() => now);
      const submitted = () => tried > 0;
      const fake = server(() => (++tried === 1 ? held.then(lost) : json(result(), 201)), {
        'PUT /api/attempts/a1/answers/q1': (call: FakeCall) =>
          ++saves === 1 ? saving()(call) : (lost() as unknown as Response),
        // The time is up by the server's word too, so the page that comes back keeps the retries going.
        'GET /api/attempts/a1': () =>
          json(attempt({ ...(submitted() ? timing(0) : timing(900)), savedAnswers: [stored] })),
      });
      const user = await open();
      const radios = within(await firstQuestion()).getAllByRole('radio');
      await user.click(radios[0]!);
      await settle();
      await user.click(radios[1]!);
      now += 900_000;
      await tries(fake, 1);
      await leave();
      await back();
      await user.click(await screen.findByRole('button', { name: t('player.resume.continue') }));
      await firstQuestion();
      held.open();
      await tries(fake, 2);
      const sent = (submitCalls(fake)[1]!.body as AttemptSubmit).answers;
      const first = (submitCalls(fake)[0]!.body as AttemptSubmit).answers;
      return { first, sent };
    }
    const answer = (itemId: string): StudentAnswer => ({ type: 'SINGLE_CHOICE', itemId });

    it('sends what the earlier page knew and the server does not', async () => {
      const { first, sent } = await rejoin({ questionId: 'q1', savedSeq: 1, answer: answer('a1') });
      expect(sent).toEqual(first);
      expect(sent).toHaveLength(1);
    }, 20_000);

    it('a newer answer of the server wins over the earlier page’s', async () => {
      const { sent } = await rejoin({ questionId: 'q1', savedSeq: 5, answer: answer('a3') });
      expect(sent).toEqual([]);
    }, 20_000);
  });

  it('a session that ends after "not certain" leaves that message', async () => {
    let tried = 0;
    const fake = await expire(() => (++tried === 1 ? lost() : problem(401, 'UNAUTHENTICATED')));
    await leave();
    await tries(fake, 2);
    await sleep(2500);
    expect(submitCalls(fake)).toHaveLength(2);
    expect(titles()).toEqual([t('player.left.submitUnknown')]);
  }, 20_000);

  it('left while a try after a 401 is on its way: its answer is still said, and coming back sends no second one', async () => {
    const held = gate();
    let tried = 0;
    const fake = await expire(() =>
      ++tried === 1 ? problem(401, 'UNAUTHENTICATED') : held.then(() => json(result(), 201)),
    );
    await tries(fake, 2);
    await leave();
    await back();
    await act(async () => screen.queryByRole('button', { name: t('player.resume.continue') })?.click());
    await question('Která kost je nejdelší?');
    await sleep(1200);
    expect(submitCalls(fake)).toHaveLength(2);
    held.open();
    expect(await screen.findByRole('alertdialog', { name: t('player.expired.title') })).toBeTruthy();
  }, 20_000);

  it('the numbers of the uncounted answers stay while the attempt page is opened, until a new attempt starts', async () => {
    let start = () => problem(422, 'ATTEMPT_LIMIT_REACHED', { params: { maxAttempts: 1 } });
    const held = gate();
    let started = false;
    const fake = server(
      () => held.then(() => json({ ...result({ completion: 'expired', items: [] }), notCounted: ['q1'] })),
      {
        'PUT /api/attempts/a1/answers/q1': () => lost() as unknown as Response,
        'GET /api/attempts': () => attempts(null),
        'POST /api/attempts': () => (started ? start() : ((started = true), json(attempt(), 201))),
      },
    );
    const user = await open();
    await user.click(within(await question('Která kost je nejdelší?')).getAllByRole('radio')[0]!);
    await submitByHand(user);
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    await leave();
    held.open();
    await settle();
    expect(titles()).toEqual([t('player.lost.title')]);
    await startAgain();
    await screen.findByText(t('player.loadFailed'));
    expect(titles()).toEqual([t('player.lost.title')]);
    await leave();
    start = () => json(attempt({ attemptId: 'a2' }), 201);
    await startAgain();
    await question('Která kost je nejdelší?');
    expect(titles()).toEqual([]);
  });

  it('a new submission takes back what was said about the earlier one', async () => {
    let tried = 0;
    const { user } = await submitLeaveAndAnswer(() =>
      ++tried === 1 ? problem(422, 'ANSWER_INVALID') : json(result(), 201),
    );
    expect(titles()).toEqual([t('player.left.notSubmitted')]);
    await back();
    await user.click(await screen.findByRole('button', { name: t('player.resume.continue') }));
    await question('Která kost je nejdelší?');
    expect(titles()).toEqual([t('player.left.notSubmitted')]); // still true
    await submitByHand(user);
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r1'));
    expect(titles()).toEqual([]);
  });

  it('the attempt found closed takes back what was said', async () => {
    let closed = false;
    const { user } = await submitLeaveAndAnswer(() => problem(422, 'ANSWER_INVALID'), {
      'GET /api/attempts/a1': () => json(closed ? attempt({ state: 'closed', resultId: 'r1' }) : attempt()),
      'GET /api/attempts': (() => {
        let asked = 0;
        return () => attempts(asked++ === 0 ? null : running);
      })(),
    });
    closed = true;
    await back();
    await user.click(await screen.findByRole('button', { name: t('player.resume.continue') }));
    await screen.findByRole('alertdialog', { name: t('player.closed.title') });
    expect(titles()).toEqual([]);
  });

  it('with the page open nothing is said beside it: the failure shows on it', async () => {
    server(() => problem(422, 'ANSWER_INVALID'));
    const user = await open();
    await submitByHand(user);
    expect(await screen.findByText(t('player.submit.failedTitle'))).toBeTruthy();
    expect(showToast).not.toHaveBeenCalled();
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    // The read before the press hands in (#716).
    expect(fake.callsTo('GET', '/api/attempts/a1')).toHaveLength(1);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => undefined);
    expect(fake.callsTo('GET', '/api/attempts/a1')).toHaveLength(1);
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
    const q1 = await firstQuestion();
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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

  it('ASM-026 (#1000): an ordering question opened and left is no answer; "Pořadí je správně" makes the order shown one', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q5': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 5 }) }));
    await question('Seřaďte od hlavy.');
    await user.click(screen.getByRole('button', { name: t('player.nav.next') }));
    await question('Označte oblast.');
    expect(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 5 }) })).toBeTruthy();
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: t('player.nav.previous') }));
    const q5 = await question('Seřaďte od hlavy.');
    const confirm = within(q5).getByRole('button', { name: t('player.ordering.confirm') });
    await user.click(confirm);
    await user.click(confirm); // a second press sends nothing more
    await waitFor(() =>
      expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5').map((c) => c.body)).toEqual([
        { clientSeq: 1, answer: { type: 'ORDERING', order: ['o3', 'o1', 'o2'] } }, // exactly the order on screen
      ]),
    );
    expect(screen.getByRole('button', { name: t('player.nav.questionAnswered', { n: 5 }) })).toBeTruthy();
  });

  it('ASM-026 (#1000): a saved older answer stays an answer, shown completed, and leaving sends nothing', async () => {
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
    render(started(i18n, PATH));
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
    expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')).toHaveLength(0);
  });

  it('ASM-014: leaving the question by any means sends what was typed (even without leaving the field)', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q3': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.next') }));
    await question('Které kosti jsou v noze?');
    expect(document.activeElement?.tagName).toBe('LEGEND');
    expect(document.activeElement?.textContent).toContain('Které kosti jsou v noze?');
  });

  it('#613: two questions on one model share its scene: it is not made again between them', async () => {
    const texture = attempt().questions[5]!;
    const questions = [...attempt().questions, { ...texture, questionId: 'q7', number: 7, questionText: 'A druhou.' }];
    vi.stubGlobal('fetch', api({ 'POST /api/attempts': () => json(attempt({ questions }), 201) }).api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 6 }) }));
    await question('Označte oblast.');
    const scene = await screen.findByTestId('viewer');
    await user.click(screen.getByRole('button', { name: t('player.nav.next') }));
    await question('A druhou.');
    expect(screen.getByTestId('viewer')).toBe(scene);
  });

  it('#613: the letters in full screen are shut while the time that ran out is handed in', async () => {
    const held = new Promise<Response>(() => {});
    const fake = api({
      'POST /api/attempts': () => json(attempt(timing(3)), 201),
      'POST /api/attempts/a1/submit': () => held,
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 6 }) }));
    await question('Označte oblast.');
    await user.click(await screen.findByRole('button', { name: 'model-full' }));
    // The letters' own group: what stands in full screen is outside the question's fieldset in the page.
    const letters = () => within(screen.getByTestId('viewer')).getByRole('group') as HTMLFieldSetElement;
    expect(letters().disabled).toBe(false);
    await waitFor(() => expect(letters().disabled).toBe(true), { timeout: 6000 });
  }, 15_000);

  it('#41: the texture question is answered by letter with the keyboard alone, the model highlights it', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q6': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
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
    expect((await screen.findByTestId('viewer')).dataset['highlighted']).toBe('B');
    // Letters only, and no list in the viewer: the radios are the one control (M3-9 follow-up).
    expect(viewerProps.last?.['mode']).toBe('quiz');
    expect(viewerProps.last).not.toHaveProperty('correctArea'); // nothing of a key during the attempt
    // #251: the question's texture is shown and the selection drawn on it – never switched to another texture.
    expect(viewerProps.last?.['activeTextureId']).toBe('t-oblasti');
  });

  it('#41: clicking an area on the model picks its letter', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q6': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 6 }) }));
    const q6 = await question('Označte oblast.');
    await user.click(await screen.findByRole('button', { name: 'model-C' }));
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
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 6 }) }));
    const q6 = await question('Označte oblast.');
    await user.click(await screen.findByRole('button', { name: 'model-C' }));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    const { container } = render(started(i18n, PATH));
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
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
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

  it('#999: only the summary has "Odeslat kvíz"; a question leads there by the name "Shrnutí"', async () => {
    vi.stubGlobal('fetch', api().api);
    const user = userEvent.setup();
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    expect(screen.queryByRole('button', { name: t('player.submit.button') })).toBeNull();
    expect(screen.getByRole('button', { name: t('player.nav.summary') }).textContent).toBe(
      t('player.nav.summaryShort'),
    );
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 6 }) }));
    await user.click(screen.getByRole('button', { name: t('player.nav.summaryShort') }));
    expect(await screen.findByRole('button', { name: t('player.submit.confirm') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('player.submit.button') })).toBeNull();
  });

  it('#999: in a low window the time and the saving stand by Previous / Next, which stay at its foot', async () => {
    vi.stubGlobal('fetch', api({ 'PUT /api/attempts/a1/answers/q1': saving() }).api);
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('(height < 35rem)'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const user = userEvent.setup();
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    const foot = document.querySelector<HTMLElement>('[data-foot]')!;
    expect(within(foot).getByRole('timer')).toBeTruthy();
    expect(screen.getAllByRole('timer')).toHaveLength(1);
    // One row: Previous / Next are arrows with their names, so the time fits between them.
    expect(within(foot).getByRole('button', { name: t('player.nav.previous') }).textContent).toBe('‹');
    expect(within(foot).getByRole('button', { name: t('player.nav.next') }).textContent).toBe('›');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    expect(await within(foot).findByText(t('player.save.saved'))).toBeTruthy();
    expect(within(q1).queryByText(t('player.save.saved'))).toBeNull();
    vi.unstubAllGlobals();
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
    render(started(i18n, PATH));
    await firstQuestion();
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
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    expect(await screen.findByText(t('player.left.submitUnknown'))).toBeTruthy();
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
    const { container } = render(started(i18n, PATH));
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
        const kept = saved.get(questionId)!;
        const stored = sameContent(kept.answer, body.answer);
        return json({ ...timing(remaining), questionId, savedSeq: kept.savedSeq, stored });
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
    // #384: the resume screen sends it already; "Pokračovat" then has nothing left to send.
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1));
    expect(puts(fake, 'q1')[0]!.body).toEqual({ clientSeq: 4, answer: femur });
    await continueAttempt(user);
    const q1 = await firstQuestion();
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
    render(started(i18n, PATH));
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1)); // tried on the resume screen, no connection
    online = true;
    await continueAttempt(user);
    const q1 = await firstQuestion();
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
    render(started(i18n, PATH));
    // #384: sent from the resume screen already, merged the same way.
    await waitFor(() => expect(puts(fake, 'q2')).toHaveLength(1));
    await waitFor(() => expect(puts(fake, 'q1')).toHaveLength(1));
    expect(puts(fake, 'q1')[0]!.body).toEqual({ clientSeq: 4, answer: tibiaNew });
    await continueAttempt(user);
    await firstQuestion();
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
    render(started(i18n, PATH));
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
    await firstQuestion();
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
      'PUT /api/attempts/a1/answers/q1': () => json({ ...timing(600), questionId: 'q1', savedSeq: 6, stored: false }),
    });
    vi.stubGlobal('fetch', fake.api);
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
      'GET /api/attempts/a1': () => (failing ? problem(409, 'ATTEMPT_CLOSED') : json(attempt())),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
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
      render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
    await continueAttempt(user);
    const q1 = await firstQuestion();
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
    render(started(i18n, PATH));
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

  it('#714: the result opened from the lost card takes the place of the attempt page: Back does not return to it', async () => {
    vi.spyOn(queueBackend, 'open').mockReturnValue(memoryStore([stored({ q1: { answer: femur, seq: 2 } })]));
    vi.stubGlobal(
      'fetch',
      api({
        'GET /api/attempts': () => json(notRunning),
        'GET /api/attempts/a1': () => json(attempt({ ...timing(0), state: 'closed', resultId: 'r5' })),
      }).api,
    );
    const user = userEvent.setup({ delay: null });
    render(remote(i18n, '/quizzes/results'));
    await act(async () => void (await goTo(PATH, { state: START_STATE })));
    await user.click(await screen.findByRole('link', { name: t('player.lost.show') }));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/results/r5'));
    await act(async () => void (await goTo(-1)));
    expect(currentLocation()).toBe('/quizzes/results');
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
          ? json({
              ...result({
                id: 'r6',
                completion: 'expired',
                items: result().items.map((i) =>
                  i.questionId === 'q1' ? { ...i, outcome: 'unanswered', points: 0, answer: null } : i,
                ),
              }),
              notCounted: ['q1'],
            })
          : offline(),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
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
    expect(screen.queryByText(t('player.left.submitUnknown'))).toBeNull();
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
    render(started(i18n, PATH));
    await continueAttempt(user);
    expect(await screen.findByText(t('player.left.submitUnknown'))).toBeTruthy();
    online = true;
    await goOnline();
    const dialog = await screen.findByRole('alertdialog', { name: t('player.closed.title') });
    expect(await within(dialog).findByTestId('uncounted')).toHaveProperty(
      'textContent',
      t('player.lost.list', { count: 1, numbers: '1' }),
    );
    expect(screen.queryByText(t('player.left.submitUnknown'))).toBeNull();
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    render(started(i18n, PATH));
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
    const first = render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    expect(await screen.findByText(new RegExp(t('player.offline.text')))).toBeTruthy();
    expect(screen.queryByText(new RegExp(t('player.offline.kept')))).toBeNull();
    first.unmount();
    vi.spyOn(queueBackend, 'open').mockReturnValue(memoryStore());
    render(started(i18n, PATH));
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
      const view = render(started(i18n, PATH));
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

  it('DEVCR R3-MAJOR-1: an answer given as soon as the question is on the screen is shown as given', () => {
    // The save does not answer: only the page's own handlers can bring the answer to the screen.
    vi.stubGlobal(
      'fetch',
      api({ 'PUT /api/attempts/a1/answers/q1': () => new Promise<Response>(() => undefined) }).api,
    );
    // A sibling after the player: its layout effect runs in the same commit, after the player's own layout effects and
    // before any passive effect – the moment a click (or an immediate 409) could already reach the saver.
    function Probe() {
      useLayoutEffect(() => screen.getByRole<HTMLInputElement>('radio', { name: 'Femur' }).click(), []);
      return null;
    }
    render(
      <I18nextProvider i18n={i18n}>
        <AttemptView Page={Page} attempt={attempt()} onResult={() => undefined} onLeft={() => undefined} />
        <Probe />
      </I18nextProvider>,
    );
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Femur' }).checked).toBe(true);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1');
    expect(screen.getByText(t('player.save.saving'))).toBeTruthy();
  });
});

describe('one attempt in two windows (#716)', () => {
  const PUT = 'PUT /api/attempts/a1/answers/q1';
  const answerOfA2 = { type: 'SINGLE_CHOICE', itemId: 'a2' } as const;
  const elsewhere = (savedSeq: number) =>
    json(attempt({ savedAnswers: [{ questionId: 'q1', savedSeq, answer: answerOfA2 }] }));
  /** This window answers "Femur"; then another one stores "Tibia" under `savedSeq`. */
  async function answeredThenElsewhere(savedSeq: number, over: Parameters<typeof api>[0] = {}) {
    let other = false;
    const fake = api({
      [PUT]: saving(),
      'GET /api/attempts/a1': () => (other ? elsewhere(savedSeq) : json(attempt())),
      'POST /api/attempts/a1/submit': () => json(result(), 201),
      ...over,
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await within(q1).findByText(t('player.save.saved'));
    other = true;
    return { fake, user };
  }
  const chosen = () => screen.getByRole('radio', { name: 'Tibia' }) as HTMLInputElement;

  it('back in this window: the stored answer replaces the old one, and it is said', async () => {
    vi.spyOn(playerClock, 'now').mockReturnValue(1_000_000);
    await answeredThenElsewhere(2);
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(chosen().checked).toBe(true));
    expect(screen.getByText(t('player.stale.text'))).toBeTruthy();
  });

  it('#724: a change not sent gives way on coming back: that is said, and no weaker notice replaces it', async () => {
    const clock = vi.spyOn(playerClock, 'now').mockReturnValue(1_000_000);
    let stored = attempt();
    const fake = api({
      [PUT]: () => Promise.reject(new TypeError('Failed to fetch')),
      'GET /api/attempts/a1': () => json(stored),
      'POST /api/attempts/a1/submit': () => json(result(), 201),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await waitFor(() => expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q1')).not.toHaveLength(0));
    stored = attempt({ savedAnswers: [{ questionId: 'q1', savedSeq: 2, answer: answerOfA2 }] });
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(chosen().checked).toBe(true));
    expect(screen.getByText(t('player.stale.gaveWay'))).toBeTruthy();
    expect(screen.queryByText(t('player.stale.text'))).toBeNull();

    // A later reading with nothing lost does not take the notice back; a press then says it is not handed in.
    stored = attempt({
      savedAnswers: [{ questionId: 'q1', savedSeq: 3, answer: { type: 'SINGLE_CHOICE', itemId: 'a1' } }],
    });
    clock.mockReturnValue(1_100_000);
    await act(async () => void window.dispatchEvent(new Event('blur')));
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(chosen().checked).toBe(false));
    expect(screen.getByText(t('player.stale.gaveWay'))).toBeTruthy();
    stored = attempt({ savedAnswers: [{ questionId: 'q1', savedSeq: 4, answer: answerOfA2 }] });
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    // The press lost nothing: the older "gave way" does not make it say so again.
    expect(await screen.findByText(t('player.stale.held'))).toBeTruthy();
    expect(submitCalls(fake)).toHaveLength(0);
  });

  it.each([
    ['on the notice: it goes to the new one', true],
    ['elsewhere: the new one is read out', false],
  ])('#724: "held" turns into "replaced" without a press, the focus %s', async (_, onNotice) => {
    const clock = vi.spyOn(playerClock, 'now').mockReturnValue(1_000_000);
    let stored = attempt();
    const fake = api({
      [PUT]: () => Promise.reject(new TypeError('Failed to fetch')),
      'GET /api/attempts/a1': () => json(stored),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    await question('Která kost je nejdelší?');
    stored = attempt({ savedAnswers: [{ questionId: 'q2', savedSeq: 2, answer: { type: 'OPEN_TEXT', text: 'x' } }] });
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await screen.findByText(t('player.stale.held'));
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 1 }) }));
    await user.click(screen.getByRole('radio', { name: 'Femur' }));
    if (onNotice) document.getElementById('quiz-stale')!.focus();
    stored = attempt({ savedAnswers: [{ questionId: 'q1', savedSeq: 3, answer: answerOfA2 }] });
    clock.mockReturnValue(1_100_000);
    await act(async () => void window.dispatchEvent(new Event('focus')));
    const notice = () => document.getElementById('quiz-stale')!;
    await waitFor(() => expect(notice().textContent).toContain(t('player.stale.replaced')));
    const readOut = () => screen.queryAllByRole('status').filter((n) => n.textContent === t('player.stale.replaced'));
    if (onNotice) {
      await waitFor(() => expect(document.activeElement).toBe(notice()));
      expect(readOut()).toHaveLength(0);
    } else {
      expect(notice().contains(document.activeElement)).toBe(false);
      expect(readOut()).toHaveLength(1);
      // A later read that drops nothing: nothing is left to be read out.
      clock.mockReturnValue(1_200_000);
      await act(async () => void window.dispatchEvent(new Event('focus')));
      await waitFor(() => expect(readOut()).toHaveLength(0));
    }
  });

  it('#724: a reload of the answers that drops a change says so', async () => {
    let reads = 0;
    const fake = api({
      // The server holds a newer answer than this window sent: the page reloads the attempt.
      [PUT]: () => json({ ...timing(900), questionId: 'q1', savedSeq: 5, stored: false }),
      'GET /api/attempts/a1': () => ((reads += 1), elsewhere(5)),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    expect(await screen.findByText(t('player.stale.gaveWay'))).toBeTruthy();
    expect(reads).toBe(1);
  });

  it('both wrote the same number: the server kept the other answer, which is shown', async () => {
    vi.spyOn(playerClock, 'now').mockReturnValue(1_000_000);
    await answeredThenElsewhere(1);
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(chosen().checked).toBe(true));
  });

  /** Another window's answer arrives once the quiz is on its way: what was handed in stays on the screen. */
  async function handedInThen(arrive: () => Promise<unknown>, user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await screen.findByRole('button', { name: t('player.submit.sending') });
    await act(async () => void (await arrive()));
    await user.click(screen.getByRole('button', { name: t('player.nav.questionAnswered', { n: 1 }) }));
    expect((screen.getByRole('radio', { name: 'Femur' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText(t('player.stale.title'))).toBeNull();
  }
  /** A response held back until `release`. */
  function later(response: () => Response) {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    return { response: () => held.then(response), release: async () => release() };
  }
  const neverAnswers = () => new Promise<Response>(() => undefined);

  it('after the hand-in, the late reading of a check on coming back changes nothing', async () => {
    vi.spyOn(playerClock, 'now').mockReturnValue(1_000_000);
    const check = later(() => elsewhere(2));
    let reads = 0;
    const fake = api({
      [PUT]: saving(),
      // The check on coming back hangs; the read before the hand-in brings nothing new.
      'GET /api/attempts/a1': () => ((reads += 1) === 1 ? check.response() : json(attempt())),
      'POST /api/attempts/a1/submit': neverAnswers,
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await within(q1).findByText(t('player.save.saved'));
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(reads).toBe(1));
    await handedInThen(check.release, user);
  });

  it('after the hand-in, the late reading of the answers after a save changes nothing', async () => {
    const reload = later(() => elsewhere(5));
    let reads = 0;
    const fake = api({
      // The server holds a newer answer than this window sent: the page reads the attempt again.
      [PUT]: () => json({ ...timing(900), questionId: 'q1', savedSeq: 5, stored: false }),
      'GET /api/attempts/a1': () => ((reads += 1) === 1 ? reload.response() : json(attempt())),
      'POST /api/attempts/a1/submit': neverAnswers,
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await waitFor(() => expect(reads).toBe(1));
    await handedInThen(reload.release, user);
  });

  it('after the hand-in, another answer in the response of a save does not take the place of this one', async () => {
    const save = later(() =>
      json({ ...timing(900), questionId: 'q1', savedSeq: 1, stored: false, storedAnswer: answerOfA2 }),
    );
    const fake = api({
      [PUT]: save.response,
      'GET /api/attempts/a1': () => json(attempt()),
      'POST /api/attempts/a1/submit': neverAnswers,
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await handedInThen(save.release, user);
  });

  it('left and back within the spacing of time checks: the answers are read again', async () => {
    vi.spyOn(playerClock, 'now').mockReturnValue(1_000_000);
    const { fake } = await answeredThenElsewhere(2);
    const before = fake.callsTo('GET', '/api/attempts/a1').length;
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await act(async () => void window.dispatchEvent(new Event('blur')));
    await act(async () => void window.dispatchEvent(new Event('focus')));
    expect(fake.callsTo('GET', '/api/attempts/a1')).toHaveLength(before + 2);
  });

  it('handing in first shows the stored answers; the next press hands in', async () => {
    const { fake, user } = await answeredThenElsewhere(2);
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    const said = await screen.findByText(t('player.stale.held'));
    // Read once: the focus is on it, so it is no live region.
    expect(said.closest('[aria-live]')?.getAttribute('aria-live')).toBe('off');
    expect(submitCalls(fake)).toHaveLength(0);
    expect(document.activeElement?.contains(said)).toBe(true);
    await user.click(screen.getByRole('button', { name: t('player.nav.questionAnswered', { n: 1 }) }));
    expect(chosen().checked).toBe(true);
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
  });

  it('left while the server is asked before handing in: the newer answers hold it back, and that is said', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    const { fake, user } = await answeredThenElsewhere(2, {
      'GET /api/attempts/a1': () => ((reads += 1), held.then(() => elsewhere(2))),
    });
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(reads).toBe(1));
    await act(async () => void (await goTo('/quizzes/results')));
    await act(async () => release());
    await waitFor(() => expect(titles()).toContain(t('player.left.notSubmitted')));
    expect(submitCalls(fake)).toHaveLength(0);
  });

  it('a hand-in that fails leaves the keyboard on the button to try again', async () => {
    const { user } = await answeredThenElsewhere(2, {
      'GET /api/attempts/a1': () => Promise.reject(new TypeError('Failed to fetch')),
      // The pressed button is disabled meanwhile: a browser then drops the focus.
      'POST /api/attempts/a1/submit': () => {
        (document.activeElement as HTMLElement | null)?.blur();
        return Promise.reject(new TypeError('Failed to fetch'));
      },
    });
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    const submit = await screen.findByRole('button', { name: t('player.submit.confirm') });
    await user.click(submit);
    await screen.findByText(t('player.left.submitUnknown'));
    await waitFor(() => expect((document.activeElement as HTMLElement).id).toBe('quiz-submit'));
  });

  it('left while the server is asked before handing in: a refusal of the hand-in is said', async () => {
    const read = later(() => json(attempt()));
    let reads = 0;
    const { fake, user } = await answeredThenElsewhere(2, {
      'GET /api/attempts/a1': () => ((reads += 1), read.response()),
      'POST /api/attempts/a1/submit': () => problem(422, 'INVALID'),
    });
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(reads).toBe(1));
    await act(async () => void (await goTo('/quizzes/results')));
    await act(async () => void (await read.release()));
    await waitFor(() => expect(titles()).toContain(t('player.left.notSubmitted')));
    expect(submitCalls(fake)).toHaveLength(1);
  });

  /** Presses "Odevzdat" with a read before it that answers only when released, with another window's answer. */
  async function handingInOverSlowRead() {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    const { fake, user } = await answeredThenElsewhere(2, {
      'GET /api/attempts/a1': () => ((reads += 1), held.then(() => elsewhere(2))),
    });
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(reads).toBe(1));
    expect(submitCalls(fake)).toHaveLength(0);
    return { fake, release: () => act(async () => release()) };
  }

  it('a read that does not answer is given up after a few seconds and the quiz is handed in', async () => {
    const { fake, release } = await handingInOverSlowRead();
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1), { timeout: 4000 });
    // Its late answer changes nothing.
    await release();
    expect(screen.queryByText(t('player.stale.text'))).toBeNull();
    expect(submitCalls(fake)).toHaveLength(1);
  }, 10_000);

  it('the time ends while the server is asked: handed in once, at once', async () => {
    const clock = vi.spyOn(playerClock, 'now').mockReturnValue(1_000_000);
    const { fake, release } = await handingInOverSlowRead();
    clock.mockReturnValue(1_000_000 + 901_000);
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    await release();
    expect(submitCalls(fake)).toHaveLength(1);
    expect(screen.queryByText(t('player.stale.text'))).toBeNull();
  });

  it('the time ends while the server is asked: the read that comes back later leaves the hand-in alone', async () => {
    const clock = vi.spyOn(playerClock, 'now').mockReturnValue(1_000_000);
    const read = later(() => elsewhere(2));
    const { fake, user } = await answeredThenElsewhere(2, {
      'GET /api/attempts/a1': read.response,
      'POST /api/attempts/a1/submit': neverAnswers,
    });
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    clock.mockReturnValue(1_000_000 + 901_000);
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1), { timeout: 2000 });
    await act(async () => void (await read.release()));
    expect(screen.queryByText(t('player.stale.title'))).toBeNull();
    expect(screen.getByRole('button', { name: t('player.submit.sending') })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('player.nav.questionAnswered', { n: 1 }) }));
    expect((screen.getByRole('radio', { name: 'Femur' }) as HTMLInputElement).checked).toBe(true);
  });

  it('left while the server is asked and signing in put off: it is said that the quiz was not handed in', async () => {
    const client = getAuthClient();
    auth.port.refresh.mockRejectedValueOnce(
      Object.assign(new Error('invalid_grant'), { name: 'ErrorResponse', error: 'invalid_grant' }),
    );
    try {
      const { fake, user } = await answeredThenElsewhere(2, {
        'GET /api/attempts/a1': () => problem(401, 'UNAUTHENTICATED'),
      });
      await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
      await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
      await waitFor(() => expect(client.getState().status).toBe('expired'));
      await act(async () => void (await goTo('/quizzes/results')));
      await act(async () => client.dismissReauthentication());
      await waitFor(() => expect(titles()).toContain(t('player.left.notSubmitted')));
      expect(submitCalls(fake)).toHaveLength(0);
    } finally {
      // The client is the file's: the next test is signed in again.
      await act(async () => void (await client.reauthenticate()));
    }
  });

  it('asked about signing out while the server is asked: handed in without waiting', async () => {
    const { fake } = await handingInOverSlowRead();
    const detail: SignOutCheck = {};
    await act(async () => void window.dispatchEvent(new CustomEvent(SIGN_OUT_CHECK_EVENT, { detail })));
    await waitFor(() => expect(submitCalls(fake)).toHaveLength(1), { timeout: 500 });
  });

  it('a check on coming back does not take the answers from under a press that waits for its own', async () => {
    vi.spyOn(playerClock, 'now').mockReturnValue(1_000_000);
    const { fake, release } = await handingInOverSlowRead();
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await release();
    await screen.findByText(t('player.stale.held'));
    expect(submitCalls(fake)).toHaveLength(0);
  });

  it('a reload that changes the answers under a press holds it back too', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    const fake = api({
      // The server holds a newer answer than this window sent: the page reloads the attempt.
      [PUT]: () => json({ ...timing(900), questionId: 'q1', savedSeq: 5, stored: false }),
      'GET /api/attempts/a1': () => ((reads += 1) === 1 ? held.then(() => elsewhere(5)) : json(attempt())),
      'POST /api/attempts/a1/submit': () => json(result(), 201),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await waitFor(() => expect(reads).toBe(1));
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    const confirm = await screen.findByRole('button', { name: t('player.submit.confirm') });
    // The reload answers while the press waits for its own read, which brings nothing new.
    fake.api.mockImplementationOnce(async () => {
      await act(async () => release());
      return json(attempt({ savedAnswers: [{ questionId: 'q1', savedSeq: 5, answer: answerOfA2 }] }));
    });
    await user.click(confirm);
    // The change sent from here gave way with that reload (#724).
    await screen.findByText(t('player.stale.replaced'));
    expect(submitCalls(fake)).toHaveLength(0);
  });

  describe('the attempt opened again while a press waits for its read', () => {
    /** Presses over a read that hangs, leaves, and (with `back`) continues the attempt again. */
    let unhold: () => void = () => undefined;
    async function pressedAndLeft(over: Parameters<typeof api>[0] = {}, { saved = true } = {}) {
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      let reads = 0;
      let answeredElsewhere: string | null = null;
      const running = { attemptId: 'a1', answeredCount: 1, questionCount: 6, ...timing(900) };
      let left = false;
      const fake = api({
        [PUT]: saving(),
        'GET /api/attempts': () =>
          json({ quizId: 'quiz1', attemptsUsed: 1, maxAttempts: null, running: left ? running : null }),
        'GET /api/attempts/a1': async () => {
          // What the server held when it was asked.
          const saved = answeredElsewhere
            ? [{ questionId: 'q1', savedSeq: 2, answer: answerOfA2 }]
            : [{ questionId: 'q1', savedSeq: 1, answer: { type: 'SINGLE_CHOICE' as const, itemId: 'a1' } }];
          if ((reads += 1) === 1) await held;
          return json(attempt({ savedAnswers: saved }));
        },
        'POST /api/attempts/a1/submit': () => json(result(), 201),
        ...over,
      });
      vi.stubGlobal('fetch', fake.api);
      const user = userEvent.setup({ delay: null });
      render(started(i18n, PATH));
      const q1 = await question('Která kost je nejdelší?');
      await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
      if (saved) await within(q1).findByText(t('player.save.saved'));
      await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
      await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
      if (!over['GET /api/attempts/a1']) await waitFor(() => expect(reads).toBe(1));
      left = true;
      await act(async () => void (await goTo('/quizzes/results')));
      const back = async () => {
        answeredElsewhere = 'a2';
        await act(async () => void (await goTo(PATH)));
        await user.click(await screen.findByRole('button', { name: t('player.resume.continue') }));
        await firstQuestion();
      };
      return { fake, user, back, release: () => act(async () => release()) };
    }

    it('nothing is handed in under it; the newer answer stays and a new press sends one submission', async () => {
      const { fake, user, back, release } = await pressedAndLeft();
      await back();
      await release();
      expect(chosen().checked).toBe(true);
      expect(submitCalls(fake)).toHaveLength(0);
      await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
      await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
      await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
      expect((submitCalls(fake)[0]!.body as AttemptSubmit).answers).toEqual([]);
    });

    it('an answer the left page could not send never goes over the one given after coming back', async () => {
      let online = false;
      const save = saving();
      const { fake, user, back, release } = await pressedAndLeft(
        {
          [PUT]: (call) => (online ? save(call) : Promise.reject(new TypeError('Failed to fetch'))),
          'GET /api/attempts/a1': (() => {
            let reads = 0;
            let free: () => void = () => undefined;
            const held = new Promise<void>((resolve) => (free = resolve));
            unhold = free;
            return async () => {
              if ((reads += 1) === 1) await held;
              return json(attempt());
            };
          })(),
        },
        { saved: false },
      );
      online = true;
      await back();
      await user.click(screen.getByRole('radio', { name: 'Tibia' }));
      await within(await question('Která kost je nejdelší?')).findByText(t('player.save.saved'));
      await act(async () => unhold());
      await release();
      expect(submitCalls(fake)).toHaveLength(0);
      const sent = fake.callsTo('PUT', '/api/attempts/a1/answers/q1').map((c) => c.body as AnswerSave);
      const newest = sent.reduce((a, b) => (b.clientSeq > a.clientSeq ? b : a));
      expect(newest.answer).toEqual(answerOfA2);
      expect(sent.filter((c) => c.clientSeq >= newest.clientSeq)).toEqual([newest]);
    });

    it('not come back to: handed in once', async () => {
      const { fake, release } = await pressedAndLeft();
      await release();
      await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
      await waitFor(() => expect(titles()).toContain(t('player.submit.done')));
      expect(submitCalls(fake)).toHaveLength(1);
    });

    it('the time ends during it: the page that is open hands in, once', async () => {
      const clock = vi.spyOn(playerClock, 'now').mockReturnValue(1_000_000);
      const { fake, back, release } = await pressedAndLeft();
      await back();
      clock.mockReturnValue(1_000_000 + 901_000);
      await waitFor(() => expect(submitCalls(fake)).toHaveLength(1), { timeout: 3000 });
      await release();
      expect(submitCalls(fake)).toHaveLength(1);
    });

    it('another quiz opened meanwhile does not touch it', async () => {
      const { fake, release } = await pressedAndLeft();
      await act(async () => void (await goTo('/quizzes/quiz2/attempt')));
      await release();
      await waitFor(() => expect(submitCalls(fake)).toHaveLength(1));
    });
  });
});

describe('a reload of the answers keeps what only this window has (#724)', () => {
  it('a waiting save and a typed answer stay in the form', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const stale = (call: FakeCall) =>
      held.then(() => json({ ...timing(900), questionId: call.path.split('/').pop()!, savedSeq: 9, stored: false }));
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': () => Promise.reject(new TypeError('Failed to fetch')),
      'PUT /api/attempts/a1/answers/q2': stale,
      'GET /api/attempts/a1': () => json(attempt()),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 2 }) }));
    await user.click(within(await question('Které kosti jsou v noze?')).getByRole('checkbox', { name: 'Fibula' }));
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 3 }) }));
    const field = within(await question('Jak se jmenuje stehenní kost?')).getByRole('textbox');
    await user.type(field, 'femur');
    await act(async () => release());
    await screen.findByText(t('player.stale.title'));
    expect((field as HTMLInputElement).value).toBe('femur');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionAnswered', { n: 1 }) }));
    const again = await question('Která kost je nejdelší?');
    expect((within(again).getByRole('radio', { name: 'Femur' }) as HTMLInputElement).checked).toBe(true);
  });
});

describe('another window took the same number (#743)', () => {
  it('its answer is shown, and it is said that the change gave way', async () => {
    let refused = false;
    const theirs = { questionId: 'q1', savedSeq: 1, answer: { type: 'SINGLE_CHOICE' as const, itemId: 'a2' } };
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': () => {
        refused = true;
        return json({ ...timing(900), questionId: 'q1', savedSeq: 1, stored: false });
      },
      'GET /api/attempts/a1': () => json(attempt(refused ? { savedAnswers: [theirs] } : {})),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await screen.findByText(t('player.stale.gaveWay'));
    expect((within(q1).getByRole('radio', { name: 'Tibia' }) as HTMLInputElement).checked).toBe(true);
  });

  it('the response carries its answer: shown with the notice even when the attempt cannot be read', async () => {
    let refused = false;
    const storedAnswer = { type: 'SINGLE_CHOICE' as const, itemId: 'a2' };
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': () => {
        refused = true;
        return json({ ...timing(900), questionId: 'q1', savedSeq: 1, stored: false, storedAnswer });
      },
      'GET /api/attempts/a1': () => (refused ? Promise.reject(new TypeError('offline')) : json(attempt())),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    const q1 = await question('Která kost je nejdelší?');
    await user.click(within(q1).getByRole('radio', { name: 'Femur' }));
    await screen.findByText(t('player.stale.gaveWay'));
    expect((within(q1).getByRole('radio', { name: 'Tibia' }) as HTMLInputElement).checked).toBe(true);
    expect(within(q1).getByText(t('player.save.saved'))).toBeTruthy();
  });
});

describe('a save’s response brings another answer while a press waits (#743)', () => {
  it('nothing is handed in under it, and it is said that the change gave way', async () => {
    let answerSave: () => void = () => undefined;
    let answerRead: () => void = () => undefined;
    const save = new Promise<void>((resolve) => (answerSave = resolve));
    const read = new Promise<void>((resolve) => (answerRead = resolve));
    const storedAnswer = { type: 'SINGLE_CHOICE' as const, itemId: 'a2' };
    let reads = 0;
    const fake = api({
      'PUT /api/attempts/a1/answers/q1': () =>
        save.then(() => json({ ...timing(900), questionId: 'q1', savedSeq: 1, stored: false, storedAnswer })),
      // The read before the hand-in answers when released, the reading after the save never does.
      'GET /api/attempts/a1': () =>
        (reads += 1) === 1
          ? read.then(() => json(attempt({ savedAnswers: [{ questionId: 'q1', savedSeq: 1, answer: storedAnswer }] })))
          : new Promise<Response>(() => undefined),
      'POST /api/attempts/a1/submit': () => json(result(), 201),
    });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup({ delay: null });
    render(started(i18n, PATH));
    await user.click(within(await question('Která kost je nejdelší?')).getByRole('radio', { name: 'Femur' }));
    await user.click(screen.getByRole('button', { name: t('player.nav.summary') }));
    await user.click(await screen.findByRole('button', { name: t('player.submit.confirm') }));
    await waitFor(() => expect(reads).toBe(1));
    await act(async () => answerSave());
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => answerRead());
    expect(await screen.findByText(t('player.stale.replaced'), { selector: '#quiz-stale *' })).toBeTruthy();
    expect(submitCalls(fake)).toHaveLength(0);
  });
});
