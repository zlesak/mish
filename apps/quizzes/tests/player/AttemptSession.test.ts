// The phases of a running attempt and the races between them, without React and without a page: the source answers when
// the test says so, the clock and the timers are fake. What the student sees of it: QuizPlayerPage.test.tsx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mish/api-client';
import type {
  AnswerSave,
  AnswerSaved,
  Attempt,
  AttemptSubmit,
  SavedAnswer,
  StudentAnswer,
} from '@mish/api-client/assessment';
import type { SignOutCheck } from '@mish/ui/leave-guard';
import {
  AttemptSession,
  isSending,
  problemOf,
  READ_BEFORE_HAND_IN_MS,
  RESYNC_MIN_MS,
  type SessionOptions,
} from '../../src/player/AttemptSession';
import type { AttemptQueue } from '../../src/player/localQueue';
import type { AttemptSource, SubmitResult } from '../../src/player/source';
import { leftPages, pendingPresses, Submission } from '../../src/player/submission';
import { attempt, questions, result, timing } from './fakeApi';

const login = vi.hoisted(() => ({ putOff: false }));
vi.mock('../../src/player/loginPutOff', () => ({ loginPutOff: () => login.putOff }));

const choice = (itemId: string): StudentAnswer => ({ type: 'SINGLE_CHOICE', itemId });
const text = (value: string): StudentAnswer => ({ type: 'OPEN_TEXT', text: value });
const stored = (answer: StudentAnswer, savedSeq = 1, questionId = 'q1'): SavedAnswer => ({
  questionId,
  savedSeq,
  answer,
});
const refusal = (status: number, code = 'VALIDATION_FAILED', params?: Record<string, unknown>) =>
  new ApiError({ type: 'about:blank', title: code, status, code, ...(params ? { params } : {}) });
const offline = () => new TypeError('Failed to fetch');
const closedElsewhere = () => refusal(409, 'ATTEMPT_CLOSED', { resultId: 'r1' });

/** A request the test answers. */
interface Asked<Args, Value> {
  args: Args;
  answer: (value: Value) => Promise<void>;
  refuse: (error: unknown) => Promise<void>;
}

/** Lets what was answered run to its end. */
const settle = () => vi.advanceTimersByTimeAsync(0);

/** Requests that wait for the test, in the order they were sent. */
function requests<Args extends unknown[], Value>() {
  const asked: Asked<Args, Value>[] = [];
  const ask = (...args: Args) =>
    new Promise<Value>((resolve, reject) => {
      asked.push({
        args,
        answer: (value) => (resolve(value), settle().then(() => undefined)),
        refuse: (error) => (reject(error as Error), settle().then(() => undefined)),
      });
    });
  return { asked, ask };
}

const sessions: AttemptSession[] = [];

function open(over: Partial<SessionOptions> = {}, opened: Partial<Attempt> = {}) {
  const reads = requests<[RequestInit?], Attempt>();
  const saves = requests<[string, AnswerSave], AnswerSaved>();
  const submits = requests<[AttemptSubmit, RequestInit], SubmitResult>();
  const source: AttemptSource = { read: reads.ask, save: saves.ask, submit: submits.ask };
  const queue = { write: vi.fn(), setTiming: vi.fn(), markClosed: vi.fn(), clear: vi.fn(async () => undefined) };
  const said = { onResult: vi.fn(), onLeft: vi.fn(), onWarning: vi.fn() };
  const page = { visible: true, noticeFocused: false };
  const checks = new Set<(found: SignOutCheck) => void>();
  const ticking = { count: 0 };
  const session = new AttemptSession({
    attempt: attempt(opened),
    source,
    queue: queue as unknown as AttemptQueue,
    queued: undefined,
    signedIn: true,
    now: () => Date.now(),
    after: (fn, ms) => {
      const id = setTimeout(fn, ms);
      return () => clearTimeout(id);
    },
    every: (fn, ms) => {
      ticking.count += 1;
      const id = setInterval(fn, ms);
      return () => {
        ticking.count -= 1;
        clearInterval(id);
      };
    },
    visible: () => page.visible,
    noticeFocused: () => page.noticeFocused,
    onSignOutCheck: (check) => {
      checks.add(check);
      return () => void checks.delete(check);
    },
    ...said,
    ...over,
  });
  sessions.push(session);
  return {
    session,
    saver: session.saver,
    reads: reads.asked,
    saves: saves.asked,
    submits: submits.asked,
    queue,
    page,
    checks,
    ticking,
    ...said,
    state: () => session.getSnapshot(),
    phase: () => session.getSnapshot().phase,
    /** What signing out is told. */
    signOut: () => {
      const found: SignOutCheck = {};
      for (const check of [...checks]) check(found);
      return found.attempt;
    },
  };
}
type Opened = ReturnType<typeof open>;

