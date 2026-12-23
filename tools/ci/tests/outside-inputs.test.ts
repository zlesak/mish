// #597: `turbo --affected` selects packages by the files inside them. A task that reads files of another package or of
// the repository root therefore needs them in its turbo inputs (else the cache replays an old result) and a step of its
// own in ci.yml (else a pull request does not run it).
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
  '@mish/e2e#lint': ['scripts/seed/data.ts', 'perf/upload-150mb.ts'],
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
};

type Step = { name?: string; if?: string; run?: string; 'continue-on-error'?: boolean };
const steps = (parse(read('.github/workflows/ci.yml')) as { jobs: { check: { steps: Step[] } } }).jobs.check.steps;
const step = (name: string) => steps.find((s) => s.name === name);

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
    expect(other?.if).toBe("github.event_name == 'pull_request'");
    expect(other?.['continue-on-error']).toBeUndefined();
    const [pnpm, turbo, run, ...tasks] = other?.run?.trim().split(/\s+/) ?? [];
    expect([pnpm, turbo, run]).toEqual(['pnpm', 'turbo', 'run']);
    const outside = [...inputs].filter(([, list]) => list.some((i) => i.startsWith(ROOT))).map(([id]) => id);
    expect(tasks.sort()).toEqual(outside.filter((id) => !(id in NOT_IN_STEP)).sort());
  });
});
