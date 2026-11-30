import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@mish/api-client';
import type { AnswerSave, AnswerSaved, StudentAnswer } from '@mish/api-client/assessment';
import { AnswerSaver, retryDelay, type SaverOptions } from './saves';

const single = (itemId: string): StudentAnswer => ({ type: 'SINGLE_CHOICE', itemId });
const timing = {
  startedAt: '2026-11-30T10:00:00Z',
  deadline: null,
  serverNow: '2026-11-30T10:01:00Z',
  remainingSeconds: null,
};

/**
 * A server that behaves like saveAttemptAnswer (ASM-054): it keeps an answer only with a higher clientSeq than the one
 * it has and always answers with the savedSeq it now holds. A request can be held back (`hold`) to arrive late.
 */
function fakeServer() {
  const saved = new Map<string, { seq: number; answer: StudentAnswer }>();
  const held: { release: () => void }[] = [];
  let holdNext = 0;
  const apply = (questionId: string, body: AnswerSave): AnswerSaved => {
    const current = saved.get(questionId);
    // No clientSeq at all (the mutant): last write wins, which is exactly what clientSeq exists to prevent.
    if (typeof body.clientSeq !== 'number' || !current || body.clientSeq > current.seq)
      saved.set(questionId, { seq: body.clientSeq, answer: body.answer });
    return { ...timing, questionId, savedSeq: saved.get(questionId)!.seq };
  };
  const send = vi.fn(async (questionId: string, body: AnswerSave): Promise<AnswerSaved> => {
    if (holdNext > 0) {
      holdNext -= 1;
      await new Promise<void>((resolve) => held.push({ release: resolve }));
    }
    return apply(questionId, body);
  });
  return {
    saved,
    send,
    holdNext: () => {
      holdNext += 1;
    },
    releaseAll: () => held.splice(0).forEach((h) => h.release()),
  };
}