/** An attempt on its page. */
function started(...args: Parameters<typeof open>) {
  const page = open(...args);
  page.session.start();
  return page;
}

const saved = (over: Partial<AnswerSaved> = {}): AnswerSaved => ({
  ...timing(900),
  questionId: 'q1',
  savedSeq: 1,
  stored: true,
  ...over,
});

/** Pressed, and the server holds nothing else: the submission is on its way. */
async function pressed(page: Opened, server: Partial<Attempt> = {}) {
  void page.session.handIn();
  await page.reads.at(-1)!.answer(attempt(server));
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse(timing(900).serverNow) });
  // Submission hears the connection come back on `window`; there is no page here.
  vi.stubGlobal('window', new EventTarget());
  login.putOff = false;
});
afterEach(() => {
  for (const session of sessions.splice(0)) session.saver.stop();
  Submission.dropAll();
  pendingPresses.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('answering', () => {
  it('begins at the first question without an answer, and on the summary when all have one', () => {
    expect(open().phase()).toEqual({ kind: 'answering', problem: null });
    expect(open({}, { savedAnswers: [stored(choice('a1'))] }).state().step).toBe(1);
    expect(open({ queued: { q1: { answer: choice('a1'), seq: 1 } } }).state().step).toBe(1);
    const one = questions.slice(0, 1);
    expect(open({}, { questions: one, savedAnswers: [stored(choice('a1'))] }).state().step).toBe(1);
  });

  it('does nothing before the start', async () => {
    const page = open({ queued: { q1: { answer: choice('a1'), seq: 1 } } }, timing(0));
    await vi.advanceTimersByTimeAsync(5000);
    expect([page.reads, page.saves, page.submits]).toEqual([[], [], []]);
    expect(page.checks.size).toBe(0);
    page.session.start();
    expect(page.saves.map((s) => s.args)).toEqual([['q1', { clientSeq: 1, answer: choice('a1') }]]);
  });

  it('gives the same snapshot until something changes; a second of the time is no change', async () => {
    const page = started();
    const changed = vi.fn();
    const off = page.session.subscribe(changed);
    const before = page.state();
    await vi.advanceTimersByTimeAsync(5000);
    page.session.goTo(before.step);
    expect(page.state()).toBe(before);
    expect(changed).not.toHaveBeenCalled();
    page.saver.draft('q1', choice('a1'));
    expect(page.state()).not.toBe(before);
    expect(changed).toHaveBeenCalledTimes(1);
    off();
    page.session.goTo(3);
    expect(page.state().step).toBe(3);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('names the question whose answer the server refused, and goes on', async () => {
    const page = started();
    page.saver.set('q2', { type: 'MULTIPLE_CHOICE', itemIds: ['b1'] });
    await page.saves[0]!.refuse(refusal(422));
    expect(page.state().refused).toEqual({ writeLimit: false, number: 2 });
    expect(page.phase().kind).toBe('answering');
  });
});

describe('handing in', () => {
  it('reads, sends and goes to the result', async () => {
    const page = started();
    void page.session.handIn();
    expect(page.phase()).toEqual({ kind: 'reading' });
    expect(isSending(page.phase())).toBe(true);
    await page.reads[0]!.answer(attempt());
    expect(page.phase()).toMatchObject({ kind: 'submitting', problem: null });
    expect(isSending(page.phase())).toBe(true);
    await page.submits[0]!.answer(result());
    expect(page.phase()).toEqual({ kind: 'ended', ending: null, sending: false });
    expect(page.onResult.mock.calls).toEqual([['r1']]);
    expect(page.queue.clear).toHaveBeenCalled();
  });

  it('pressed again in any phase sends no second one', async () => {
    const page = started();
    void page.session.handIn();
    void page.session.handIn();
    expect(page.reads).toHaveLength(1);
    await page.reads[0]!.answer(attempt());
    void page.session.handIn();
    await settle();
    await page.submits[0]!.answer(result());
    void page.session.handIn();
    await settle();
    expect(page.reads).toHaveLength(1);
    expect(page.submits).toHaveLength(1);
    expect(page.onResult).toHaveBeenCalledTimes(1);
  });

  it('a read that does not answer is given up', async () => {
    const page = started();
    void page.session.handIn();
    await vi.advanceTimersByTimeAsync(READ_BEFORE_HAND_IN_MS - 1);
    expect(page.phase().kind).toBe('reading');
    await vi.advanceTimersByTimeAsync(1);
    expect(page.phase().kind).toBe('submitting');
    expect(page.reads[0]!.args[0]?.signal?.aborted).toBe(true);
  });

  it('a read that fails changes nothing', async () => {
    const page = started();
    void page.session.handIn();
    await page.reads[0]!.refuse(offline());
    expect(page.submits).toHaveLength(1);
  });

  it('refused: answering again with the problem, what is being typed is saved, and the next press sends', async () => {
    const page = started();
    page.session.goTo(2);
    page.saver.draft('q3', text('femur'));
    await pressed(page);
    expect(page.submits[0]!.args[0].answers).toEqual([{ questionId: 'q3', answer: text('femur') }]);
    const error = refusal(422);
    await page.submits[0]!.refuse(error);
    expect(page.phase()).toEqual({ kind: 'answering', problem: { error, unsure: false } });
    expect(page.state().toSubmit).toBe(1);
    expect(page.saves.map((s) => s.args[0])).toEqual(['q3']);
    void page.session.handIn();
    expect(problemOf(page.phase())).toBeNull();
    await page.reads.at(-1)!.answer(attempt());
    expect(page.submits).toHaveLength(2);
  });

  it('without an answer: the server may hold it, and a later refusal does not change that', async () => {
    const page = started();
    await pressed(page);
    await page.submits[0]!.refuse(offline());
    expect(problemOf(page.phase())?.unsure).toBe(true);
    await pressed(page);
    await page.submits[1]!.refuse(refusal(422));
    expect(problemOf(page.phase())?.unsure).toBe(true);
    await pressed(page);
    // The session ended: nothing new is known about the tries before.
    await page.submits[2]!.refuse(refusal(401, 'UNAUTHENTICATED'));
    expect(problemOf(page.phase())?.unsure).toBe(true);
  });

  it('closed elsewhere before it: the end names what the closed attempt does not hold', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await pressed(page);
    await page.submits[0]!.refuse(closedElsewhere());
    expect(page.phase()).toEqual({ kind: 'ended', ending: { kind: 'closed', resultId: 'r1' }, sending: false });
    await page.reads.at(-1)!.answer(attempt({ state: 'submitted', resultId: 'r1' }));
    expect(page.phase()).toMatchObject({ ending: { kind: 'closed', uncounted: [1], reason: 'elsewhere' } });
  });

  it('signing in put off: nothing is sent and the page says to press again', async () => {
    const page = started();
    void page.session.handIn();
    login.putOff = true;
    const error = refusal(401, 'UNAUTHENTICATED');
    await page.reads[0]!.refuse(error);
    expect(page.phase()).toEqual({ kind: 'answering', problem: { error, unsure: false } });
    expect(page.state().toSubmit).toBe(1);
    expect(page.submits).toHaveLength(0);
  });
});

describe('a save in flight at the submission', () => {
  it('its answer goes with the submission', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await pressed(page);
    expect(page.submits[0]!.args[0].answers).toEqual([{ questionId: 'q1', answer: choice('a1') }]);
  });

  it('another window’s answer in its response does not take the place of the one handed in', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await pressed(page);
    await page.saves[0]!.answer(saved({ savedSeq: 5, stored: false, storedAnswer: choice('a2') }));
    expect(page.saver.answer('q1')).toEqual(choice('a1'));
    // Nor does the read it asks for.
    await page.reads.at(-1)!.answer(attempt({ savedAnswers: [stored(choice('a2'), 5)] }));
    expect(page.saver.answer('q1')).toEqual(choice('a1'));
    expect(page.state().stale).toBe(false);
  });

  it('refused as closed: the submission says the end, not the save', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await pressed(page);
    const { length } = page.reads;
    await page.saves[0]!.refuse(closedElsewhere());
    expect(page.phase().kind).toBe('submitting');
    expect(page.reads).toHaveLength(length);
    await page.submits[0]!.answer(result());
    expect(page.phase()).toMatchObject({ kind: 'ended', ending: null });
    expect(page.onResult).toHaveBeenCalledWith('r1');
  });

  it('refused as closed, and the submission fails: closed after all', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await pressed(page);
    await page.saves[0]!.refuse(closedElsewhere());
    await page.submits[0]!.refuse(refusal(422));
    expect(page.phase()).toMatchObject({ kind: 'ended', ending: { kind: 'closed', resultId: 'r1' } });
  });
});

