// PR-01: the commitlint config used in CI rejects a non-conventional message and accepts a conventional one.
import lint from '@commitlint/lint';
import load from '@commitlint/load';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../src/repo';

async function check(message: string) {
  const config = await load({}, { cwd: repoRoot });
  return lint(message, config.rules, {
    ...(config.parserPreset ? { parserOpts: config.parserPreset.parserOpts as object } : {}),
    ignores: config.ignores,
    defaultIgnores: config.defaultIgnores,
  });
}

const DEPENDABOT_TRAILER = '\n\nSigned-off-by: dependabot[bot] <support@github.com>';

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

  it('accepts a Dependabot commit (its "Bump" header cannot be configured)', async () => {
    const result = await check(
      `build(deps): Bump the npm_and_yarn group across 4 directories with 1 update${DEPENDABOT_TRAILER}`,
    );
    expect(result.valid).toBe(true);
  });

  it.each([
    `whatever bad${DEPENDABOT_TRAILER}`,
    `build(deps): Bump react-router from 7.9.4 to 7.18.5\n\nSigned-off-by: someone <a@b.c>`,
  ])('does not let a Dependabot-looking message skip the rules: %j', async (message) => {
    const result = await check(message);
    expect(result.valid).toBe(false);
  });
});
