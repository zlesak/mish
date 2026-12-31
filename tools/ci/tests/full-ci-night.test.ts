// The night (full-ci.yml) and its alert (ci-alert.yml), their steps run as they stand: the night covers everything since
// the last green night, so what was red runs again, and only a run that passed it can close the issue.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readWorkflow } from './workflow-sim';

const root = path.resolve(import.meta.dirname, '../../..');
const step = (file: string, job: string, name: string) =>
  readWorkflow(root, file).jobs[job]!.steps!.find((s) => (s as { name?: string }).name === name)!.run!;

/** A bash function that takes the place of `gh`, logs its arguments and runs `body`. */
const fakeGh = (log: string, body: string) => `() { echo "$*" >> '${log}'; ${body}; }`;

describe('the night', () => {
  let repo = '';
  const shas: Record<string, string> = {};
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (name: string, file: string) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), name);
    git('add', file);
    git('commit', '-qm', name);
    shas[name] = git('rev-parse', 'HEAD');
  };

  beforeAll(() => {
    repo = mkdtempSync(path.join(tmpdir(), 'night-'));
    git('init', '-q', '-b', 'main');
    mkdirSync(path.join(repo, 'tools/ci'), { recursive: true });
    copyFileSync(path.join(root, 'tools/ci/full-ci-plan.mjs'), path.join(repo, 'tools/ci/full-ci-plan.mjs'));
    commit('green', 'apps/api/x.ts');
    commit('lockfile', 'pnpm-lock.yaml');
    commit('docs', 'docs/x.md');
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  function night(lastGreen: string) {
    const log = path.join(repo, '.git/gh.log');
    const out = path.join(repo, '.git/out');
    writeFileSync(log, '');
    writeFileSync(out, '');
    const env = {
      PATH: process.env['PATH'],
      EVENT: 'schedule',
      RUNNER_TEMP: path.join(repo, '.git'),
      GITHUB_OUTPUT: out,
      GITHUB_STEP_SUMMARY: path.join(repo, '.git/summary'),
      'BASH_FUNC_gh%%': fakeGh(log, `echo '${lastGreen}'`),
    };
    const run = (name: string, extra: Record<string, string> = {}) => {
      const result = spawnSync('bash', ['-c', step('full-ci.yml', 'plan', name)], {
        cwd: repo,
        encoding: 'utf8',
        env: { ...env, ...extra },
      });
      expect(result.status, result.stderr).toBe(0);
      return Object.fromEntries(
        readFileSync(out, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      );
    };
    const sha = run('Last green night')['sha']!;
    const outputs = run('Plan', { BASE: sha });
    expect(readFileSync(log, 'utf8')).toMatch(
      /^run list --workflow full-ci\.yml --branch main --event schedule --status success --limit 1 /,
    );
    return { e2e: outputs['e2e'] !== 'null', checks: JSON.parse(outputs['checks']!) as Record<string, boolean> };
  }

  it('runs again what a change since the last green night calls for, however many nights ago it came', () => {
    expect(night(shas['green']!)).toMatchObject({ e2e: true, checks: { storybook: true, viewer: true } });
  });

  it('runs nothing when only documentation came since the last green night', () => {
    expect(night(shas['lockfile']!)).toMatchObject({ e2e: false, checks: { storybook: false } });
  });

  it.each(['', '0123456789012345678901234567890123456789'])(
    'takes the whole tree without a usable base: `%s`',
    (sha) => {
      expect(night(sha)).toMatchObject({ e2e: true, checks: { storybook: true } });
    },
  );
});

describe('Night and manual result', () => {
  const script = step('full-ci.yml', 'result', 'Sum up');
  const sum = (changes: Record<string, string>) =>
    spawnSync('bash', ['-c', script], {
      env: {
        PATH: process.env['PATH'],
        PLAN: 'success',
        E2E_PLANNED: 'true',
        E2E: 'success',
        CHECKS_PLANNED: 'false',
        CHECKS: 'skipped',
        ...changes,
      },
    }).status;

  it('is green when what was planned succeeded', () => {
    expect(sum({})).toBe(0);
    expect(sum({ E2E_PLANNED: 'false', E2E: 'skipped' })).toBe(0);
  });

  it.each(['failure', 'cancelled', 'skipped', ''])('is red when a planned part is `%s`', (bad) => {
    expect(sum({ PLAN: bad })).not.toBe(0);
    expect(sum({ E2E: bad })).not.toBe(0);
    expect(sum({ CHECKS_PLANNED: 'true', CHECKS: bad })).not.toBe(0);
  });
});

describe('ci-alert.yml', () => {
  const job = readWorkflow(root, 'ci-alert.yml').jobs['alert']!;
  const script = job.steps!.find((s) => s.run)!.run!;

  /** The `gh` calls that change something. */
  function alert(conclusion: string, failedJobs = 0, openIssue = '') {
    const dir = mkdtempSync(path.join(tmpdir(), 'alert-'));
    try {
      const log = path.join(dir, 'log');
      writeFileSync(log, '');
      const body = `case "$1 $2" in "run view") echo ${failedJobs} ;; "issue list") echo '${openIssue}' ;; esac`;
      const run = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: {
          PATH: process.env['PATH'],
          CONCLUSION: conclusion,
          WORKFLOW: 'Full CI',
          EVENT: 'schedule',
          SHA: 'abcdef0123',
          RUN_ID: '7',
          RUN_URL: 'url',
          'BASH_FUNC_gh%%': fakeGh(log, body),
        },
      });
      expect(run.status, run.stderr).toBe(0);
      return readFileSync(log, 'utf8')
        .split('\n')
        .filter((line) => /^issue (create|close|comment)/.test(line))
        .map((line) => line.split(' ').slice(0, 2).join(' '));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const open = JSON.stringify([{ number: 5, title: 'CI na main červené: Full CI (schedule)' }]);

  it('opens an issue for a red run and closes it for a green one', () => {
    expect(alert('failure')).toEqual(['issue create']);
    expect(alert('success', 0, open)).toEqual(['issue close']);
  });

  it('a cancelled run without a failed job is neither red nor green', () => {
    expect(alert('cancelled')).toEqual([]);
    expect(alert('cancelled', 0, open)).toEqual([]);
  });

  it('a cancelled run with a failed job is red (a job over its time limit)', () => {
    expect(alert('cancelled', 1)).toEqual(['issue create']);
  });
});
