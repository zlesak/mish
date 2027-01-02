// e2e/scripts/stack.sh refuses a STATE_DIR that is not a directory e2e/.stack* of the checkout before any command runs
// (`down` deletes it). Run with bash on a temporary copy of the script; its compose.sh is a stub that records the call
// and fails, so `down` stops before its rm -rf even if the guard let something through: nothing is ever deleted, no
// docker is needed.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const script = path.resolve(import.meta.dirname, '../scripts/stack.sh');
const REFUSED = /STATE_DIR must be a directory e2e\/\.stack\* of this checkout/;
let root: string;
let outside: string;

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'stack-sh-'));
  outside = mkdtempSync(path.join(tmpdir(), 'stack-sh-outside-'));
  mkdirSync(path.join(root, 'e2e/scripts'), { recursive: true });
  mkdirSync(path.join(root, 'infra/deploy'), { recursive: true });
  mkdirSync(path.join(root, 'infra/.deploy'), { recursive: true });
  copyFileSync(script, path.join(root, 'e2e/scripts/stack.sh'));
  const compose = path.join(root, 'infra/deploy/compose.sh');
  writeFileSync(
    compose,
    '#!/usr/bin/env bash\necho "$STATE_DIR|$ENV_FILE" >>"$(dirname "$0")/compose.calls"\nexit 1\n',
  );
  chmodSync(compose, 0o755);
  writeFileSync(path.join(root, 'e2e/keep.txt'), 'keep');
  writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  symlinkSync(outside, path.join(root, 'e2e/.stack9'));
  // Another checkout (e.g. another worktree's test slot) with its own state directory.
  mkdirSync(path.join(outside, 'e2e/.stack2'), { recursive: true });
  writeFileSync(path.join(outside, 'e2e/.stack2/keep.txt'), 'keep');
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const calls = () => {
  const file = path.join(root, 'infra/deploy/compose.calls');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
};
/** The last compose call: [STATE_DIR, ENV_FILE] as stack.sh passed them on. */
const lastCall = () => calls().at(-1)?.split('|');
const run = (stateDir: string | undefined, ...args: string[]) => runWith({ STATE_DIR: stateDir }, ...args);
const runWith = (vars: Record<string, string | undefined>, ...args: string[]) => {
  const env: Record<string, string> = { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: outside };
  for (const [key, value] of Object.entries(vars)) if (value !== undefined) env[key] = value;
  return spawnSync('bash', [path.join(root, 'e2e/scripts/stack.sh'), ...args], { cwd: root, encoding: 'utf8', env });
};

describe('stack.sh STATE_DIR guard', () => {
  it.each([
    '.',
    '..',
    '../',
    '/',
    'e2e',
    'e2e/',
    'e2e/.stack2/..',
    'e2e/.stack2/x',
    'e2e/.stack.',
    'e2e/../e2e/.stack2',
    'infra/.deploy',
    'e2e/.stack9',
    'e2e/.stack9/',
    '<outside>',
    '<outside>/e2e/.stack2',
  ])('refuses STATE_DIR=%s with exit 2 before any command', (value) => {
    const before = calls().length;
    const result = run(value.replace('<outside>', outside), 'down');
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(REFUSED);
    expect(calls()).toHaveLength(before);
    expect(existsSync(path.join(root, 'e2e/keep.txt'))).toBe(true);
    expect(existsSync(path.join(outside, 'keep.txt'))).toBe(true);
    expect(existsSync(path.join(outside, 'e2e/.stack2/keep.txt'))).toBe(true);
  });

  it('refuses before `up` and `logs` too', () => {
    expect(run('e2e', 'up', 'v1').status).toBe(2);
    expect(run('e2e', 'logs').status).toBe(2);
  });

  it.each([
    [undefined, 'e2e/.stack'],
    ['', 'e2e/.stack'],
    ['e2e/.stack', 'e2e/.stack'],
    ['e2e/.stack2', 'e2e/.stack2'],
    ['e2e/.stack2/', 'e2e/.stack2'],
    ['<root>/e2e/.stack2', 'e2e/.stack2'],
  ])('accepts STATE_DIR=%s (resolved to %s) and goes on to compose', (value, resolved) => {
    const result = run(value?.replace('<root>', root), 'down');
    expect(result.stderr).not.toMatch(REFUSED);
    expect(lastCall()).toEqual([path.join(root, resolved), path.join(root, resolved, 'stack.env')]);
  });

  it('passes a relative ENV_FILE on resolved from the repository root', () => {
    const result = runWith({ STATE_DIR: 'e2e/.stack2', ENV_FILE: 'rel.env' }, 'down');
    expect(result.stderr).not.toMatch(REFUSED);
    expect(lastCall()).toEqual([path.join(root, 'e2e/.stack2'), path.join(root, 'rel.env')]);
  });
});
