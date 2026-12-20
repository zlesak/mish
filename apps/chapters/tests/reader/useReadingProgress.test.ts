import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgressWriter, WRITE_INTERVAL_MS, type ProgressWrite } from '../../src/reader/useReadingProgress';

// The write queue of the reader (R56): one write per 10 s per chapter, the last touched subchapter goes last, nothing
// is lost when the reader leaves. Fake clock and timers: no real waiting.
let now = 0;
let sent: ProgressWrite[];
const writer = () =>
  new ProgressWriter(
    async (w) => void sent.push(w),
    () => now,
  );
const names = () => sent.map((w) => `${w.subchapterId}:${w.read}`);

beforeEach(() => {
  vi.useFakeTimers();
  now = 1_000_000;
  sent = [];
});
afterEach(() => vi.useRealTimers());

const settled = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const advance = (ms: number) => {
  now += ms;
  vi.advanceTimersByTime(ms);
};

describe('R56: the progress writer', () => {
  it('R56: the first write goes out at once, the next one only after 10 s', () => {
    const w = writer();
    w.push({ subchapterId: 'a', read: false });
    expect(names()).toEqual(['a:false']);
    w.push({ subchapterId: 'b', read: false });
    advance(WRITE_INTERVAL_MS - 1);
    expect(names()).toEqual(['a:false']);
    advance(1);
    expect(names()).toEqual(['a:false', 'b:false']);
  });

  it('R56: never more than one write per window, however many steps are touched', () => {
    const w = writer();
    for (const id of ['a', 'b', 'c', 'd']) w.push({ subchapterId: id, read: false });
    expect(names()).toEqual(['a:false']);
    advance(WRITE_INTERVAL_MS);
    expect(names()).toEqual(['a:false', 'b:false']);
    advance(WRITE_INTERVAL_MS);
    expect(names()).toEqual(['a:false', 'b:false', 'c:false']);
    advance(WRITE_INTERVAL_MS);
    expect(names()).toEqual(['a:false', 'b:false', 'c:false', 'd:false']);
  });

  it('R56: touching a step again keeps its read mark and moves it to the end (it is the last one)', async () => {
    const w = writer();
    w.push({ subchapterId: 'a', read: false }); // sent
    w.push({ subchapterId: 'b', read: true });
    w.push({ subchapterId: 'c', read: false });
    w.push({ subchapterId: 'b', read: false }); // back on b: still read, and last
    w.flush();
    await settled();
    // c only said "opened": b, touched last, replaces it
    expect(names()).toEqual(['a:false', 'b:true']);
  });

  it('R56: flush (leaving the page) sends what waits at once and cancels the timer', async () => {
    const w = writer();
    w.push({ subchapterId: 'a', read: false });
    w.push({ subchapterId: 'b', read: true });
    w.push({ subchapterId: 'c', read: false });
    w.flush();
    await settled();
    expect(names()).toEqual(['a:false', 'b:true', 'c:false']);
    advance(WRITE_INTERVAL_MS * 3);
    expect(names()).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('R56: a failed write is dropped without an error and does not block the next', async () => {
    const attempts: string[] = [];
    const w = new ProgressWriter(
      (write) => {
        attempts.push(write.subchapterId);
        return Promise.reject(new Error('503'));
      },
      () => now,
    );
    w.push({ subchapterId: 'a', read: false });
    w.push({ subchapterId: 'b', read: false });
    advance(WRITE_INTERVAL_MS);
    await Promise.resolve();
    expect(attempts).toEqual(['a', 'b']);
  });

  it('R56: flush sends one after the other, the last-touched subchapter last, and drops older "opened" writes', async () => {
    const order: string[] = [];
    const release: (() => void)[] = [];
    const w = new ProgressWriter(
      (write) =>
        new Promise<void>((resolve) => {
          order.push(`${write.subchapterId}:${write.read}`);
          release.push(resolve);
        }),
      () => now,
    );
    w.push({ subchapterId: 'a', read: false }); // sent at once, still unanswered
    w.push({ subchapterId: 'b', read: false });
    w.push({ subchapterId: 'c', read: true });
    w.push({ subchapterId: 'd', read: false });
    w.flush();
    // b only said "opened": replaced by the last write. c goes first, d is not sent before c is answered.
    expect(order).toEqual(['a:false', 'c:true']);
    release[1]!();
    await settled();
    expect(order).toEqual(['a:false', 'c:true', 'd:false']);
  });

  it('R56: a failed read write stays queued and is sent again in the next window, up to 3 tries; a failed "opened" is not', async () => {
    const attempts: string[] = [];
    let failing = true;
    const w = new ProgressWriter(
      async (write) => {
        attempts.push(`${write.subchapterId}:${write.read}`);
        if (failing) throw new Error('503');
      },
      () => now,
    );
    w.push({ subchapterId: 'a', read: true });
    await settled();
    advance(WRITE_INTERVAL_MS);
    await settled();
    failing = false;
    advance(WRITE_INTERVAL_MS);
    await settled();
    expect(attempts).toEqual(['a:true', 'a:true', 'a:true']);
    advance(WRITE_INTERVAL_MS * 3);
    await settled();
    expect(attempts).toHaveLength(3);

    attempts.length = 0;
    failing = true;
    const opened = new ProgressWriter(
      async (write) => {
        attempts.push(write.subchapterId);
        throw new Error('x');
      },
      () => now,
    );
    opened.push({ subchapterId: 'z', read: false });
    await settled();
    advance(WRITE_INTERVAL_MS * 3);
    await settled();
    expect(attempts).toEqual(['z']);
  });
});
