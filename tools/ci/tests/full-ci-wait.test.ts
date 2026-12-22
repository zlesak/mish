// The steps `Dispatch` (job `dispatch`) and `Wait for the dispatched runs` (job `result`) of full-ci.yml, run as they
// stand in the YAML with a fake `gh`, `date` and `sleep` (a clock in a file that `sleep` moves on). The dispatch must
// hand on the run id of every run it started; `result` must wait for exactly those runs, also while one waits for a
// runner, tell at the deadline which state each run is in, and stay red for everything that is not a success.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

const workflowFile = path.resolve(import.meta.dirname, '../../../.github/workflows/full-ci.yml');
interface Job {
  env: Record<string, string | number>;
  'timeout-minutes': number;
  outputs?: Record<string, string>;
  steps: { name?: string; run?: string }[];
}
const jobs = () => (parse(readFileSync(workflowFile, 'utf8')) as { jobs: Record<string, Job> }).jobs;
const step = (job: string, name: string) => {
  const run = jobs()[job]?.steps.find((s) => s.name === name)?.run;
  if (!run) throw new Error(`step \`${name}\` of job \`${job}\` not found`);
  return run;
};

const START = 1_000_000;
const ID = '77-1';
const SHA = 'aaa';
const MIN = 60;
const SHORT = 6;
const REAL = () => Number(jobs().result!.env.WAIT_MINUTES);

// The fakes are bash functions handed to the step through the environment (they take precedence over commands on
// PATH) and fork as little as possible: the step polls up to a few hundred times per scenario.
const clock = String.raw`read -r now < "$FAKE_DIR/clock" || :`;
const fakeDate = String.raw`() {
local now
[ "$1" = +%s ] || { echo "fake date: $*" >&2; return 2; }
${clock}
echo "$now"
}`;
const fakeSleep = String.raw`() {
local now
${clock}
echo "$((now + $1))" > "$FAKE_DIR/clock"
}`;
// gh api repos/R/actions/runs/ID: the run's state at the current time, from runs.json (keyed by run id).
const fakeGhRun = String.raw`() {
local now id
${clock}
[ "$1" = api ] && [ $# = 2 ] && [[ "$2" == repos/o/r/actions/runs/* ]] || { echo "fake gh: unexpected $*" >&2; return 2; }
id="$(basename "$2")"
if jq -e --arg id "$id" '.[$id].notJson' "$FAKE_DIR/runs.json" >/dev/null; then echo '<html>bad gateway</html>'; return 0; fi
jq -c --argjson now "$((now - ${START}))" --arg id "$id" '
  .[$id] // error("HTTP 404: run \($id) not found")
  | if .viewFails then error("HTTP 502") else . end
  | ([.states[] | select($now >= .[0])] | last // [0, "queued", null]) as $s
  | ([(.titles // [])[] | select($now >= .[0])] | last | .[1]) as $t
  | {status: $s[1], conclusion: $s[2], head_sha: .headSha, display_title: ($t // .title), path}' "$FAKE_DIR/runs.json"
}`;
// gh api -X POST repos/R/actions/workflows/W/dispatches --input -: logs W and the body, answers from replies.json.
const fakeGhApi = String.raw`() {
local workflow body
[ "$1 $2 $3" = "api -X POST" ] && [ "$5 $6" = "--input -" ] || { echo "fake gh: unexpected $*" >&2; return 2; }
workflow="$(basename "$(dirname "$4")")"
body="$(cat)"
printf '%s %s\n' "$workflow" "$body" >> "$FAKE_DIR/calls"
jq -e --arg w "$workflow" 'has($w)' "$FAKE_DIR/replies.json" >/dev/null || { echo "HTTP 422" >&2; return 1; }
jq -r --arg w "$workflow" '.[$w]' "$FAKE_DIR/replies.json"
}`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fakeDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'full-ci-wait-'));
  dirs.push(dir);
  writeFileSync(path.join(dir, 'clock'), `${START}\n`);
  writeFileSync(path.join(dir, 'summary'), '');
  writeFileSync(path.join(dir, 'output'), '');
  writeFileSync(path.join(dir, 'calls'), '');
  return dir;
}
const errorsOf = (stdout: string) =>
  stdout
    .split('\n')
    .filter((l) => l.startsWith('::error::'))
    .map((l) => l.slice('::error::'.length));

