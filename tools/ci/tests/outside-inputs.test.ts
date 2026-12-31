// #597: `turbo --affected` selects packages by the files inside them. A task that reads files of another package or of
// the repository root therefore needs them in its turbo inputs (else the cache replays an old result) and a step of its
// own in ci.yml (else a pull request does not run it).
import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const ROOT = '$TURBO_ROOT$/';

type Tasks = Record<string, { inputs?: string[] }>;
/** turbo.json allows comments, which JSON.parse does not. */
const tasksOf = (file: string) => (ts.parseConfigFileTextToJson(file, read(file)).config as { tasks: Tasks }).tasks;
const packageName = (dir: string) => (JSON.parse(read(`${dir}/package.json`)) as { name: string }).name;

/** `package#task` → its inputs, from the root turbo.json and the packages' own. */
const inputs = new Map<string, string[]>();
for (const [id, task] of Object.entries(tasksOf('turbo.json'))) if (task.inputs) inputs.set(id, task.inputs);
for (const file of globSync(['{apps,packages,tools}/*/turbo.json', 'e2e/turbo.json'], { cwd: root })) {
  const name = packageName(path.dirname(file));
  for (const [task, { inputs: own }] of Object.entries(tasksOf(file))) if (own) inputs.set(`${name}#${task}`, own);
}

/**
 * A path of each kind a task reads outside its package. The paths are only matched against the inputs, never opened:
 * a file this package does not hash must not decide the result of a cached run.
 */
const READS: Record<string, string[]> = {
  '@mish/i18n#lint': ['docs/api/common.yaml', 'apps/quizzes/src/App.tsx', 'packages/quiz-core/src/index.ts'],
  '@mish/i18n#test': ['docs/api/common.yaml', 'apps/quizzes/src/App.tsx', 'packages/quiz-core/src/index.ts'],
  '@mish/api-client#lint': ['docs/api/chapter.yaml'],
  '@mish/service-kit#test': ['docs/api/common.yaml', 'docs/security/permissions.yaml'],
  '@mish/tokens#test': ['.prettierrc.json'],
  '@mish/guards#typecheck': ['tools/mf-config/index.d.ts'],
  '@mish/api#test': [
    'docs/api/chapter.yaml',
    'e2e/scripts/stack.sh',
    'infra/staging.env.example',
    'packages/3d-viewer/fixtures/sample_model.glb',
    'packages/access/src/student-query.ts',
  ],
  '@mish/ci#test': [
    '.github/workflows/ci.yml',
    '.gitignore',
    'docs/runbooks/ci.md',
    'infra/compose.yaml',
    'apps/api/src/modules/chapters/body-limit.ts',
    'packages/content/src/schema/index.ts',
    'packages/3d-viewer/src/scene/textureMask.ts',
    'packages/model-files/src/colors.ts',
    'turbo.json',
    'packages/i18n/turbo.json',
    'apps/api/turbo.json',
    'tools/mf-config/turbo.json',
    'e2e/turbo.json',
  ],
  '@mish/e2e#lint': [
    'scripts/seed/data.ts',
    'scripts/docs/capture-screenshots.mjs',
    'perf/upload-150mb.ts',
    'vitest.config.ts',
    'apps/shell/src/paths.ts',
    'packages/quiz-core/src/index.ts',
  ],
  '@mish/e2e#typecheck': [
    'scripts/seed/data.ts',
    'perf/k6/users.ts',
    'apps/shell/src/paths.ts',
    'packages/quiz-core/src/index.ts',
    'packages/i18n/locales/cs/shell.json',
    'apps/api/tests/modules/chapters/import/zip.fixture.ts',
    'tools/guards/src/repo.ts',
    'tools/guards/tests/react-aria-styles.ts',
  ],
  '@mish/e2e#test': [
    'docs/api/chapter.yaml',
    'apps/chapters/src/routes.ts',
    'packages/quiz-core/src/index.ts',
    'packages/i18n/locales/cs/shell.json',
    'scripts/seed/seed.test.ts',
    'perf/k6/lib/plan.test.ts',
    'infra/keycloak/realm-mish.json',
  ],
  '@mish/mf-config#test': ['infra/nginx/snippets/headers-page.conf', 'infra/nginx/templates/default.conf.template'],
  '@mish/shell#test': [
    'infra/nginx/templates/default.conf.template',
    'apps/api/guides/index.json',
    'apps/quizzes/src/routes.ts',
    'apps/quizzes/src/list/filters.ts',
    'scripts/docs/screenshots.config.mjs',
    'scripts/seed/docs-data.ts',
    'scripts/seed/synthetic.ts',
    'e2e/fixtures/models/koule.obj',
  ],
};

