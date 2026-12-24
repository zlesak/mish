import { describe, expect, it, vi } from 'vitest';
import { ApiError, sameContent } from '@mish/api-client';
import type { AnswerSave, AnswerSaved, StudentAnswer } from '@mish/api-client/assessment';
import { AnswerSaver, retryDelay, type SaverOptions } from '../../src/player/saves';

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
    const kept = saved.get(questionId)!;
    const stored = sameContent(kept.answer, body.answer);
    return { ...timing, questionId, savedSeq: kept.seq, stored, ...(stored ? null : { storedAnswer: kept.answer }) };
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
    const send = vi.fn(async (questionId: string) => ({ ...timing, questionId, savedSeq: 9, stored: false }));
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

  it('ASM-023 (#250): a question is answered while its answer is not empty; cleared again it is not answered', () => {
    const { saver } = saverWith(fakeServer().send);
    const cases: [StudentAnswer, StudentAnswer][] = [
      [
        { type: 'MULTIPLE_CHOICE', itemIds: ['a'] },
        { type: 'MULTIPLE_CHOICE', itemIds: [] },
      ],
      [
        { type: 'OPEN_TEXT', text: 'femur' },
        { type: 'OPEN_TEXT', text: '  ' },
      ],
      [
        { type: 'MATCHING', matches: { l1: 'r1' } },
        { type: 'MATCHING', matches: {} },
      ],
      [
        { type: 'ORDERING', order: ['o1'] },
        { type: 'ORDERING', order: [] },
      ],
    ];
    cases.forEach(([filled, cleared], i) => {
      const q = `q${i + 1}`;
      expect(saver.isAnswered(q)).toBe(false);
      saver.set(q, filled);
      expect(saver.isAnswered(q)).toBe(true);
      saver.set(q, cleared);
      expect(saver.isAnswered(q), q).toBe(false);
    });
    saver.draft('q2', { type: 'OPEN_TEXT', text: '' }); // a draft too (typing, not saved yet)
    expect(saver.isAnswered('q2')).toBe(false);
  });

  it('ASM-052 (#250): clearing is a save like any other – sent with the next clientSeq, so an older replay never wins', async () => {
    const server = fakeServer();
    const { saver } = saverWith(server.send);
    server.holdNext(); // the ticked save arrives late
    saver.set('q1', { type: 'MULTIPLE_CHOICE', itemIds: ['a'] });
    saver.set('q1', { type: 'MULTIPLE_CHOICE', itemIds: [] });
    await settle();
    server.releaseAll();
    await settle();
    expect(server.send.mock.calls.map(([, b]) => [b.clientSeq, b.answer])).toEqual([
      [1, { type: 'MULTIPLE_CHOICE', itemIds: ['a'] }],
      [2, { type: 'MULTIPLE_CHOICE', itemIds: [] }],
    ]);
    expect(server.saved.get('q1')).toEqual({ seq: 2, answer: { type: 'MULTIPLE_CHOICE', itemIds: [] } });
    expect([saver.status('q1'), saver.isAnswered('q1')]).toEqual(['saved', false]);
  });

  it('ASM-052 (#250): an empty answer the server holds is not answered after a reload, and numbering continues from its savedSeq', async () => {
    const server = fakeServer();
    server.saved.set('q1', { seq: 3, answer: { type: 'OPEN_TEXT', text: '' } });
    const { saver } = saverWith(server.send, {}, [
      { questionId: 'q1', savedSeq: 3, answer: { type: 'OPEN_TEXT', text: '' } },
    ]);
    expect(saver.isAnswered('q1')).toBe(false);
    saver.set('q1', { type: 'OPEN_TEXT', text: 'femur' });
    await settle();
    expect(server.send.mock.calls[0]?.[1].clientSeq).toBe(4);
    expect(saver.isAnswered('q1')).toBe(true);
  });

  it('R48: a save without connection is retried in memory with a backoff and the page knows it is offline', async () => {
    let fail = true;
    const send = vi.fn(async (questionId: string, body: AnswerSave) => {
      if (fail) throw new TypeError('Failed to fetch');
      return { ...timing, questionId, savedSeq: body.clientSeq, stored: true };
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
      return { ...timing, questionId, savedSeq: body.clientSeq, stored: true };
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

describe('offline queue (R65, ASM-062)', () => {
  /** A server that answers like the real one (ASM-054) and can drop off the network. */
  function flakyServer(initial: Record<string, number> = {}) {
    const saved = new Map<string, { seq: number; answer: StudentAnswer }>(
      Object.entries(initial).map(([q, seq]) => [q, { seq, answer: single('server') }]),
    );
    const state = { online: true };
    const send = vi.fn(async (questionId: string, body: AnswerSave): Promise<AnswerSaved> => {
      if (!state.online) throw new TypeError('Failed to fetch');
      const current = saved.get(questionId);
      if (!current || body.clientSeq > current.seq) saved.set(questionId, { seq: body.clientSeq, answer: body.answer });
      const kept = saved.get(questionId)!;
      return { ...timing, questionId, savedSeq: kept.seq, stored: sameContent(kept.answer, body.answer) };
    });
    return { saved, send, state };
  }

  it('ASM-062: every change hands the unconfirmed answers with their clientSeq to the queue; confirmed ones leave it', async () => {
    const server = flakyServer();
    server.state.online = false;
    const persist = vi.fn();
    const { saver } = saverWith(server.send, { persist });
    saver.set('q1', single('a'));
    saver.draft('q2', single('typed'));
    expect(persist).toHaveBeenLastCalledWith({
      q1: { answer: single('a'), seq: 1 },
      q2: { answer: single('typed'), seq: 1 }, // a draft is persisted as the number it will be sent with
    });
    await settle();
    server.state.online = true;
    saver.retryNow();
    saver.flush('q2');
    await settle();
    expect(persist).toHaveBeenLastCalledWith({});
  });

  it('ASM-062: restore replays only answers newer than the server, each with its own clientSeq (never lower)', async () => {
    const server = flakyServer({ q1: 2, q2: 4, q3: 5 });
    const { saver } = saverWith(server.send, {}, [
      { questionId: 'q1', savedSeq: 2, answer: single('server') },
      { questionId: 'q2', savedSeq: 4, answer: single('server') },
      { questionId: 'q3', savedSeq: 5, answer: single('server') },
    ]);
    saver.restore({
      q1: { answer: single('offline'), seq: 3 },
      q2: { answer: single('server'), seq: 4 }, // arrived before the reload, response lost
      q3: { answer: single('older'), seq: 1 }, // another tab saved a newer one
      q4: { answer: single('offline'), seq: 1 },
    });
    await settle();
    expect(server.send.mock.calls.map(([q, b]) => [q, b.clientSeq])).toEqual([
      ['q1', 3],
      ['q4', 1],
    ]);
    expect(server.saved.get('q1')?.answer).toEqual(single('offline'));
    expect(server.saved.get('q3')?.answer).toEqual(single('server'));
    expect(saver.answer('q3')).toEqual(single('server'));
    expect(saver.pending).toBe(false);
  });

  it('ASM-062 (#250): a clearing save made offline is queued and replayed with its higher clientSeq – the ticked answer does not come back', async () => {
    const server = flakyServer();
    const persist = vi.fn();
    const ticked: StudentAnswer = { type: 'MULTIPLE_CHOICE', itemIds: ['a'] };
    const cleared: StudentAnswer = { type: 'MULTIPLE_CHOICE', itemIds: [] };
    const { saver } = saverWith(server.send, { persist });
    saver.set('q1', ticked);
    await settle();
    server.state.online = false;
    saver.set('q1', cleared);
    expect(persist).toHaveBeenLastCalledWith({ q1: { answer: cleared, seq: 2 } });
    expect(saver.unsaved()).toEqual([{ questionId: 'q1', answer: cleared }]); // the submission carries the clearing
    // reload: the server still has the ticked answer (seq 1), the queue the clearing (seq 2)
    server.state.online = true;
    const reopened = saverWith(server.send, {}, [{ questionId: 'q1', savedSeq: 1, answer: ticked }]).saver;
    expect(reopened.isAnswered('q1')).toBe(true);
    reopened.restore({ q1: { answer: cleared, seq: 2 } });
    expect(reopened.isAnswered('q1')).toBe(false);
    await settle();
    expect(server.saved.get('q1')).toEqual({ seq: 2, answer: cleared });
  });

  it('ASM-062: a replay is idempotent – sent twice (two tabs restored, a lost response) the server keeps it once', async () => {
    const server = flakyServer({ q1: 1 });
    const queued = { q1: { answer: single('offline'), seq: 2 } };
    const first = saverWith(server.send, {}, [{ questionId: 'q1', savedSeq: 1, answer: single('server') }]).saver;
    const second = saverWith(server.send, {}, [{ questionId: 'q1', savedSeq: 1, answer: single('server') }]).saver;
    first.restore(queued);
    second.restore(queued);
    await settle();
    expect(server.send.mock.calls.map(([, b]) => b.clientSeq)).toEqual([2, 2]);
    expect(server.saved.get('q1')).toEqual({ seq: 2, answer: single('offline') });
  });

  it('ASM-062: back online the waiting saves go at once, not after the backoff; flapping never duplicates or lowers clientSeq', async () => {
    const server = flakyServer();
    server.state.online = false;
    const { saver, scheduled } = saverWith(server.send);
    saver.set('q1', single('a'));
    await settle();
    expect(scheduled).toHaveLength(1);
    // online … and off again before the request leaves: it fails, a new backoff is scheduled, the old one is cancelled
    saver.retryNow();
    await settle();
    expect(scheduled[0]!.cancelled).toBe(true);
    expect(scheduled).toHaveLength(2);
    expect(scheduled[1]!.ms).toBe(retryDelay(1));
    saver.set('q1', single('b')); // a newer answer while offline
    await settle();
    server.state.online = true;
    saver.retryNow();
    saver.retryNow(); // a second `online` event
    await settle();
    const seqs = server.send.mock.calls.map(([, b]) => b.clientSeq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b)); // never a lower number after a higher one
    expect(server.saved.get('q1')).toEqual({ seq: 2, answer: single('b') });
    expect(saver.offline).toBe(false);
    expect(saver.pending).toBe(false);
  });

  it('pendingCount counts the answers not on the server yet (the offline banner)', async () => {
    const server = flakyServer();
    server.state.online = false;
    const { saver } = saverWith(server.send);
    saver.set('q1', single('a'));
    saver.set('q2', single('b'));
    await settle();
    expect(saver.pendingCount).toBe(2);
  });

  it('after stop nothing is persisted any more (the record was deleted with the submission)', async () => {
    const persist = vi.fn();
    const { saver } = saverWith(flakyServer().send, { persist });
    saver.stop();
    persist.mockClear();
    saver.set('q1', single('a'));
    saver.restore({ q2: { answer: single('b'), seq: 1 } });
    expect(persist).not.toHaveBeenCalled();
  });
});

describe('answers read from the server are not taken for another window (#716)', () => {
  // The server's check stores a copy of the known fields with every value as sent (quiz-core `checkAnswer`: the order of
  // the ids and the text are untouched); the database may give the keys of an object in another order.
  const cases: [string, StudentAnswer, StudentAnswer?][] = [
    ['single choice', { type: 'SINGLE_CHOICE', itemId: 'b' }],
    ['multiple choice, in another order than the options', { type: 'MULTIPLE_CHOICE', itemIds: ['c', 'a'] }],
    ['nothing ticked', { type: 'MULTIPLE_CHOICE', itemIds: [] }],
    ['ordering', { type: 'ORDERING', order: ['c', 'a', 'b'] }],
    [
      'matching',
      { type: 'MATCHING', matches: { l2: 'r1', l1: 'r2' } },
      { type: 'MATCHING', matches: { l1: 'r2', l2: 'r1' } },
    ],
    ['no pair', { type: 'MATCHING', matches: {} }],
    ['open text as typed', { type: 'OPEN_TEXT', text: '  Stehenni\u0301  kost  ' }],
    ['cleared text', { type: 'OPEN_TEXT', text: '' }],
    ['texture click', { type: 'TEXTURE_CLICK', letter: 'A' }],
  ];

  it.each(cases)('%s', async (_name, answer, stored = answer) => {
    const server = fakeServer();
    const { saver } = saverWith(server.send);
    saver.set('q', answer);
    await settle();
    const read = JSON.parse(JSON.stringify(stored)) as StudentAnswer;
    expect(saver.adopt([{ questionId: 'q', savedSeq: 1, answer: read }])).toBe(false);
  });

  it('a save on its way while the read answers, and an answer sent and changed again', async () => {
    const server = fakeServer();
    const { saver } = saverWith(server.send);
    saver.set('q', single('a'));
    await settle();
    server.holdNext();
    saver.set('q', single('b'));
    // The read answers before the save is stored, then after it.
    expect(saver.adopt([{ questionId: 'q', savedSeq: 1, answer: single('a') }])).toBe(false);
    expect(saver.adopt([{ questionId: 'q', savedSeq: 2, answer: single('b') }])).toBe(false);
    saver.set('q', single('c'));
    expect(saver.adopt([{ questionId: 'q', savedSeq: 2, answer: single('b') }])).toBe(false);
    expect(saver.answer('q')).toEqual(single('c'));
  });
});

describe('what adopting the server’s answers did (#716)', () => {
  it('says whether a change the server did not have gave way', async () => {
    const server = fakeServer();
    const { saver } = saverWith(server.send);
    saver.set('q', single('a'));
    saver.set('r', single('a'));
    await settle();
    expect(saver.adopt([{ questionId: 'q', savedSeq: 2, answer: single('b') }])).toBe('shown');
    server.holdNext();
    saver.set('r', single('b'));
    expect(saver.adopt([{ questionId: 'r', savedSeq: 3, answer: single('c') }])).toBe('replaced');
    expect(saver.answer('r')).toEqual(single('c'));
  });
});

describe('what a reload of the answers says was dropped (#724)', () => {
  const stored = (savedSeq: number, itemId: string) => [{ questionId: 'q', savedSeq, answer: single(itemId) }];

  it('a change another window overruled; a later change of the question forgets it', async () => {
    const server = fakeServer();
    server.saved.set('q', { seq: 5, answer: single('b') });
    const first = saverWith(server.send, { canReplace: () => false }).saver;
    first.set('q', single('a'));
    await settle();
    expect(first.reset(stored(5, 'b'))).toBe(true);

    const { saver } = saverWith(server.send);
    saver.set('q', single('a'));
    await settle();
    // The reload failed; the student answers again and it is stored.
    saver.set('q', single('c'));
    await settle();
    expect(saver.adopt(stored(7, 'd'))).toBe('shown');
  });

  it('an answer the server refused is not counted', async () => {
    const send = vi.fn(async () => {
      throw new ApiError({ type: 'about:blank', title: 'x', status: 422, code: 'VALIDATION_FAILED' });
    });
    const { saver } = saverWith(send);
    saver.set('q', single('a'));
    await settle();
    expect(saver.reset(stored(1, 'b'))).toBe(false);
  });

  it('a save on its way that the server will have stays and is not counted', async () => {
    const server = fakeServer();
    const { saver } = saverWith(server.send);
    server.holdNext();
    saver.set('q', single('a'));
    expect(saver.reset([])).toBe(false);
    expect(saver.answer('q')).toEqual(single('a'));
    server.releaseAll();
    await settle();
    expect(saver.status('q')).toBe('saved');
  });
});

describe('a reload keeps what the server has nothing newer for (#724)', () => {
  const offline = async (): Promise<never> => {
    throw new TypeError('Failed to fetch');
  };

  it('two saves of one question, the newer waiting for its retry: it stays and goes', async () => {
    const server = fakeServer();
    let down = false;
    const { saver, scheduled } = saverWith((id, body) => (down ? offline() : server.send(id, body)));
    server.holdNext();
    saver.set('q', single('a'));
    down = true;
    saver.set('q', single('b'));
    await settle();
    expect(saver.reset([{ questionId: 'q', savedSeq: 1, answer: single('a') }])).toBe(false);
    server.releaseAll();
    await settle();
    expect(saver.answer('q')).toEqual(single('b'));
    expect(scheduled.map((s) => s.cancelled)).toEqual([false]);
    down = false;
    saver.retryNow();
    await settle();
    expect(server.saved.get('q')).toEqual({ seq: 2, answer: single('b') });
    expect(saver.status('q')).toBe('saved');
  });

  it('a save waiting for its retry, the server has none: not dropped', async () => {
    const { saver, scheduled } = saverWith(offline);
    saver.set('q', single('a'));
    await settle();
    expect(saver.reset([])).toBe(false);
    expect(saver.answer('q')).toEqual(single('a'));
    expect(saver.status('q')).toBe('retrying');
    expect(scheduled.map((s) => s.cancelled)).toEqual([false]);
  });

  it('a change not sent stays, and gives way only to a newer answer of its question', () => {
    const { saver } = saverWith(fakeServer().send, {}, [{ questionId: 'q', savedSeq: 1, answer: single('a') }]);
    saver.draft('q', single('b'));
    expect(saver.reset([{ questionId: 'q', savedSeq: 1, answer: single('a') }])).toBe(false);
    expect(saver.answer('q')).toEqual(single('b'));
    expect(saver.status('q')).toBe('draft');
    expect(saver.reset([{ questionId: 'q', savedSeq: 2, answer: single('c') }])).toBe(true);
    expect(saver.answer('q')).toEqual(single('c'));
  });
});

describe('one attempt in two windows, close timings (#738)', () => {
  const inServer = (server: ReturnType<typeof fakeServer>, seq: number, itemId: string) => {
    server.saved.set('q', { seq, answer: single(itemId) });
    return [{ questionId: 'q', savedSeq: seq, answer: single(itemId) }];
  };

  /** An older save is answered as stale while a newer answer is being typed. */
  async function staleWhileTyping() {
    const server = fakeServer();
    const { saver, events } = saverWith(server.send);
    const snapshot = inServer(server, 5, 'other');
    server.holdNext();
    saver.set('q', single('a'));
    saver.draft('q', single('typed'));
    server.releaseAll();
    await settle();
    expect(events.onStale).toHaveBeenCalledOnce();
    return { server, saver, snapshot };
  }

  it('the typed answer is not overruled: it stays through the reload and is stored', async () => {
    const { server, saver, snapshot } = await staleWhileTyping();
    expect(saver.reset(snapshot)).toBe(false);
    expect(saver.answer('q')).toEqual(single('typed'));
    saver.flush('q');
    await settle();
    expect(server.saved.get('q')).toEqual({ seq: 6, answer: single('typed') });
    expect(saver.status('q')).toBe('saved');
  });

  it('the typed answer is sent before the reload arrives: the form still shows what the server has', async () => {
    const { server, saver, snapshot } = await staleWhileTyping();
    saver.flush('q');
    await settle();
    expect(saver.reset(snapshot)).toBe(false);
    expect(saver.answer('q')).toEqual(single('typed'));
    expect(server.saved.get('q')).toEqual({ seq: 6, answer: single('typed') });
  });

  it.each([
    ['holds the older answer', true],
    ['has no answer yet', false],
  ])('a stored answer does not go back when the answers read before it %s', async (_, had) => {
    const server = fakeServer();
    const snapshot = had ? inServer(server, 1, 'a') : [];
    const { saver } = saverWith(server.send, {}, snapshot);
    saver.set('q', single('b'));
    await settle();
    expect(saver.reset(snapshot)).toBe(false);
    expect(saver.answer('q')).toEqual(single('b'));
    expect(saver.status('q')).toBe('saved');
    // The next change takes the next number, so the server stores it.
    saver.set('q', single('c'));
    await settle();
    expect(server.saved.get('q')?.answer).toEqual(single('c'));
  });
});

describe('another window took the number first, the screen may not be replaced (#743)', () => {
  const theirs = [{ questionId: 'q', savedSeq: 1, answer: single('other') }];

  function taken() {
    const server = fakeServer();
    server.saved.set('q', { seq: 1, answer: single('other') });
    return { server, ...saverWith(server.send, { canReplace: () => false }) };
  }

  it('the answer that was not stored is never called saved, and it gives way at the reload', async () => {
    const { saver, events } = taken();
    saver.set('q', single('mine'));
    await settle();
    expect(events.onStale).toHaveBeenCalledOnce();
    expect(saver.status('q')).toBeNull();
    expect(saver.reset(theirs)).toBe(true);
    expect(saver.answer('q')).toEqual(single('other'));
  });

  it('a read before a hand-in that comes first says that the change gave way', async () => {
    const { saver } = taken();
    saver.set('q', single('mine'));
    await settle();
    expect(saver.adopt(theirs)).toBe('replaced');
  });

  it('the same answer from the other window is stored', async () => {
    const { saver, events } = taken();
    saver.set('q', single('other'));
    await settle();
    expect(events.onStale).not.toHaveBeenCalled();
    expect(saver.status('q')).toBe('saved');
  });

  it('an answer still being typed stays and is stored under the next number; nothing else is sent', async () => {
    const { server, saver, events } = taken();
    server.holdNext();
    saver.set('q', single('mine'));
    saver.draft('q', single('typed'));
    server.releaseAll();
    await settle();
    expect(events.onStale).toHaveBeenCalledOnce();
    expect(saver.reset(theirs)).toBe(false);
    saver.flush('q');
    await settle();
    expect(server.saved.get('q')).toEqual({ seq: 2, answer: single('typed') });
    expect(saver.status('q')).toBe('saved');
    expect(server.send).toHaveBeenCalledTimes(2);
  });

  it('a newer change already on its way is not disturbed', async () => {
    const { server, saver, events } = taken();
    server.holdNext();
    saver.set('q', single('mine'));
    saver.set('q', single('newer'));
    server.releaseAll();
    await settle();
    expect(events.onStale).not.toHaveBeenCalled();
    expect(server.saved.get('q')).toEqual({ seq: 2, answer: single('newer') });
    expect(saver.status('q')).toBe('saved');
  });
});

describe('the stored answer comes with the response (#743)', () => {
  const theirs = single('other');

  function taken(over: Partial<SaverOptions> = {}, seq = 1) {
    const server = fakeServer();
    server.saved.set('q', { seq, answer: theirs });
    const onReplaced = vi.fn();
    return { server, onReplaced, ...saverWith(server.send, { onReplaced, ...over }) };
  }

  it.each([
    ['the same number', 1],
    ['a higher number', 5],
  ])('under %s: it is shown at once, with no reading, and nothing of this page’s is left to send', async (_, seq) => {
    const { saver, onReplaced, events } = taken({}, seq);
    saver.set('q', single('mine'));
    await settle();
    expect(saver.answer('q')).toEqual(theirs);
    expect(saver.status('q')).toBe('saved');
    expect(saver.unsaved()).toEqual([]);
    expect(onReplaced).toHaveBeenCalledOnce();
    // The other questions of that window are read as before.
    expect(events.onStale).toHaveBeenCalledOnce();
    expect(saver.reset([{ questionId: 'q', savedSeq: seq, answer: theirs }])).toBe(false);
  });

  it('an answer still being typed stays', async () => {
    const { server, saver, onReplaced } = taken();
    server.holdNext();
    saver.set('q', single('mine'));
    saver.draft('q', single('typed'));
    server.releaseAll();
    await settle();
    expect(saver.answer('q')).toEqual(single('typed'));
    expect(onReplaced).not.toHaveBeenCalled();
  });

  it('while the attempt is being handed in, the screen keeps what is handed in', async () => {
    const { saver, onReplaced } = taken({ canReplace: () => false });
    saver.set('q', single('mine'));
    await settle();
    expect(saver.answer('q')).toEqual(single('mine'));
    expect(onReplaced).not.toHaveBeenCalled();
  });

  it('an older save does not confirm the newer change, which is sent again', async () => {
    const server = fakeServer();
    let down = false;
    const { saver, scheduled } = saverWith(async (id, body) => {
      if (down) throw new TypeError('Failed to fetch');
      return server.send(id, body);
    });
    server.holdNext();
    saver.set('q', single('first'));
    down = true;
    saver.set('q', single('second'));
    await settle();
    // The other window stores its answer under the number of the second one.
    server.saved.set('q', { seq: 2, answer: theirs });
    server.releaseAll();
    await settle();
    expect(saver.status('q')).not.toBe('saved');
    expect(saver.pending).toBe(true);
    down = false;
    scheduled[0]!.fn();
    await settle();
    // It is really newer under that number, so it wins.
    expect(saver.answer('q')).toEqual(theirs);
    expect(server.saved.get('q')).toEqual({ seq: 2, answer: theirs });
    expect(saver.status('q')).toBe('saved');
  });
});
