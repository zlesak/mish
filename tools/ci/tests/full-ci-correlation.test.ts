// full-ci.yml waits for the runs it dispatched by the run ids the dispatch API returned, and checks on each that it
// carries the correlation id (input `full_ci_id`, shown in the run-name): two nightlies, a manual run and a label run
// on the same SHA must never be confused.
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
    expect(full).toContain('{full_ci_id: $id}');
    expect(full).toContain('FULL_CI_ID: ${{ needs.dispatch.outputs.id }}');
    expect(full).toContain('[ -n "$FULL_CI_ID" ]');
    // `result` waits for the run ids the dispatch got back and checks the id in each run's title
    // (behaviour: full-ci-wait.test.ts).
    expect(full).toContain('RUNS: ${{ needs.dispatch.outputs.runs }}');
    expect(full).toContain('[[ "$title" != *" [full-ci $FULL_CI_ID]" ]]');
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