describe('the time', () => {
  it('warns once a minute before the end, and hands in once at the end', async () => {
    const page = started({}, timing(62));
    // ASM-098: 62 s are left, so the five minute notice is there at once.
    expect(page.onWarning.mock.calls).toEqual([[true]]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(page.onWarning.mock.calls).toEqual([[true], [false]]);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(page.submits).toHaveLength(1);
    expect(page.reads).toHaveLength(0);
    await page.submits[0]!.answer(result());
    expect(page.phase()).toMatchObject({ ending: { kind: 'expired', resultId: 'r1', uncounted: [] } });
    expect(page.onResult).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(page.submits).toHaveLength(1);
    expect(page.onWarning).toHaveBeenCalledTimes(2);
  });

  it('without a limit nothing ticks', () => {
    expect(started({}, timing(null)).ticking.count).toBe(0);
  });

  it('ends during a save: the answer goes with the submission, and its late response changes nothing', async () => {
    const page = started({}, timing(3));
    page.saver.set('q1', choice('a1'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(page.submits.map((s) => s.args[0].answers)).toEqual([[{ questionId: 'q1', answer: choice('a1') }]]);
    await page.submits[0]!.answer(result());
    const ended = page.state();
    await page.saves[0]!.refuse(closedElsewhere());
    expect(page.state()).toBe(ended);
  });

  it('ends during the read of a press: one submission, and the read decides nothing', async () => {
    const page = started({}, timing(3));
    page.saver.set('q1', choice('a1'));
    void page.session.handIn();
    await vi.advanceTimersByTimeAsync(2000);
    expect(page.phase().kind).toBe('submitting');
    await page.reads[0]!.answer(attempt({ savedAnswers: [stored(choice('a2'), 7)] }));
    expect(page.saver.answer('q1')).toEqual(choice('a1'));
    expect(page.submits).toHaveLength(1);
    expect(page.phase().kind).toBe('submitting');
  });

  it('ends during the read of a press, and the submission is refused: the press is over, only a new one sends', async () => {
    const page = started({}, timing(3));
    void page.session.handIn();
    await vi.advanceTimersByTimeAsync(2000);
    await page.submits[0]!.refuse(refusal(422));
    await page.reads[0]!.answer(attempt());
    await vi.advanceTimersByTimeAsync(READ_BEFORE_HAND_IN_MS);
    expect(page.submits).toHaveLength(1);
    expect(page.phase().kind).toBe('answering');
    expect(pendingPresses.size).toBe(0);
    await pressed(page);
    expect(page.submits).toHaveLength(2);
  });

  it('ends during a pressed submission: no second one, and a failed try goes again by itself', async () => {
    const page = started({}, timing(3));
    await pressed(page, timing(3));
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.submits).toHaveLength(1);
    const error = offline();
    await page.submits[0]!.refuse(error);
    expect(page.phase()).toMatchObject({ kind: 'submitting', problem: { error, unsure: true } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.submits).toHaveLength(2);
    await page.submits[1]!.answer(result());
    expect(page.phase()).toEqual({ kind: 'ended', ending: null, sending: false });
  });

  it('a submission that came too late names the answers the result does not hold', async () => {
    const page = started({}, timing(3));
    page.session.goTo(2);
    page.saver.set('q3', text('tibia'));
    await vi.advanceTimersByTimeAsync(3000);
    await page.submits[0]!.answer({ ...result({ completion: 'expired' }), notCounted: ['q3'] });
    expect(page.phase()).toMatchObject({ ending: { kind: 'expired', uncounted: [3] } });
  });

  it('too late, and the server does not say which answers it left out: the result is compared', async () => {
    const page = started({}, timing(3));
    page.saver.set('q3', text('tibia'));
    await vi.advanceTimersByTimeAsync(3000);
    await page.submits[0]!.answer(result({ completion: 'expired' }));
    expect(page.phase()).toMatchObject({ ending: { kind: 'expired', uncounted: [3], reason: 'time' } });
  });

  it('an answer the server had refused is named too: it went with no submission', async () => {
    const page = started({}, timing(3));
    page.saver.set('q2', { type: 'MULTIPLE_CHOICE', itemIds: ['b1'] });
    await page.saves[0]!.refuse(refusal(422));
    await vi.advanceTimersByTimeAsync(3000);
    expect(page.submits[0]!.args[0].answers).toEqual([]);
    await page.submits[0]!.answer(result());
    expect(page.phase()).toMatchObject({ ending: { kind: 'expired', uncounted: [2], reason: 'refused' } });
  });

  it('a save brings the server’s time', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await page.saves[0]!.answer(saved(timing(20)));
    expect(page.session.countdown.left(Date.now())).toBe(20);
    expect(page.queue.setTiming).toHaveBeenCalledWith(timing(20).deadline, timing(20).serverNow);
  });
});

describe('closed without this page', () => {
  it('a save finds it: the record of the answers stays until the closed attempt is read', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await page.saves[0]!.refuse(closedElsewhere());
    expect(page.phase()).toEqual({ kind: 'ended', ending: { kind: 'closed', resultId: 'r1' }, sending: false });
    expect(page.onLeft).toHaveBeenCalledWith({ kind: 'withdraw' });
    expect(page.queue.markClosed).toHaveBeenCalledTimes(1);
    expect(page.queue.clear).not.toHaveBeenCalled();
    await page.reads[0]!.answer(attempt({ state: 'closed', resultId: 'r1' }));
    expect(page.phase()).toMatchObject({ ending: { uncounted: [1], reason: 'time' } });
    expect(page.queue.clear).toHaveBeenCalledTimes(1);
  });

  it('the closed attempt cannot be read: nothing is claimed and the record stays', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await page.saves[0]!.refuse(closedElsewhere());
    await page.reads[0]!.refuse(offline());
    expect(page.phase()).toMatchObject({ ending: { kind: 'closed', resultId: 'r1' } });
    expect(page.phase()).not.toHaveProperty('ending.uncounted');
    expect(page.queue.clear).not.toHaveBeenCalled();
  });

  it('a check on coming back finds it: the end, and nothing is sent or asked any more', async () => {
    const page = started({}, timing(100));
    page.session.returned();
    await page.reads[0]!.answer(attempt({ state: 'submitted', resultId: 'r1' }));
    expect(page.phase()).toMatchObject({ kind: 'ended', ending: { kind: 'closed', resultId: 'r1' } });
    page.session.online();
    void page.session.handIn();
    await vi.advanceTimersByTimeAsync(200_000);
    expect(page.reads).toHaveLength(1);
    expect(page.submits).toHaveLength(0);
    // Only the five minute notice of the start (ASM-098); the last minute never comes.
    expect(page.onWarning.mock.calls).toEqual([[true]]);
  });

  it('found while a press reads: nothing is handed in after it', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    void page.session.handIn();
    await page.saves[0]!.refuse(closedElsewhere());
    expect(page.phase()).toMatchObject({ kind: 'ended', sending: true });
    await page.reads[0]!.answer(attempt());
    expect(page.submits).toHaveLength(0);
    expect(page.phase()).toMatchObject({ kind: 'ended', sending: true });
  });
});

