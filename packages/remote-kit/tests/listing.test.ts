import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageOf, scopeMemory, stateOf } from '../src/listing';

describe('stateOf', () => {
  it.each([
    [[], undefined],
    [['draft'], 'draft'],
    [['published'], 'published'],
    [['published', 'draft'], undefined],
    [['gone'], undefined],
    [['gone', 'draft'], 'draft'],
  ])('%j', (values, state) => {
    expect(stateOf(values)).toBe(state);
  });
});

describe('pageOf', () => {
  it.each([
    ['1', 1],
    ['7', 7],
    ['', 1],
    ['0', 1],
    ['-2', 1],
    ['1.5', 1],
    ['x', 1],
  ])('"%s"', (page, number) => {
    expect(pageOf({ page })).toBe(number);
  });
});

describe('scopeMemory', () => {
  const memory = scopeMemory('things', 'mish.things.scope', ['all', 'mine'] as const);
  afterEach(() => vi.restoreAllMocks());

  it('remembers a scope under its key', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    expect(memory.rememberedScope(storage)).toBeUndefined();
    memory.rememberScope(storage, 'mine');
    expect(store.get('mish.things.scope')).toBe('mine');
    expect(memory.rememberedScope(storage)).toBe('mine');
    store.set('mish.things.scope', 'everything');
    expect(memory.rememberedScope(storage)).toBeUndefined();
  });

  it('does without a storage, and says so when it is blocked', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(memory.rememberedScope(undefined)).toBeUndefined();
    memory.rememberScope(undefined, 'all');
    expect(warn).not.toHaveBeenCalled();
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    expect(memory.rememberedScope({ getItem: blocked })).toBeUndefined();
    memory.rememberScope({ setItem: blocked }, 'all');
    expect(warn.mock.calls).toEqual([
      ['[things] the remembered scope cannot be read', 'SecurityError'],
      ['[things] the scope cannot be remembered', 'SecurityError'],
    ]);
  });
});
