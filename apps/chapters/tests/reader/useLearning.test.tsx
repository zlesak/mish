// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LearningCollector, LearningEvent } from '@mish/learning';

// The reader's T2 hook (AN-7, R71, AN-046) against a fake collector: what it pushes and when; the collector itself
// (batches, keepalive, timer) is tested in @mish/learning.
const fake = vi.hoisted(() => ({
  collector: null as LearningCollector | null,
  pushed: [] as LearningEvent[],
  hooks: new Set<() => void>(),
  /** What the next timer.take() returns. */
  visible: [] as number[],
  timers: 0,
  readingTime: true,
}));
vi.mock('@mish/flags/web', () => ({ useFlag: () => fake.readingTime }));
vi.mock('@mish/learning', () => ({ useLearningCollector: () => fake.collector }));

const { useLearning, MAX_DWELL_MS } = await import('../../src/reader/useLearning');

beforeEach(() => {
  fake.pushed = [];
  fake.hooks.clear();
  fake.visible = [];
  fake.timers = 0;
  fake.readingTime = true;
  fake.collector = {
    push: (e) => void fake.pushed.push(e),
    beforeFlush: (hook) => (fake.hooks.add(hook), () => fake.hooks.delete(hook)),
    timer: () => (fake.timers++, { take: () => fake.visible.shift() ?? 0, stop: () => undefined }),
    stop: () => undefined,
  };
});
afterEach(cleanup);

const dwell = (subchapterId: string, durationMs: number): LearningEvent => ({
  kind: 'subchapter-dwell',
  chapterId: 'ch-1',
  subchapterId,
  durationMs,
});

describe('useLearning – reading time of the subchapter on screen (AN-046)', () => {
  it('AN-046: leaving a subchapter (another step, or the reader) pushes its visible time', () => {
    const view = renderHook(({ id }) => useLearning('ch-1', id), { initialProps: { id: 's-1' as string | null } });
    fake.visible.push(42_000);
    view.rerender({ id: 's-2' });
    fake.visible.push(5_000);
    view.unmount();
    expect(fake.pushed).toEqual([dwell('s-1', 42_000), dwell('s-2', 5_000)]);
  });

  it('AN-046: when the page is hidden the time so far goes with the batch; the next stretch counts from 0', () => {
    const view = renderHook(() => useLearning('ch-1', 's-1'));
    fake.visible.push(10_000);
    for (const hook of fake.hooks) hook();
    fake.visible.push(3_000);
    view.unmount();
    expect(fake.pushed).toEqual([dwell('s-1', 10_000), dwell('s-1', 3_000)]);
    expect(fake.hooks.size).toBe(0);
  });

  it('AN-045: at most 30 minutes per record; under a second is a click through and is not sent', () => {
    const view = renderHook(({ id }) => useLearning('ch-1', id), { initialProps: { id: 's-1' } });
    fake.visible.push(3 * MAX_DWELL_MS);
    view.rerender({ id: 's-2' });
    fake.visible.push(999);
    view.unmount();
    expect(fake.pushed).toEqual([dwell('s-1', MAX_DWELL_MS)]);
  });

  it('the introduction (no subchapter id) and an unsaved chapter are not recorded', () => {
    renderHook(() => useLearning('ch-1', null)).unmount();
    renderHook(() => useLearning('', 's-1')).unmount();
    expect(fake.timers).toBe(0);
    expect(fake.pushed).toEqual([]);
  });

  it('AN-047: with reading time switched off nothing is measured or sent', () => {
    fake.readingTime = false;
    fake.visible.push(42_000);
    renderHook(() => useLearning('ch-1', 's-1')).unmount();
    expect(fake.timers).toBe(0);
    expect(fake.pushed).toEqual([]);
  });

  it('R74: without a collector (analytics.client off, a teacher) nothing is measured or sent', () => {
    fake.collector = null;
    renderHook(() => useLearning('ch-1', 's-1')).unmount();
    expect(fake.pushed).toEqual([]);
  });
});