function saverWith(
  send: SaverOptions['send'],
  over: Partial<SaverOptions> = {},
  initial: ConstructorParameters<typeof AnswerSaver>[0] = [],
) {
  const scheduled: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const events = {
    onTiming: vi.fn(),
    onClosed: vi.fn(),
    onStale: vi.fn(),
    onRefused: vi.fn(),
    onChange: vi.fn(),
  };
  const saver = new AnswerSaver(initial, {
    ...events,
    send,
    schedule: (fn, ms) => {
      const job = { fn, ms, cancelled: false };
      scheduled.push(job);
      return () => {
        job.cancelled = true;
      };
    },
    ...over,
  });
  return { saver, events, scheduled };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('saving answers (R48, ASM-054)', () => {
  it('ASM-054: a change that arrives late never overwrites the newer one (clientSeq orders them)', async () => {
    const server = fakeServer();
    const { saver } = saverWith(server.send);
    server.holdNext(); // the first change reaches the server only after the second one
    saver.set('q1', single('a'));
    saver.set('q1', single('b'));
    await settle();
    server.releaseAll();
    await settle();
    expect(server.saved.get('q1')?.answer).toEqual(single('b'));
    expect(saver.status('q1')).toBe('saved');
    expect(server.send.mock.calls.map(([, body]) => body.clientSeq)).toEqual([1, 2]);
  });

  it('ASM-054: numbering continues from the savedSeq the server returned, not from 1 after a reload', async () => {
    const server = fakeServer();
    server.saved.set('q1', { seq: 5, answer: single('a') });
    const { saver } = saverWith(server.send, {}, [{ questionId: 'q1', savedSeq: 5, answer: single('a') }]);
    saver.set('q1', single('b'));
    await settle();
    expect(server.send.mock.calls[0]?.[1].clientSeq).toBe(6);
    expect(server.saved.get('q1')).toEqual({ seq: 6, answer: single('b') });
  });

  it('ASM-054: a savedSeq above anything this page sent means another tab wrote: the page reloads the attempt', async () => {
    const send = vi.fn(async (questionId: string) => ({ ...timing, questionId, savedSeq: 9 }));
    const { saver, events } = saverWith(send);
    saver.set('q1', single('a'));
    await settle();
    expect(events.onStale).toHaveBeenCalledTimes(1);
  });

  it('ASM-054: a response for an older change of this page is not mistaken for another tab', async () => {
    const server = fakeServer();
    const { saver, events } = saverWith(server.send);
    server.holdNext();
    saver.set('q1', single('a'));
    saver.set('q1', single('b'));
    await settle();
    server.releaseAll();
    await settle();
    // The late first request is answered with savedSeq 2 (this page's own second change): not stale.
    expect(events.onStale).not.toHaveBeenCalled();
  });

  it('ASM-014: an open answer is kept as a draft while typing and goes with the submission if never sent', () => {
    const server = fakeServer();
    const { saver } = saverWith(server.send);
    saver.draft('q3', { type: 'OPEN_TEXT', text: 'mozek' });
    expect(server.send).not.toHaveBeenCalled();
    expect(saver.status('q3')).toBe('draft');
    expect(saver.unsaved()).toEqual([{ questionId: 'q3', answer: { type: 'OPEN_TEXT', text: 'mozek' } }]);
  });

  it('ASM-041: only answers the server has not confirmed go with the submission; untouched questions not at all', async () => {
    const server = fakeServer();
    const { saver } = saverWith(server.send);
    saver.set('q1', single('a'));
    await settle();
    saver.draft('q2', { type: 'OPEN_TEXT', text: 'x' });
    expect(saver.unsaved().map((u) => u.questionId)).toEqual(['q2']);
  });

  it('ASM-023: a question is answered from its first change, even when the value is cleared again', () => {
    const { saver } = saverWith(fakeServer().send);
    expect(saver.isAnswered('q1')).toBe(false);
    saver.set('q1', { type: 'MULTIPLE_CHOICE', itemIds: ['a'] });
    saver.set('q1', { type: 'MULTIPLE_CHOICE', itemIds: [] });
    expect(saver.isAnswered('q1')).toBe(true);
  });

  it('R48: a save without connection is retried in memory with a backoff and the page knows it is offline', async () => {
    let fail = true;
    const send = vi.fn(async (questionId: string, body: AnswerSave) => {
      if (fail) throw new TypeError('Failed to fetch');
      return { ...timing, questionId, savedSeq: body.clientSeq };
    });
    const { saver, scheduled } = saverWith(send);
    saver.set('q1', single('a'));
    await settle();
    expect(saver.offline).toBe(true);
    expect(saver.status('q1')).toBe('retrying');
    expect(scheduled.map((s) => s.ms)).toEqual([retryDelay(0)]);
    fail = false;
    scheduled[0]!.fn();
    await settle();
    expect(send.mock.calls.map(([, b]) => b.clientSeq)).toEqual([1, 1]); // the same change again (idempotent)
    expect(saver.offline).toBe(false);
    expect(saver.status('q1')).toBe('saved');
  });

  it('R48: a retry of a change that a newer one replaced is dropped', async () => {
    let fail = true;
    const send = vi.fn(async (questionId: string, body: AnswerSave) => {
      if (fail) throw new TypeError('Failed to fetch');
      return { ...timing, questionId, savedSeq: body.clientSeq };
    });
    const { saver, scheduled } = saverWith(send);
    saver.set('q1', single('a'));
    await settle();
    fail = false;
    saver.set('q1', single('b'));
    await settle();
    scheduled[0]!.fn();
    await settle();
    expect(send.mock.calls.map(([, b]) => b.clientSeq)).toEqual([1, 2]);
  });

  it('ASM-047: 409 ATTEMPT_CLOSED stops saving and hands over the result id', async () => {
    const send = vi.fn(async () => {
      throw new ApiError({ type: 'x', title: 'x', status: 409, code: 'ATTEMPT_CLOSED', params: { resultId: 'r1' } });
    });
    const { saver, events } = saverWith(send);
    saver.set('q1', single('a'));
    await settle();
    expect(events.onClosed).toHaveBeenCalledWith('r1');
    saver.set('q2', single('b'));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('R52: the cap of saves stops further saves, but changes are kept for the submission', async () => {
    const send = vi.fn(async () => {
      throw new ApiError({
        type: 'x',
        title: 'x',
        status: 422,
        code: 'ANSWER_INVALID',
        errors: [{ code: 'ATTEMPT_WRITE_LIMIT', params: { max: 2000 } }],
      });
    });
    const { saver, events, scheduled } = saverWith(send);
    saver.set('q1', single('a'));
    await settle();
    expect(events.onRefused).toHaveBeenCalledWith(expect.anything(), true, 'q1');
    saver.set('q2', single('b'));
    expect(send).toHaveBeenCalledTimes(1);
    expect(scheduled).toHaveLength(0);
    expect(
      saver
        .unsaved()
        .map((u) => u.questionId)
        .sort(),
    ).toEqual(['q1', 'q2']);
  });

  it('ASM-057: a refused answer (422) is not retried, is reported and stays out of the submission', async () => {
    const send = vi.fn(async () => {
      throw new ApiError({ type: 'x', title: 'x', status: 422, code: 'ANSWER_INVALID' });
    });
    const { saver, events, scheduled } = saverWith(send);
    saver.set('q1', single('a'));
    await settle();
    expect(events.onRefused).toHaveBeenCalledWith(expect.anything(), false, 'q1');
    expect(scheduled).toHaveLength(0);
    expect(saver.status('q1')).toBe('failed');
    // The server checks every answer of a submission: a refused one would make it refuse the whole quiz (NIT-2).
    expect(saver.unsaved()).toEqual([]);
    // A new change of that question is a new answer: saved and, if still unsaved, submitted again.
    saver.draft('q1', single('b'));
    expect(saver.unsaved()).toEqual([{ questionId: 'q1', answer: single('b') }]);
  });

  it('after the submission nothing more is written and late responses change nothing', async () => {
    const server = fakeServer();
    const { saver, events } = saverWith(server.send);
    server.holdNext();
    saver.set('q1', single('a'));
    saver.stop();
    server.releaseAll();
    await settle();
    expect(events.onTiming).not.toHaveBeenCalled();
    saver.set('q2', single('b'));
    expect(server.send).toHaveBeenCalledTimes(1);
  });
});