/** One dispatched run as the run API sees it; times are seconds after the step started. */
interface FakeRun {
  id: number;
  title?: string;
  /** Title changes: [from, title]; before the first, `title`. */
  titles?: [number, string][];
  headSha?: string;
  /** Workflow file of the run; defaults to the planned one. */
  path?: string;
  /** Status changes: [from, status, conclusion]. Before the first: queued. */
  states: [number, string, string | null][];
  viewFails?: boolean;
  notJson?: boolean;
}

interface WaitOptions {
  plan?: string;
  runs?: string;
  dispatch?: string;
  id?: string;
  sha?: string;
  minutes?: string;
}

/** Runs `result` for the plan of the given workflows; `runs` (the dispatch output) defaults to their ids. */
function wait(runs: Record<string, FakeRun>, options: WaitOptions = {}) {
  const dir = fakeDir();
  const byId = Object.fromEntries(
    Object.entries(runs).map(([workflow, r]) => [
      String(r.id),
      { title: `${workflow} [full-ci ${ID}]`, headSha: SHA, path: `.github/workflows/${workflow}`, ...r },
    ]),
  );
  writeFileSync(path.join(dir, 'runs.json'), JSON.stringify(byId));
  const plan = options.plan ?? JSON.stringify(Object.keys(runs).map((workflow) => ({ workflow })));
  const map = options.runs ?? JSON.stringify(Object.fromEntries(Object.entries(runs).map(([w, r]) => [w, r.id])));
  const result = spawnSync('bash', ['-e', '-c', step('result', 'Wait for the dispatched runs')], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      FAKE_DIR: dir,
      'BASH_FUNC_gh%%': fakeGhRun,
      'BASH_FUNC_date%%': fakeDate,
      'BASH_FUNC_sleep%%': fakeSleep,
      GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
      GITHUB_SERVER_URL: 'https://github.com',
      GH_REPO: 'o/r',
      REF: 'fix/x',
      PLAN: plan,
      RUNS: map,
      FULL_CI_ID: options.id ?? ID,
      SHA: options.sha ?? SHA,
      DISPATCH: options.dispatch ?? 'success',
      WAIT_MINUTES: options.minutes ?? String(SHORT),
    },
  });
  return {
    code: result.status,
    out: result.stdout + result.stderr,
    errors: errorsOf(result.stdout),
    summary: readFileSync(path.join(dir, 'summary'), 'utf8'),
    elapsed: Number(readFileSync(path.join(dir, 'clock'), 'utf8')) - START,
  };
}