describe('handed in from another window', () => {
  const theirs = { ...result(), notCounted: ['q3', 'q1'] };

  it('a press: the answers written here that the result does not hold are named, not skipped over', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    page.saver.draft('q3', text('tibia'));
    await pressed(page);
    await page.submits[0]!.answer(theirs);
    expect(page.phase()).toEqual({
      kind: 'ended',
      ending: { kind: 'closed', resultId: 'r1', uncounted: [1, 3], reason: 'elsewhere' },
      sending: false,
    });
    expect(page.onResult).not.toHaveBeenCalled();
  });

  it('a press with nothing lost goes to the result', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await pressed(page);
    await page.submits[0]!.answer({ ...result(), notCounted: [] });
    expect(page.onResult.mock.calls).toEqual([['r1']]);
  });

  it('the end of the time: the same, not that everything was included', async () => {
    const page = started({}, timing(3));
    page.saver.set('q1', choice('a1'));
    await vi.advanceTimersByTimeAsync(3000);
    await page.submits[0]!.answer({ ...result(), notCounted: ['q1'] });
    expect(page.phase()).toMatchObject({ ending: { kind: 'closed', uncounted: [1], reason: 'elsewhere' } });
  });

  it('after leaving: a message names them, and nothing waits for the next visit', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await pressed(page);
    page.session.stop();
    page.onLeft.mockClear();
    await page.submits[0]!.answer({ ...result(), notCounted: ['q1'] });
    expect(page.onLeft.mock.calls).toEqual([[{ kind: 'uncounted', numbers: [1] }]]);
    expect(leftPages.size).toBe(0);
  });
});

