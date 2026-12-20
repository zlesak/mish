// full-ci.yml finds the runs it dispatched by a correlation id (input `full_ci_id`, shown in the run-name), not by
// branch, SHA and time: two nightlies, a manual run and a label run on the same SHA must never be confused.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { plan } from '../full-ci-plan.mjs';

const dir = path.resolve(import.meta.dirname, '../../../.github/workflows');
const text = (name: string) => readFileSync(path.join(dir, name), 'utf8');
const yaml = (name: string) =>
  parse(text(name)) as {
    'run-name'?: string;
    on: { workflow_dispatch?: { inputs?: Record<string, { type?: string; default?: string }> } };
    jobs: Record<string, { steps: { run?: string }[] }>;
  };

/** The jq program `result` uses to pick the run of one workflow (extracted from the YAML, so the test cannot drift). */
function filter(): string {
  const run = yaml('full-ci.yml')
    .jobs.result!.steps.map((step) => step.run ?? '')
    .join('\n');
  const match = /jq -r --arg id "\$FULL_CI_ID" --arg sha "\$SHA" \\\n\s*'([^']+)'/.exec(run);
  if (!match) throw new Error('jq filter of `result` not found');
  return match[1]!;
}

const pick = (runs: unknown[], id: string, sha = '') =>
  execFileSync('jq', ['-r', '--arg', 'id', id, '--arg', 'sha', sha, filter()], {
    input: JSON.stringify(runs),
    encoding: 'utf8',
  }).trim();
const run = (databaseId: number, displayTitle: string, createdAt: string, headSha = 'aaa') => ({
  databaseId,
  displayTitle,
  createdAt,
  headSha,
});

describe('full-ci run correlation', () => {
  const workflows = [...new Set([...plan('all', []), ...plan('nightly', ['apps/api/x.ts'])].map((r) => r.workflow))];

  it.each(workflows)('%s takes `full_ci_id` and shows it at the end of its run-name', (name) => {
    const doc = yaml(name);
    expect(doc.on.workflow_dispatch?.inputs?.full_ci_id).toMatchObject({ type: 'string', default: '' });
    expect(doc['run-name']).toContain("format('{0} [full-ci {1}]', github.workflow, inputs.full_ci_id)");
    expect(doc['run-name']).toContain('|| github.workflow');
  });

  it('dispatch passes the id to every run, `result` gets it from the dispatch outputs', () => {
    const full = text('full-ci.yml');
    expect(full).toContain('id="$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"');
    expect(full).toContain('-f "full_ci_id=$id"');
    expect(full).toContain('FULL_CI_ID: ${{ needs.dispatch.outputs.id }}');
    expect(full).toContain('[ -n "$FULL_CI_ID" ]');
  });

  it('matches exactly the run carrying the id, whatever the branch, SHA and time', () => {
    const runs = [
      run(1, 'E2E [full-ci 100-1]', '2026-12-01T02:17:30Z'),
      run(2, 'E2E [full-ci 200-1]', '2026-12-01T02:17:40Z'), // newer run of another nightly / manual run
      run(3, 'E2E', '2026-12-01T02:18:00Z'), // a PR run or a hand-started run without the id
    ];
    expect(pick(runs, '100-1')).toBe('1');
    expect(pick(runs, '200-1')).toBe('2');
  });

  it('does not confuse ids that are prefixes of each other, nor a retry attempt with the first one', () => {
    const runs = [
      run(1, 'E2E [full-ci 10-1]', '2026-12-01T02:00:00Z'),
      run(2, 'E2E [full-ci 110-1]', '2026-12-01T02:01:00Z'),
    ];
    expect(pick(runs, '10-1')).toBe('1');
    expect(pick(runs, '10-2')).toBe('');
  });

  it('finds nothing (so `result` goes red) when no run carries the id, and takes the newest of duplicates', () => {
    expect(pick([], '1-1')).toBe('');
    expect(pick([run(1, 'E2E', '2026-12-01T00:00:00Z')], '1-1')).toBe('');
    const twice = [
      run(5, 'E2E [full-ci 1-1]', '2026-12-01T00:00:00Z'),
      run(6, 'E2E [full-ci 1-1]', '2026-12-01T00:05:00Z'),
    ];
    expect(pick(twice, '1-1')).toBe('6');
  });

  it('on a PR the run must also have tested the head SHA of the event (a matching id on another SHA is no match)', () => {
    const runs = [run(1, 'E2E [full-ci 1-1]', '2026-12-01T00:00:00Z', 'bbb')];
    expect(pick(runs, '1-1', 'aaa')).toBe('');
    expect(pick(runs, '1-1', 'bbb')).toBe('1');
    expect(pick(runs, '1-1')).toBe('1'); // nightly / manual: no SHA to compare
    expect(pick([run(2, 'E2E [full-ci 2-1]', '2026-12-01T00:00:00Z', 'aaa')], '1-1', 'aaa')).toBe('');
    expect(yaml('full-ci.yml').jobs.result).toBeDefined();
    expect(text('full-ci.yml')).toContain('SHA: ${{ github.event.pull_request.head.sha }}');
  });

  it('needs no more permissions than before: dispatch writes actions, result only reads them', () => {
    const full = parse(text('full-ci.yml')) as {
      permissions: unknown;
      jobs: Record<string, { permissions?: unknown }>;
    };
    expect(full.permissions).toEqual({});
    expect(full.jobs.dispatch!.permissions).toEqual({ actions: 'write' });
    expect(full.jobs.result!.permissions).toEqual({ actions: 'read' });
  });
});
