// #535: a comment or a test title says the reason, not the label of the round it came from: such a label points to
// nothing in the repository. Rule ids (MOD-031, R80), ADR and issue numbers stay.
import { globSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

const LABEL = /\bDEV(?:CR|QA)\b|\bNITs?\b|\b(?:MAJOR|MINOR|BLOCKER)[- ]?\d|\bQA\b|\br\d+-[mMn]\d+\b/;
/** The labels above stand here on purpose. */
const SELF = 'tools/guards/tests/comment-labels.test.ts';

const files = globSync(
  [
    '{apps,packages,tools}/*/{src,tests}/**/*',
    'apps/api/migrations/**/*',
    '{apps,packages}/*/rsbuild*.config.ts',
    'packages/*/.storybook/**/*',
    'packages/ui/visual/**/*',
    'e2e/{features,lib,setup,specs,steps,scripts}/**/*',
    'e2e/playwright.config.ts',
    'scripts/**/*',
  ],
  { cwd: inRepo('.'), exclude: (entry) => /(^|[\\/])(node_modules|dist)$/.test(entry) },
)
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => /\.(ts|tsx|js|mjs|cjs|css|sh|json|yaml|md|feature)$/.test(file))
  .filter((file) => !file.startsWith('tools/ci/') && file !== SELF && statSync(inRepo(file)).isFile());

/** `file:line: text` of every line with a label. */
const labelled = (file: string, text: string) =>
  text.split('\n').flatMap((line, i) => (LABEL.test(line) ? [`${file}:${i + 1}: ${line.trim().slice(0, 120)}`] : []));

describe('no labels of rounds in comments and test titles', () => {
  it('sources, tests, e2e and scripts have none', () => {
    const found = files.flatMap((file) => labelled(file, readFileSync(inRepo(file), 'utf8')));
    expect(found, 'say the reason in words instead of the label').toEqual([]);
  });

  it('reads the sources', () => {
    expect(files).toContain('apps/api/src/configure-app.ts');
    expect(files).toContain('e2e/specs/scene.spec.ts');
    expect(files).toContain('scripts/seed/data.ts');
    expect(files).toContain('packages/quiz-core/src/attempt/plan.ts');
    expect(files).toContain('tools/mf-config/src/checks.ts');
    expect(files).toContain('apps/models/tests/form/ModelForm.impact.test.tsx');
    expect(files).toContain('apps/api/migrations/20261201000500-chapter-images.cjs');
    expect(files).toContain('apps/shell/rsbuild.config.ts');
    expect(files).toContain('packages/3d-viewer/.storybook/test-runner.ts');
    expect(files).toContain('packages/ui/visual/docker.sh');
    expect(files).toContain('e2e/playwright.config.ts');
  });

  it.each([
    'DEVCR-M2-5: a list row is bounded',
    '(DEVCR r1)',
    'the window (NIT-3)',
    "describe('NITs', () => {",
    'MAJOR-1: past 1 000 users',
    'as the request asks (MINOR 4)',
    '#452 QA D2 at 320 px',
    'a renewed lease (r2-m3)',
    'the speck of QA-455',
    'BLOCKER-1: the upload never ends',
  ])('mutant: %s is found', (line) => {
    expect(labelled('a.ts', `ok\n${line}`)).toEqual([`a.ts:2: ${line}`]);
  });

  it.each([
    'a unit test of the units',
    'MOD-031, AN-062, R80 (ADR 0008, #535)',
    'a major version; a minor change',
    'MIN_ITEMS and MAJOR_VERSION',
    "matches: { r1: 'l1', r2: 'l2' }",
    'AQAB is the public exponent',
  ])('no false hit: %s', (line) => {
    expect(labelled('a.ts', line)).toEqual([]);
  });
});