describe('another window', () => {
  const theirs = attempt({ savedAnswers: [stored(choice('a2'), 7)] });

  it('a press shows its answers and hands nothing in; the next press does', async () => {
    const page = started();
    void page.session.handIn();
    await page.reads[0]!.answer(theirs);
    expect(page.phase()).toEqual({ kind: 'answering', problem: null });
    expect(page.state()).toMatchObject({ stale: 'held', spoken: false, toNotice: 1 });
    expect(page.saver.answer('q1')).toEqual(choice('a2'));
    expect(page.submits).toHaveLength(0);
    void page.session.handIn();
    await page.reads[1]!.answer(theirs);
    expect(page.submits).toHaveLength(1);
    expect(page.state().stale).toBe('loaded');
  });

  it('a press under which a change gave way says so', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    void page.session.handIn();
    await page.reads[0]!.answer(theirs);
    expect(page.state().stale).toBe('replaced');
    await pressed(page, theirs);
    expect(page.state().stale).toBe('gaveWay');
  });

  it('a save’s response or the read after it that changes the answers holds a waiting press', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    void page.session.handIn();
    await page.saves[0]!.answer(saved({ savedSeq: 7, stored: false, storedAnswer: choice('a2') }));
    await page.reads[0]!.answer(theirs);
    expect(page.state().stale).toBe('replaced');
    expect(page.submits).toHaveLength(0);

    Submission.dropAll();
    const other = started();
    other.saver.set('q1', choice('a1'));
    await other.saves[0]!.answer(saved({ savedSeq: 7, stored: false }));
    void other.session.handIn();
    await other.reads[0]!.answer(theirs);
    expect(other.state().attempt).toBe(theirs);
    // Read before the other window wrote: the press alone would see nothing new.
    await other.reads[1]!.answer(attempt());
    expect(other.state().stale).toBe('replaced');
    expect(other.submits).toHaveLength(0);
  });

  it('the read after a save that finds the attempt closed ends it, with what it does not hold', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await page.saves[0]!.answer(saved({ savedSeq: 7, stored: false }));
    await page.reads[0]!.answer(attempt({ state: 'submitted', resultId: 'r1' }));
    expect(page.phase()).toMatchObject({ kind: 'ended', ending: { kind: 'closed', resultId: 'r1' } });
    expect(page.reads).toHaveLength(1);
  });

  it('the read after a save brings the server’s time', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await page.saves[0]!.answer(saved({ savedSeq: 7, stored: false }));
    await page.reads[0]!.answer(attempt({ ...timing(20), savedAnswers: [stored(choice('a2'), 7)] }));
    expect(page.session.countdown.left(Date.now())).toBe(20);
  });

  it('on coming back its answers are shown; a stronger notice stays', async () => {
    const page = started();
    page.session.returned();
    await page.reads[0]!.answer(theirs);
    expect(page.state()).toMatchObject({ stale: 'loaded', spoken: false, toNotice: 0 });
    page.saver.set('q1', choice('a1'));
    page.session.away();
    page.session.returned();
    await page.reads[1]!.answer(attempt({ savedAnswers: [stored(choice('a2'), 9)] }));
    expect(page.state()).toMatchObject({ stale: 'gaveWay', spoken: true });
    page.session.away();
    page.session.returned();
    await page.reads[2]!.answer(attempt({ savedAnswers: [stored(choice('a1'), 11)] }));
    expect(page.state()).toMatchObject({ stale: 'gaveWay', spoken: false });
  });

  it('a notice with the keyboard on it takes it again when it changes', async () => {
    const page = started();
    page.page.noticeFocused = true;
    page.session.returned();
    await page.reads[0]!.answer(theirs);
    expect(page.state()).toMatchObject({ stale: 'loaded', spoken: false, toNotice: 1 });
  });

  it('a check that began before the press leaves the answers to the press', async () => {
    const page = started();
    page.session.returned();
    void page.session.handIn();
    await page.reads[0]!.answer(theirs);
    expect(page.saver.answer('q1')).toBeUndefined();
    await page.reads[1]!.answer(theirs);
    expect(page.state().stale).toBe('held');
  });

  it('a check that ends after the hand-in changes nothing', async () => {
    const page = started();
    page.session.returned();
    await pressed(page);
    await page.reads[0]!.answer(attempt({ state: 'submitted', resultId: 'r1' }));
    expect(page.phase().kind).toBe('submitting');
  });
});

