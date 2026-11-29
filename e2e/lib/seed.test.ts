import { afterEach, describe, expect, it, vi } from 'vitest';
import { NO_STACK_ID, resolveExample } from './seed';

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, existsSync: () => seed !== undefined, readFileSync: () => JSON.stringify({ id: seed?.['model'] }) };
});
let seed: Record<string, string> | undefined;
afterEach(() => {
  seed = undefined;
  vi.unstubAllEnvs();
});

describe('seed examples of the route list (M2-7)', () => {
  it('a plain example stays as it is', () => {
    expect(resolveExample('ukazka', true)).toBe('ukazka');
  });

  it('on a stack: the seeded id', () => {
    seed = { model: '665f1c2ab4a3e21f9c0d1e7a' };
    expect(resolveExample('seed:model', true)).toBe('665f1c2ab4a3e21f9c0d1e7a');
  });

  it('without a stack: the stand-in id (only the anonymous sweep visits it)', () => {
    expect(resolveExample('seed:model', false)).toBe(NO_STACK_ID);
  });

  it('on a stack inside a test worker without a seed: an error, never a silent dummy', () => {
    vi.stubEnv('TEST_WORKER_INDEX', '0');
    expect(() => resolveExample('seed:model', true)).toThrow(/warm-up/);
  });

  it('an unknown kind is an error', () => {
    expect(() => resolveExample('seed:kvíz', false)).toThrow(/unknown seed kind/);
  });
});
