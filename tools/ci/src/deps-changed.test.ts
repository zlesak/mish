// Runs tools/ci/deps-changed.sh against a throwaway git repository with one commit per scenario.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const script = path.resolve(import.meta.dirname, '../deps-changed.sh');
let repo: string;
let base: string;

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd: repo,
    encoding: 'utf8',
  }).trim();

function commitChange(file: string): string {
  git('checkout', '-q', '--detach', base);
  const target = path.join(repo, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${file} ${Math.random()}\n`);
  git('add', '-A');
  git('commit', '-qm', `change ${file}`);
  return git('rev-parse', 'HEAD');
}

const depsChanged = (head: string) => execFileSync(script, [base, head], { cwd: repo, encoding: 'utf8' }).trim();

beforeAll(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'deps-changed-'));
  git('init', '-q');
  writeFileSync(path.join(repo, 'README.md'), 'base\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  base = git('rev-parse', 'HEAD');
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('deps-changed.sh', () => {
  it.each([
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'package.json',
    'apps/shell/package.json',
    'packages/ui/package.json',
    'e2e/package.json',
  ])('true when %s changes', (file) => {
    expect(depsChanged(commitChange(file))).toBe('true');
  });

  it.each(['apps/shell/src/App.tsx', 'docs/nfr.md', 'apps/shell/package.json.bak', 'apps/shell/not-package.json'])(
    'false when only %s changes',
    (file) => {
      expect(depsChanged(commitChange(file))).toBe('false');
    },
  );
});