describe('coming back to the page', () => {
  it('asks at most once in a while, at once after the window was left, and never while hidden', async () => {
    const page = started();
    page.session.returned();
    page.session.returned();
    expect(page.reads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RESYNC_MIN_MS);
    page.session.returned();
    expect(page.reads).toHaveLength(2);
    page.session.away();
    page.page.visible = false;
    page.session.returned();
    expect(page.reads).toHaveLength(2);
    page.page.visible = true;
    page.session.returned();
    expect(page.reads).toHaveLength(3);
  });

  it('asks nothing while signing in is put off, a press reads or a submission is on its way', async () => {
    const page = started();
    login.putOff = true;
    page.session.returned();
    expect(page.reads).toHaveLength(0);
    login.putOff = false;
    void page.session.handIn();
    page.session.returned();
    expect(page.reads).toHaveLength(1);
    await page.reads[0]!.answer(attempt());
    page.session.online();
    expect(page.reads).toHaveLength(1);
  });

  it('back online a waiting save goes at once', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await page.saves[0]!.refuse(offline());
    page.session.online();
    expect(page.saves.map((s) => s.args[1].clientSeq)).toEqual([1, 1]);
  });

  it('signed in again: a waiting save goes, or the waiting submission alone', async () => {
    const page = started({}, timing(3));
    page.saver.set('q1', choice('a1'));
    await page.saves[0]!.refuse(refusal(401, 'UNAUTHENTICATED'));
    page.session.setSignedIn(true); // no change
    expect(page.saves).toHaveLength(1);
    page.session.setSignedIn(false);
    page.session.setSignedIn(true);
    expect(page.saves).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2000);
    await page.saves[1]!.refuse(refusal(401, 'UNAUTHENTICATED'));
    await page.submits[0]!.refuse(refusal(401, 'UNAUTHENTICATED'));
    page.session.setSignedIn(false);
    page.session.setSignedIn(true);
    expect(page.submits).toHaveLength(2);
    expect(page.saves).toHaveLength(2);
  });
});

