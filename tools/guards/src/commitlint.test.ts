// PR-01: the commitlint config used in CI rejects a non-conventional message and accepts a conventional one.
import lint from '@commitlint/lint';
import load from '@commitlint/load';
import { describe, expect, it } from 'vitest';
import { repoRoot } from './repo';

async function check(message: string) {
  const config = await load({}, { cwd: repoRoot });
  return lint(
    message,
    config.rules,
    config.parserPreset ? { parserOpts: config.parserPreset.parserOpts as object } : {},
  );
}

describe('commitlint (PR-01)', () => {
  it.each(['Update stuff', 'fixed the build', 'feat add ping module', 'Feat: Add ping module.'])(
    'rejects %j',
    async (message) => {
      const result = await check(message);
      expect(result.valid).toBe(false);
    },
  );

  it.each([
    'feat(api): add the ping sample module',
    'fix: keep the shell up when a remote fails\n\nThe error boundary now wraps every remote route.',
    'chore(deps): update nestjs to 12.6.3',
  ])('accepts %j', async (message) => {
    const result = await check(message);
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });
});