/** Runs `dispatch` for a plan; `replies` maps a workflow to the API's reply (missing: the API call fails). */
function dispatch(plan: unknown, replies: Record<string, string>) {
  const dir = fakeDir();
  writeFileSync(path.join(dir, 'replies.json'), JSON.stringify(replies));
  const result = spawnSync('bash', ['-e', '-c', step('dispatch', 'Dispatch')], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      FAKE_DIR: dir,
      'BASH_FUNC_gh%%': fakeGhApi,
      GITHUB_OUTPUT: path.join(dir, 'output'),
      GITHUB_RUN_ID: '77',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_SERVER_URL: 'https://github.com',
      GH_REPO: 'o/r',
      REF: 'fix/x',
      PLAN: typeof plan === 'string' ? plan : JSON.stringify(plan),
    },
  });
  const output = Object.fromEntries(
    readFileSync(path.join(dir, 'output'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
  const calls = readFileSync(path.join(dir, 'calls'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => ({ workflow: l.slice(0, l.indexOf(' ')), body: JSON.parse(l.slice(l.indexOf(' ') + 1)) as unknown }));
  return { code: result.status, out: result.stdout + result.stderr, errors: errorsOf(result.stdout), output, calls };
}

const url = (id: number) => `https://github.com/o/r/actions/runs/${id}`;
const reply = (id: number) =>
  JSON.stringify({ workflow_run_id: id, run_url: `https://api.github.com/x/${id}`, html_url: url(id) });
const done = (id: number, conclusion = 'success', after = 4 * MIN): FakeRun => ({
  id,
  states: [
    [10, 'in_progress', null],
    [after, 'completed', conclusion],
  ],
});

describe('full-ci.yml `Dispatch` hands on the run id of every dispatched run', { timeout: 120_000 }, () => {
  it('dispatches each planned workflow with its inputs and the correlation id, and outputs workflow → run id', () => {
    const r = dispatch(
      [{ workflow: 'e2e.yml', inputs: { browsers: 'firefox webkit', scan: 'true' } }, { workflow: 'storybook.yml' }],
      { 'e2e.yml': reply(11), 'storybook.yml': reply(12) },
    );
    expect(r.code, r.out).toBe(0);
    expect(r.output.id).toBe(ID);
    expect(JSON.parse(r.output.runs!)).toEqual({ 'e2e.yml': 11, 'storybook.yml': 12 });
    expect(r.calls).toEqual([
      {
        workflow: 'e2e.yml',
        body: {
          ref: 'fix/x',
          inputs: { browsers: 'firefox webkit', scan: 'true', full_ci_id: ID },
          return_run_details: true,
        },
      },
      { workflow: 'storybook.yml', body: { ref: 'fix/x', inputs: { full_ci_id: ID }, return_run_details: true } },
    ]);
    expect(r.out).toContain(`e2e.yml: ${url(11)}`);
  });

  it.each([
    ['no body (no run details)', ''],
    ['no run id', JSON.stringify({ run_url: 'x' })],
    ['a run id that is not a number', JSON.stringify({ workflow_run_id: 'abc' })],
    ['a reply that is not JSON', '<html>'],
    ['a reply with trailing garbage', '{"workflow_run_id":11} garbage'],
    ['two replies', '{"workflow_run_id":11}{"workflow_run_id":12}'],
    ['an array', '[{"workflow_run_id":11}]'],
    ['a fractional run id', '{"workflow_run_id":11.5}'],
    ['a negative run id', '{"workflow_run_id":-3}'],
    ['a run id in a string', '{"workflow_run_id":"11"}'],
  ])('fails when the API returns %s, and outputs no run map', (_name, body) => {
    const r = dispatch([{ workflow: 'storybook.yml' }, { workflow: 'e2e.yml' }], {
      'storybook.yml': reply(12),
      'e2e.yml': body,
    });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([`dispatch of e2e.yml returned no run id: ${body}`]);
    expect(r.output.runs).toBeUndefined();
  });

  it('fails when a dispatch call fails', () => {
    const r = dispatch([{ workflow: 'e2e.yml' }], {});
    expect(r.code).toBe(1);
    expect(r.errors).toEqual(['dispatch of e2e.yml failed']);
    expect(r.output.runs).toBeUndefined();
  });

  it.each([
    ['a workflow outside the heavy checks', [{ workflow: 'release.yml' }], 'refusing to dispatch release.yml'],
    ['a workflow twice', [{ workflow: 'e2e.yml' }, { workflow: 'e2e.yml' }], 'e2e.yml is in the plan twice'],
    ['an empty plan', [], 'unreadable plan: []'],
    ['a plan with trailing garbage', '[{"workflow":"e2e.yml"}] [', 'unreadable plan: [{"workflow":"e2e.yml"}] ['],
    [
      'two plans',
      '[{"workflow":"e2e.yml"}] [{"workflow":"storybook.yml"}]',
      'unreadable plan: [{"workflow":"e2e.yml"}] [{"workflow":"storybook.yml"}]',
    ],
  ])('refuses %s', (_name, plan, error) => {
    const r = dispatch(plan, { 'e2e.yml': reply(11), 'release.yml': reply(13) });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([error]);
    expect(r.output.runs).toBeUndefined();
  });
});

describe('full-ci.yml `Full CI result` waits for the dispatched runs', { timeout: 120_000 }, () => {
  const deadline = SHORT * MIN;

  it('has a deadline above the slowest observed dispatch (37 min) and inside the job timeout', () => {
    expect(REAL()).toBeGreaterThanOrEqual(60);
    expect(jobs().result!['timeout-minutes']).toBeGreaterThanOrEqual(REAL() + 5);
    expect(jobs().result!.env.RUNS).toBe('${{ needs.dispatch.outputs.runs }}');
    expect(jobs().dispatch!.outputs?.runs).toBe('${{ steps.dispatch.outputs.runs }}');
  });

  it('is green when every run succeeds, with a summary line and URL per workflow', () => {
    const r = wait({ 'e2e.yml': done(1, 'success', 5 * MIN), 'security-scan.yml': done(2) });
    expect(r.code, r.out).toBe(0);
    expect(r.errors).toEqual([]);
    expect(r.summary).toContain(`- e2e.yml: success ${url(1)}`);
    expect(r.summary).toContain(`- security-scan.yml: success ${url(2)}`);
  });

  it('is red for a failed or cancelled run and names it', () => {
    const r = wait({ 'e2e.yml': done(1, 'failure'), 'storybook.yml': done(2, 'cancelled'), 'x.yml': done(3) });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([`e2e.yml: failure ${url(1)}`, `storybook.yml: cancelled ${url(2)}`]);
    expect(r.summary).toContain(`- x.yml: success ${url(3)}`);
  });

  it('waits with the real deadline for a run that sat 32 min in the queue (PR #516), then goes green', () => {
    const queued: FakeRun = {
      id: 5,
      states: [
        [32 * MIN, 'in_progress', null],
        [35 * MIN, 'completed', 'success'],
      ],
    };
    const r = wait(
      { 'e2e.yml': done(1, 'success', 15 * MIN), 'backup-restore.yml': queued },
      { minutes: String(REAL()) },
    );
    expect(r.code, r.out).toBe(0);
    expect(r.summary).toContain(`- backup-restore.yml: success ${url(5)}`);
  });

  it('reports a run still queued at the deadline as queued, with its URL, and stays bounded', () => {
    const r = wait({ 'e2e.yml': done(1), 'security-scan.yml': { id: 2, states: [] } });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([`security-scan.yml: still queued after ${SHORT} min ${url(2)}`]);
    expect(r.elapsed).toBeGreaterThanOrEqual(deadline);
    expect(r.elapsed).toBeLessThan(deadline + MIN);
  });

  it('reports a run still in progress at the deadline as in_progress, and checks the rest once', () => {
    const slow: FakeRun = { id: 3, states: [[60, 'in_progress', null]] };
    const r = wait({ 'backup-restore.yml': slow, 'storybook.yml': done(4, 'success', deadline + 5 * MIN) });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([
      `backup-restore.yml: still in_progress after ${SHORT} min ${url(3)}`,
      `storybook.yml: still in_progress after ${SHORT} min ${url(4)}`,
    ]);
    expect(r.elapsed).toBeLessThan(deadline + MIN);
  });

  it('a status API that keeps failing is "still unknown" with the reason, never green', () => {
    const r = wait({ 'e2e.yml': { ...done(1), viewFails: true } });
    expect(r.code).toBe(1);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(
      new RegExp(`^e2e\\.yml: still unknown after ${SHORT} min \\(run API failed: .*HTTP 502.*\\) ${url(1)}$`),
    );
  });

  it('a reply that is not JSON is "still unknown" and says so', () => {
    const r = wait({ 'e2e.yml': { ...done(1), notJson: true } });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([
      `e2e.yml: still unknown after ${SHORT} min (run API gave no JSON: <html>bad gateway</html>) ${url(1)}`,
    ]);
  });

  it('a completed run without a conclusion is red', () => {
    const r = wait({ 'e2e.yml': { id: 1, states: [[0, 'completed', null]] } });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([`e2e.yml: no conclusion ${url(1)}`]);
  });

  it('fails for a planned workflow without a run id in the map', () => {
    const r = wait({ 'e2e.yml': done(1), 'storybook.yml': done(2) }, { runs: JSON.stringify({ 'e2e.yml': 1 }) });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual(['storybook.yml: no run id from the dispatch job']);
  });

  it.each([
    ['empty', ''],
    ['not JSON', 'x'],
    ['an array', '[1]'],
  ])('fails closed when the run map is %s', (_name, runs) => {
    const r = wait({ 'e2e.yml': done(1) }, { runs });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([`no run ids from the dispatch job: ${runs}`]);
  });

  it('on a PR a completed run that tested another head SHA is red', () => {
    const r = wait({ 'e2e.yml': { ...done(1), headSha: 'bbb' } });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([`e2e.yml: run tested bbb, not the PR head ${SHA} ${url(1)}`]);
    expect(wait({ 'e2e.yml': { ...done(1), headSha: 'bbb' } }, { sha: '' }).code).toBe(0); // nightly: no SHA
  });

  it('a mismatch on a run that is not done yet is not final: a title that turns valid later goes green', () => {
    const r = wait({ 'security-scan.yml': { ...done(2), titles: [[0, 'Security scan']], title: undefined } });
    expect(r.code).toBe(1); // stays wrong: red
    const late = wait({
      'security-scan.yml': {
        ...done(2),
        titles: [
          [0, 'Security scan'],
          [2 * MIN, `Security scan [full-ci ${ID}]`],
        ],
      },
    });
    expect(late.code, late.out).toBe(0);
    expect(late.summary).toContain(`- security-scan.yml: success ${url(2)}`);
  });

  it('a mismatch that persists on a run still queued is red at the deadline, with the state', () => {
    const r = wait({ 'e2e.yml': { id: 1, states: [], headSha: 'bbb' } });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([
      `e2e.yml: run tested bbb, not the PR head ${SHA}, still queued after ${SHORT} min ${url(1)}`,
    ]);
    expect(r.elapsed).toBeGreaterThanOrEqual(SHORT * MIN);
    expect(r.elapsed).toBeLessThan((SHORT + 1) * MIN);
  });

  it('a run of another workflow is red, also when it carries this dispatch id', () => {
    const r = wait({ 'e2e.yml': { ...done(1), path: '.github/workflows/storybook.yml' } });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([`e2e.yml: run is of another workflow (.github/workflows/storybook.yml) ${url(1)}`]);
  });

  it('fails closed when the run map gives two workflows the same run id', () => {
    const runs = JSON.stringify({ 'e2e.yml': 1, 'storybook.yml': 1 });
    const r = wait({ 'e2e.yml': done(1), 'storybook.yml': done(2) }, { runs });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([`run ids from the dispatch job are not unique: ${runs}`]);
  });

  it.each([
    ['another id', `e2e.yml [full-ci 78-1]`],
    ['an id that ends like this one', `e2e.yml [full-ci 177-1]`],
    ['another attempt', `e2e.yml [full-ci 77-2]`],
    ['no id', 'E2E'],
  ])('fails for a run whose title carries %s', (_name, title) => {
    const r = wait({ 'e2e.yml': { ...done(1), title } });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([`e2e.yml: run is not from this dispatch (title: ${title}) ${url(1)}`]);
  });

  it.each([
    ['an empty plan', '[]'],
    ['an unreadable plan', 'not json'],
    ['a plan with trailing garbage', '[{"workflow":"e2e.yml"}] [{"workflow":"x.yml"'],
    ['two plans', '[{"workflow":"e2e.yml"}] [{"workflow":"x.yml"}]'],
    ['a plan entry without workflow', '[{},{"workflow":"e2e.yml"}]'],
  ])('fails closed on %s', (_name, plan) => {
    const r = wait({ 'e2e.yml': done(1) }, { plan });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([`unreadable plan: ${plan}`]);
  });

  it.each(['0', 'abc', '', '070', '1e3', '-5', '6 min'])('fails closed on WAIT_MINUTES=%j', (minutes) => {
    const r = wait({ 'e2e.yml': done(1) }, { minutes });
    expect(r.code).toBe(1);
    expect(r.errors).toEqual([`WAIT_MINUTES is not a number: ${minutes}`]);
  });

  it('fails closed when the dispatch failed or gave no correlation id', () => {
    const failed = wait({ 'e2e.yml': done(1) }, { dispatch: 'failure' });
    expect(failed.code).toBe(1);
    expect(failed.errors).toEqual(['Dispatch full CI: failure']);
    const noId = wait({ 'e2e.yml': done(1) }, { id: '' });
    expect(noId.code).toBe(1);
    expect(noId.errors).toEqual(['no correlation id from the dispatch job']);
  });
});
