// @vitest-environment jsdom
// The attempt page as the student `bart` uses it (#89, R44, R48), against a fake assessment API at the fetch level.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { AnswerSave, AttemptSubmit, SingleChoiceAttemptQuestion } from '@mish/api-client/assessment';
import { fakeAuth, tokensFor } from '../test/auth';
import { currentLocation, loadI18n, remote, warmUp } from '../test/render';
import { playerClock } from './countdown';
import { attempt, fakeApi, json, problem, questions, result, timing, type FakeCall } from './fakeApi';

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
    const areas = props['areas'] as { letter: string }[];
    const select = props['onAreaSelect'] as (a: unknown) => void;
    return (
      <div
        data-testid="viewer"
        data-highlighted={(props['highlightedArea'] as { letter?: string } | null)?.letter ?? ''}
      >
        {areas.map((a) => (
          <button key={a.letter} type="button" onClick={() => select(a)}>
            {`model-${a.letter}`}
          </button>
        ))}
      </div>
    );
  },
}));
// The lazy model chunk resolves from the module cache (CONTEXT: preload lazy chunks in component tests).
await import('./TextureScene');
await import('./EndingDialog');

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quiz-player:${key}`, options);
const PATH = '/quizzes/quiz1/pokus';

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

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
  vi.stubGlobal('fetch', api().api);
  await warmUp(i18n, PATH);
});
beforeEach(() => {
  viewerProps.last = null;
});
afterEach(() => {
  cleanup();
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
    expect(screen.getByText(t('player.resume.time', { minutes: 5 }))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('player.resume.continue') }));
    const q1 = await question('Která kost je nejdelší?');
    // The saved answer is back (same answers after a closed window).
    expect((within(q1).getByRole('radio', { name: 'Tibia' }) as HTMLInputElement).checked).toBe(true);
    expect(fake.callsTo('POST', '/api/attempts')).toHaveLength(0);
  });

  it('a closed attempt (closed by the server on this read) goes straight to its result', async () => {
    vi.stubGlobal('fetch', api({ 'POST /api/attempts': () => json(attempt({ state: 'closed', resultId: 'r9' })) }).api);
    render(remote(i18n, PATH));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/vysledky/r9'));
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
    expect(timer.textContent).toBe(t('player.timer.minutes', { minutes: 5 }));
    expect(timer.getAttribute('aria-live')).toBe('off'); // announced by minutes only via the warning (#89 risks)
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
    expect(screen.getByRole('timer').textContent).toBe(t('player.timer.underMinute'));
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
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/vysledky/r1'));
  }, 20_000); // waits for real 1 s ticks of the countdown (state-gated, no fixed sleep)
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
    await waitFor(() => expect(screen.getByRole('timer').textContent).toBe(t('player.timer.underMinute')), {
      timeout: 4000,
    });
    expect(submitCalls(fake)).toHaveLength(1);
    release(json(result(), 201));
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/vysledky/r1'));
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
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/vysledky/r1'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('NIT-1: back in the tab the page asks the server how much is left and counts from the smaller value', async () => {
    const fake = api({ 'GET /api/attempts/a1': () => json(attempt(timing(120))) });
    vi.stubGlobal('fetch', fake.api);
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    expect(screen.getByRole('timer').textContent).toBe(t('player.timer.minutes', { minutes: 15 }));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(screen.getByRole('timer').textContent).toBe(t('player.timer.minutes', { minutes: 2 })));
    expect(fake.callsTo('GET', '/api/attempts/a1')).toHaveLength(1);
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
    await user.click(within(q2).getByRole('checkbox', { name: 'Fibula' })); // cleared again: still answered
    expect(screen.getByRole('button', { name: t('player.nav.questionAnswered', { n: 2 }) })).toBeTruthy();
    expect(screen.getByText(t('player.progress', { answered: 1, total: 6 }))).toBeTruthy();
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

  it('MAJOR-1: the order shown can be confirmed as the answer (keyboard, announced, answered)', async () => {
    const fake = api({ 'PUT /api/attempts/a1/answers/q5': saving() });
    vi.stubGlobal('fetch', fake.api);
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    await question('Která kost je nejdelší?');
    await user.click(screen.getByRole('button', { name: t('player.nav.questionUnanswered', { n: 5 }) }));
    const q5 = await question('Seřaďte od hlavy.');
    within(q5)
      .getByRole('button', { name: t('player.ordering.confirm') })
      .focus();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(fake.callsTo('PUT', '/api/attempts/a1/answers/q5')[0]?.body).toEqual({
        clientSeq: 1,
        answer: { type: 'ORDERING', order: ['o3', 'o1', 'o2'] }, // exactly the shuffled order on screen
      }),
    );
    expect(within(q5).getByRole('status').textContent).toBe(t('player.ordering.confirmed'));
    expect(screen.getByRole('button', { name: t('player.nav.questionAnswered', { n: 5 }) })).toBeTruthy();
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
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/vysledky/r7'));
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
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/vysledky/r1'));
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
            ? { type: 'MULTIPLE_CHOICE' as const, itemIds: [] }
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
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/vysledky/r1'));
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
