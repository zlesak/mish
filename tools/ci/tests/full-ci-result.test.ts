// The step `Sum up` of `Full CI result` (e2e.yml), run as it stands with the `needs` GitHub would give it: green only
// when everything planned succeeded.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readWorkflow } from './workflow-sim';

const root = path.resolve(import.meta.dirname, '../../..');
const job = readWorkflow(root, 'e2e.yml').jobs['full-result']!;
const script = job.steps!.find((step) => step.run)!.run!;

type Part = { result: string; outputs: Record<string, string> };
const planned = { storybook: true, viewer: false, content: true, security: false, backup: true };
const green = (checks: Record<string, boolean> = planned): Record<string, Part> => ({
  images: { result: 'success', outputs: { checks: JSON.stringify(checks) } },
  e2e: { result: 'success', outputs: {} },
  scan: { result: 'success', outputs: {} },
  engines: { result: 'success', outputs: { engines: 'success', reports: 'success', authz: 'success' } },
  checks: {
    result: 'success',
    outputs: { storybook: 'success', viewer: 'skipped', content: 'success', security: 'skipped', backup: 'success' },
  },
});

function sum(needs: Record<string, Part>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sum-'));
  try {
    const run = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: process.env['PATH'], NEEDS: JSON.stringify(needs), GITHUB_STEP_SUMMARY: path.join(dir, 's') },
    });
    return { status: run.status, out: run.stdout + run.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `green()` with one value changed, e.g. `engines.outputs.authz`. */
function changed(where: string, value: string, needs = green()) {
  const keys = where.split('.');
  const last = keys.pop()!;
  let at = needs as unknown as Record<string, unknown>;
  for (const key of keys) at = at[key] as Record<string, unknown>;
  at[last] = value;
  return needs;
}

describe('Full CI result', () => {
  it('needs every part, read-only, on a PR with the label only', () => {
    expect(job).toMatchObject({ name: 'Full CI result', needs: ['images', 'e2e', 'scan', 'engines', 'checks'] });
    expect((job as { permissions?: unknown }).permissions).toEqual({});
    expect(job.if).toMatch(/!cancelled\(\)/);
  });

  it('is green when everything planned succeeded', () => {
    expect(sum(green())).toMatchObject({ status: 0 });
  });

  it('is green when the PR paths start every check, so the call was skipped', () => {
    const needs = green({ storybook: false, viewer: false, content: false, security: false, backup: false });
    needs['checks'] = { result: 'skipped', outputs: {} };
    expect(sum(needs)).toMatchObject({ status: 0 });
  });

  const parts = [
    'images.result',
    'e2e.result',
    'scan.result',
    'engines.result',
    'engines.outputs.engines',
    'engines.outputs.reports',
    'engines.outputs.authz',
    'checks.result',
    'checks.outputs.storybook',
    'checks.outputs.content',
    'checks.outputs.backup',
  ];
  it.each(parts.flatMap((part) => ['failure', 'cancelled', 'skipped', ''].map((bad) => [part, bad] as const)))(
    'is red when %s is `%s`',
    (part, bad) => {
      const run = sum(changed(part, bad));
      expect(run.status, run.out).toBe(1);
      expect(run.out).toContain('::error::');
    },
  );

  it('is red when a call that was not planned failed', () => {
    const needs = green({ storybook: false, viewer: false, content: false, security: false, backup: false });
    needs['checks'] = { result: 'failure', outputs: {} };
    expect(sum(needs).status).toBe(1);
  });

  it.each([
    '',
    '{}',
    'not json',
    '{"storybook":true}',
    JSON.stringify({ ...planned, viewer: 'false' }),
    JSON.stringify({ ...planned, backup: null }),
  ])('is red with an unreadable plan of the checks: `%s`', (bad) => {
    expect(sum(changed('images.outputs.checks', bad)).status).not.toBe(0);
  });
});