describe('leaving the page', () => {
  it('a submission on its way: its success goes to the result', async () => {
    const page = started();
    await pressed(page);
    page.session.stop();
    await page.submits[0]!.answer(result());
    expect(page.onResult.mock.calls).toEqual([['r1']]);
    expect(page.phase().kind).toBe('ended');
  });

  it.each([
    ['refused', () => refusal(422), { kind: 'refused', timeUp: false }],
    ['without an answer', offline, { kind: 'unanswered' }],
    ['closed', closedElsewhere, { kind: 'closed' }],
  ])('a submission on its way: %s is said', async (_name, error, message) => {
    const page = started();
    await pressed(page);
    page.session.stop();
    page.onLeft.mockClear();
    await page.submits[0]!.refuse(error());
    expect(page.onLeft.mock.calls).toEqual([[message]]);
  });

  it('the session ended: nothing is said', async () => {
    const page = started();
    await pressed(page);
    page.session.stop();
    page.onLeft.mockClear();
    await page.submits[0]!.refuse(refusal(401, 'UNAUTHENTICATED'));
    expect(page.onLeft).not.toHaveBeenCalled();
  });

  it('while a press reads: handed in, and its end is said', async () => {
    const page = started();
    void page.session.handIn();
    page.session.stop();
    await page.reads[0]!.answer(attempt());
    page.onLeft.mockClear();
    await page.submits[0]!.refuse(refusal(422));
    expect(page.onLeft.mock.calls).toEqual([[{ kind: 'refused', timeUp: false }]]);
  });

  it('while a press reads, and another window answered: not handed in, which is said', async () => {
    const page = started();
    void page.session.handIn();
    page.session.stop();
    await page.reads[0]!.answer(attempt({ savedAnswers: [stored(choice('a2'), 7)] }));
    expect(page.onLeft.mock.calls).toEqual([[{ kind: 'refused', timeUp: false }]]);
    expect(page.submits).toHaveLength(0);
  });

  it('a press dropped by the attempt opened again hands nothing in', async () => {
    const page = started();
    void page.session.handIn();
    page.session.stop();
    pendingPresses.get('quiz1')!.abort('dropped');
    await settle();
    expect(page.submits).toHaveLength(0);
    expect(pendingPresses.size).toBe(0);
  });

  it('the time no longer hands in from there', async () => {
    const page = started({}, timing(3));
    page.session.stop();
    expect(page.ticking.count).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.submits).toHaveLength(0);
  });

  it('a save goes on, an answer that comes after is taken, and signing out asks until then', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    page.session.stop();
    expect(page.signOut()).toEqual({ unsent: true, timed: true });
    await page.saves[0]!.refuse(offline());
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.saves).toHaveLength(2);
    await page.saves[1]!.answer(saved());
    expect(page.saver.status('q1')).toBe('saved');
    expect(page.signOut()).toBeUndefined();
  });

  it('a save that finds the attempt closed after leaving: a message names what was lost, once', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    page.session.stop();
    await page.saves[0]!.refuse(closedElsewhere());
    expect(page.queue.clear).not.toHaveBeenCalled();
    await page.reads[0]!.answer(attempt({ state: 'closed', resultId: 'r1' }));
    expect(page.onLeft.mock.calls).toEqual([[{ kind: 'uncounted', numbers: [1] }]]);
    expect(page.queue.clear).toHaveBeenCalledTimes(1);
    expect(leftPages.size).toBe(0);
  });

  it('the closed attempt cannot be read after leaving: what was written waits for the next visit', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    page.session.stop();
    await page.saves[0]!.refuse(closedElsewhere());
    await page.reads[0]!.refuse(offline());
    expect(page.onLeft).not.toHaveBeenCalled();
    expect(leftPages.get('a1')?.saver.unsaved()).toEqual([{ questionId: 'q1', answer: choice('a1') }]);
  });

  it('a submission that ends after the newer page said what was lost says it no second time', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await pressed(page);
    page.session.stop();
    leftPages.get('a1')!.retire();
    page.onLeft.mockClear();
    await page.submits[0]!.answer({ ...result(), notCounted: ['q1'] });
    expect(page.onLeft).not.toHaveBeenCalled();
    expect(page.onResult).not.toHaveBeenCalled();
  });

  it('taken over while it reads the closed attempt: the newer page says it, not this one', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    page.session.stop();
    await page.saves[0]!.refuse(closedElsewhere());
    leftPages.get('a1')!.retire();
    await page.reads[0]!.answer(attempt({ state: 'closed', resultId: 'r1' }));
    expect(page.onLeft).not.toHaveBeenCalled();
  });

  it('once the dialog has named what was lost, nothing waits for the next visit', async () => {
    const page = started();
    page.saver.set('q1', choice('a1'));
    await page.saves[0]!.refuse(closedElsewhere());
    await page.reads[0]!.answer(attempt({ state: 'closed', resultId: 'r1' }));
    page.session.stop();
    expect(leftPages.size).toBe(0);
  });

  it('opened again: the new page takes over what is unsent, and the earlier one is silent', async () => {
    const earlier = started();
    earlier.saver.set('q1', choice('a1'));
    await earlier.saves[0]!.refuse(offline());
    earlier.session.stop();
    const later = started();
    expect(later.saves.map((s) => s.args)).toEqual([['q1', { clientSeq: 1, answer: choice('a1') }]]);
    expect(earlier.checks.size).toBe(0);
    expect(earlier.phase().kind).toBe('ended');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(earlier.saves).toHaveLength(1);
    expect(leftPages.size).toBe(0);
  });

  it.each([
    ['in time', 'submitted', [], []],
    ['too late', 'expired', ['q1'], [1]],
  ] as const)(
    'opened again with the time up, %s: what was unsent is handed in',
    async (_when, completion, notCounted, uncounted) => {
      const earlier = started();
      earlier.saver.set('q1', choice('a2'));
      await earlier.saves[0]!.refuse(offline());
      earlier.session.stop();
      const later = started({}, timing(0));
      expect(later.submits.map((s) => s.args[0].answers)).toEqual([[{ questionId: 'q1', answer: choice('a2') }]]);
      // The save beside it comes after the closing: the submission says the end.
      await later.saves[0]!.refuse(closedElsewhere());
      await later.submits[0]!.answer({ ...result({ completion }), notCounted: [...notCounted] });
      expect(later.phase()).toMatchObject({ ending: { kind: 'expired', uncounted } });
    },
  );

  it('opened again during a submission: joins it and sends no second one', async () => {
    const earlier = started();
    await pressed(earlier);
    earlier.session.stop();
    const later = started();
    expect(later.phase().kind).toBe('submitting');
    await earlier.submits[0]!.answer(result());
    expect(later.submits).toHaveLength(0);
    expect(later.onResult).toHaveBeenCalledWith('r1');
    expect(earlier.onResult).not.toHaveBeenCalled();
  });

  it('stopped and started at once (StrictMode): everything is there once', async () => {
    const page = started({ queued: { q1: { answer: choice('a1'), seq: 1 } } }, timing(3));
    page.session.stop();
    page.session.start();
    expect(page.saves).toHaveLength(1);
    expect(page.ticking.count).toBe(1);
    expect(page.checks.size).toBe(1);
    await vi.advanceTimersByTimeAsync(3000);
    page.session.stop();
    page.session.start();
    expect(page.submits).toHaveLength(1);
    await page.submits[0]!.answer(result());
    expect(page.phase()).toMatchObject({ ending: { kind: 'expired' } });
    page.session.stop();
    expect(page.signOut()).toBeUndefined();
  });
});

describe('what would be lost', () => {
  it('the browser asks while an answer is not on the server, and not once it goes with the submission', async () => {
    const page = started();
    expect(page.session.losesOnUnload).toBe(false);
    page.saver.set('q1', choice('a1'));
    expect(page.session.losesOnUnload).toBe(true);
    await pressed(page);
    expect(page.session.losesOnUnload).toBe(false);
  });

  it('signing out during the read of a press hands in at once', async () => {
    const page = started({}, timing(null));
    void page.session.handIn();
    expect(page.signOut()).toEqual({ unsent: false, timed: false });
    await settle();
    expect(page.submits).toHaveLength(1);
  });

  it('a trial loses nothing: nobody asks', () => {
    const trial = { mark: null, notice: null };
    const never = () => new Promise<never>(() => undefined);
    const page = started({ source: { read: never, save: never, submit: never, trial } });
    page.saver.set('q1', choice('a1'));
    expect(page.session.losesOnUnload).toBe(false);
    expect(page.checks.size).toBe(0);
    page.session.stop();
    expect(leftPages.size).toBe(0);
  });
});