/** Tasks with outside inputs that the step of ci.yml leaves to something else. */
const NOT_IN_STEP: Record<string, string> = {
  '@mish/i18n#lint': 'the translation check has its own step',
  '@mish/i18n#test': 'the translation check has its own step',
  '@mish/service-kit#build': 'the build step of ci.yml covers every package the apps use',
  '@mish/api-client#test': 'its tests read the generated client only',
  '@mish/shell#build': 'the build step of ci.yml builds every app on every pull request',
};

type Step = {
  name?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
  'continue-on-error'?: boolean;
};
type Part = { part: string; id: string; filter: string; outside: string };
type Job = {
  name: string;
  if?: string;
  needs?: string[];
  steps: Step[];
  'continue-on-error'?: boolean;
  strategy?: { matrix: { part: string[]; include: Part[] } };
};
const jobs = (parse(read('.github/workflows/ci.yml')) as { jobs: Record<'static' | 'tests' | 'check', Job> }).jobs;
const step = (name: string, job: 'static' | 'tests' = 'static') => jobs[job].steps.find((s) => s.name === name);
const parts = jobs.tests.strategy!.matrix.include;
const words = (text: string) => text.trim().split(/\s+/).filter(Boolean);

describe('#597: tasks that read files outside their package', () => {
  it.each(Object.entries(READS))('%s has what it reads in its inputs', (id, files) => {
    const globs = (inputs.get(id) ?? []).filter((i) => i.startsWith(ROOT)).map((i) => i.slice(ROOT.length));
    expect(files.filter((file) => !globs.some((glob) => path.matchesGlob(file, glob)))).toEqual([]);
  });

  it('every task with outside inputs keeps its own files and drops none of the outside ones', () => {
    const outside = [...inputs].filter(([, list]) => list.some((i) => i.includes(ROOT)));
    expect(outside.filter(([, list]) => !list.includes('$TURBO_DEFAULT$')).map(([id]) => id)).toEqual([]);
    // The one exception: the guards' test-file globs would follow the workspace links in node_modules.
    const negated = outside.flatMap(([id, list]) => list.filter((i) => i.startsWith(`!${ROOT}`)).map((i) => [id, i]));
    expect(negated).toEqual([['@mish/guards#test', `!${ROOT}**/node_modules/**`]]);
  });

  it('the translation check runs on every pull request and on main, without turbo', () => {
    const check = step('Translation check');
    expect(check?.run).toBe('pnpm --filter @mish/i18n run check:i18n');
    expect(check?.if).toBeUndefined();
    expect(check?.['continue-on-error']).toBeUndefined();
  });

  it('a pull request runs every other such task, independent of --affected', () => {
    const other = step('Tasks that read other packages');
    const tests = step('Tests that read other packages', 'tests');
    expect(other?.if).toBe("github.event_name == 'pull_request'");
    expect(tests?.if).toBe("github.event_name == 'pull_request' && matrix.outside != ''");
    for (const s of [other, tests]) expect(s?.['continue-on-error']).toBeUndefined();
    const [pnpm, turbo, run, ...tasks] = words(other?.run ?? '');
    expect([pnpm, turbo, run]).toEqual(['pnpm', 'turbo', 'run']);
    expect(tests?.run).toBe('pnpm turbo run ${{ matrix.output }} ${{ matrix.outside }}');
    const ofParts = parts.flatMap((p) => words(p.outside));
    const outside = [...inputs].filter(([, list]) => list.some((i) => i.startsWith(ROOT))).map(([id]) => id);
    expect([...tasks, ...ofParts].sort()).toEqual(outside.filter((id) => !(id in NOT_IN_STEP)).sort());
  });
});

