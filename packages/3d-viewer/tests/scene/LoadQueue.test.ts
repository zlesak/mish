import { describe, expect, it, vi } from 'vitest';
import { LoadQueue } from '../../src/scene/LoadQueue';

/** An operation that ends when the test says so, and notes its start. */
function gate(order: string[], name: string) {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const done = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return {
    run: () => {
      order.push(name);
      return done;
    },
    resolve: () => resolve(),
    reject: (error: unknown) => reject(error),
  };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const made = () => {
  const failed = vi.fn();
  return { failed, queue: new LoadQueue(failed), order: [] as string[] };
};

describe('LoadQueue: the order', () => {
  it('runs one operation after another, the loads of one model side by side', async () => {
    const { queue, order } = made();
    const [first, a, b, after] = ['first', 'a', 'b', 'after'].map((name) => gate(order, name));
    void queue.add(first!.run);
    void queue.add(a!.run, { together: 'm' });
    void queue.add(b!.run, { together: 'm' });
    void queue.add(after!.run);
    await tick();
    expect(order).toEqual(['first']);
    first!.resolve();
    await tick();
    expect(order).toEqual(['first', 'a', 'b']);
    b!.resolve();
    await tick();
    expect(order).toHaveLength(3);
    a!.resolve();
    await tick();
    expect(order).toEqual(['first', 'a', 'b', 'after']);
  });

  it('knows the loads of a model queued last until something else is queued or the group is closed', () => {
    const { queue, order } = made();
    void queue.add(gate(order, 'a').run, { together: 'm' });
    expect(queue.loadsQueuedFor('m')).toBe(queue.tail);
    expect(queue.loadsQueuedFor('n')).toBeUndefined();
    queue.closeGroup();
    expect(queue.loadsQueuedFor('m')).toBeUndefined();
    void queue.add(gate(order, 'b').run, { together: 'm' });
    void queue.add(gate(order, 'c').run);
    expect(queue.loadsQueuedFor('m')).toBeUndefined();
  });

  it('a failed operation is reported with what it was about and does not stop the queue; a cancel is not one', async () => {
    const { queue, order, failed } = made();
    const error = new Error('404');
    const done = vi.fn();
    void queue.add(() => Promise.reject(error), { modelId: 'm' });
    void queue.add(() => Promise.reject(new DOMException('x', 'AbortError')));
    void queue.add(gate(order, 'next').run).then(done);
    await tick();
    expect(failed.mock.calls).toEqual([[error, { modelId: 'm' }]]);
    expect(order).toEqual(['next']);
    expect(done).not.toHaveBeenCalled();
  });

  it('after a failure the same model is loaded again', async () => {
    const { queue, order, failed } = made();
    const first = gate(order, 'first');
    void queue.add(first.run, { together: 'm' });
    await tick();
    first.reject(new Error('x'));
    void queue.add(gate(order, 'again').run, { together: 'm' });
    await tick();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['first', 'again']);
  });
});

describe('LoadQueue: the cancel scopes', () => {
  it('leaving a model aborts its operations only; the next one gets a live signal', () => {
    const { queue } = made();
    const a = queue.scope('a').signal;
    const b = queue.scope('b').signal;
    queue.leave('a');
    expect([a.aborted, b.aborted, queue.scope('a').signal.aborted]).toEqual([true, false, false]);
  });

  it('an ended file aborts its own operation; a released one is not aborted any more', () => {
    const { queue } = made();
    const ended = new AbortController();
    const file = queue.scope('a', ended.signal).signal;
    const other = queue.scope('a');
    ended.abort();
    other.release();
    queue.leave('a');
    expect([file.aborted, other.signal.aborted]).toEqual([true, false]);
  });

  it('the cancel button aborts every scope and remembers the models still loading, until asked for', () => {
    const { queue } = made();
    const a = queue.scope('a').signal;
    queue.count('a');
    const done = queue.count('b');
    done();
    queue.cancel();
    expect(a.aborted).toBe(true);
    expect([queue.has('a'), queue.has('b')]).toEqual([true, false]);
    expect(queue.scope('a').signal.aborted).toBe(false);
    queue.loaded('a');
    expect(queue.has('a')).toBe(false);
  });

  it('a model is counted as long as one of its operations is; a removed model is not cancelled any more', () => {
    const { queue } = made();
    const one = queue.count('a');
    queue.count('a');
    one();
    queue.cancel();
    expect(queue.has('a')).toBe(true);
    queue.forget('a');
    expect(queue.has('a')).toBe(false);
  });

  it('disposal in the middle aborts what runs, and the queued operations still run', async () => {
    const { queue, order } = made();
    const running = gate(order, 'running');
    const signal = queue.scope('a').signal;
    void queue.add(running.run, { signal });
    void queue.add(gate(order, 'queued').run);
    await tick();
    queue.abort();
    expect(signal.aborted).toBe(true);
    running.reject(new DOMException('x', 'AbortError'));
    await tick();
    expect(order).toEqual(['running', 'queued']);
  });

  it('a new scene starts with nothing cancelled or counted', () => {
    const { queue } = made();
    queue.count('a');
    queue.count('b');
    queue.cancel();
    queue.count('c');
    queue.reset();
    expect([queue.has('a'), queue.has('b')]).toEqual([false, false]);
    queue.cancel();
    expect(queue.has('c')).toBe(false);
    expect(queue.scope('a').signal.aborted).toBe(false);
  });
});
