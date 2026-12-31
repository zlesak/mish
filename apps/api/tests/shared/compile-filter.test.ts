import type { PendingFilter } from '@mish/service-kit';
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { compileFilter, filterUses } from '../../src/shared/compile-filter';

const either = (...alternatives: string[][]): PendingFilter => ({
  unrestricted: false,
  anyOf: alternatives.map((when) => ({ action: 'test', role: 'student' as const, when })),
});
type Doc = { a: number; b: number };
const run = (filter: PendingFilter) =>
  compileFilter<Doc, 'a' | 'b' | 'not-a'>(filter, {
    a: () => ({ a: 1 }),
    b: () => ({ b: 1 }),
    'not-a': () => ({ a: { $ne: 1 } }),
  });

describe('compileFilter', () => {
  it('everything, nothing, one condition, AND inside an alternative, OR between them', () => {
    expect(run({ unrestricted: true, anyOf: [] })).toEqual({});
    expect(run(either())).toBeNull();
    expect(run(either(['a']))).toEqual({ a: 1 });
    expect(run(either(['a', 'b']))).toEqual({ $and: [{ a: 1 }, { b: 1 }] });
    expect(run(either(['not-a'], ['b']))).toEqual({ $or: [{ a: { $ne: 1 } }, { b: 1 }] });
  });

  it('an unknown condition matches nothing, and takes its whole alternative with it', () => {
    for (const name of ['nope', 'not-b', 'not-nope', 'constructor', 'toString', '__proto__']) {
      expect(run(either([name])), name).toBeNull();
      expect(run(either(['a', name])), name).toBeNull();
      expect(run(either([name], ['b'])), name).toEqual({ b: 1 });
    }
  });

  it('logs an unknown condition once per process, with the action and the role', () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    run(either(['a', 'b']));
    expect(error).not.toHaveBeenCalled();
    run(either(['logged-once', 'a']));
    run(either(['logged-once']));
    expect(error.mock.calls).toEqual([
      ['list filter: unknown condition logged-once (action test, role student), it matches nothing'],
    ]);
    run(either(['logged-once', 'another']));
    expect(error).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });

  it('an alternative without any condition matches nothing', () => {
    expect(run(either([]))).toBeNull();
    expect(run(either([], ['a']))).toEqual({ a: 1 });
  });

  it('filterUses: only a condition of a restricted filter', () => {
    expect(filterUses(either(['b'], ['a']), 'a')).toBe(true);
    expect(filterUses(either(['b']), 'a')).toBe(false);
    expect(filterUses({ unrestricted: true, anyOf: [] }, 'a')).toBe(false);
  });
});