const TURBO_SCM_BASE = '${{ github.event.pull_request.base.sha }}';

describe('the checks beside the tests', () => {
  it.each([
    ['Formatting (KD-01)', { run: 'pnpm format:check', if: undefined }],
    [
      'Lint, typecheck (affected)',
      {
        run: 'pnpm turbo run lint typecheck --affected',
        if: "github.event_name == 'pull_request'",
        env: { TURBO_SCM_BASE },
      },
    ],
    ['Lint, typecheck (all)', { run: 'pnpm turbo run lint typecheck', if: "github.event_name != 'pull_request'" }],
    ['Build (all apps, one release; MF-04)', { run: 'pnpm turbo run build', if: undefined }],
  ])('%s runs what it says', (name, expected) => {
    const { run, if: condition, env } = step(name) ?? {};
    expect({ env, ...{ run, if: condition } }).toEqual({ env: undefined, ...expected });
    expect(jobs.static.if).toBeUndefined();
  });

  it('the commit messages of a pull request are checked', () => {
    const check = step('Commit messages (PR-01)');
    expect(check?.if).toBe("github.event_name == 'pull_request'");
    expect(check?.run).toMatch(/^pnpm commitlint --from .*base\.sha.* --to .*head\.sha/);
  });
});

describe('the parts of the tests', () => {
  const names = globSync(['{apps,packages,tools}/*/package.json', 'e2e/package.json'], { cwd: root }).map((file) =>
    packageName(path.dirname(file)),
  );
  const rest = parts.find((p) => p.id === 'rest')!;
  const filters = (part: Part) => words(part.filter).map((f) => f.replace('--filter=', ''));

  it('every package belongs to exactly one part: `rest` leaves out what the others name, and nothing else', () => {
    const named = parts.filter((p) => p !== rest).flatMap(filters);
    expect(named.filter((name) => !names.includes(name))).toEqual([]);
    expect(new Set(named).size).toBe(named.length);
    expect(filters(rest).sort()).toEqual(named.map((name) => `!${name}`).sort());
  });

  it('every part has its packages, runs on a pull request and on the main branch, and none may fail quietly', () => {
    expect(parts.map((p) => p.part)).toEqual(jobs.tests.strategy!.matrix.part);
    expect(new Set(parts.map((p) => p.id)).size).toBe(parts.length);
    expect(jobs.tests.if).toBeUndefined();
    expect(step('Tests (affected)', 'tests')).toMatchObject({
      if: "github.event_name == 'pull_request'",
      run: 'pnpm turbo run test ${{ matrix.output }} --affected ${{ matrix.filter }}',
      env: { TURBO_SCM_BASE },
    });
    expect(step('Tests (all)', 'tests')).toMatchObject({
      if: "github.event_name != 'pull_request'",
      run: 'pnpm turbo run test ${{ matrix.output }} ${{ matrix.filter }}',
    });
    for (const job of Object.values(jobs)) {
      expect(job['continue-on-error']).toBeUndefined();
      for (const s of job.steps) expect(s['continue-on-error']).toBeUndefined();
    }
  });

  it.each([
    ['success', 'success', 0],
    ['failure', 'success', 1],
    ['success', 'failure', 1],
    ['success', 'cancelled', 1],
    ['skipped', 'success', 1],
  ])('the required check: checks %s, tests %s → exit %i', (checks, tests, code) => {
    expect(jobs.check).toMatchObject({
      name: 'Lint, typecheck, test, build',
      needs: ['static', 'tests'],
      if: 'always()',
    });
    const run = spawnSync('bash', ['-e', '-c', jobs.check.steps[0]!.run!], { env: { STATIC: checks, TESTS: tests } });
    expect(run.status).toBe(code);
  });
});
