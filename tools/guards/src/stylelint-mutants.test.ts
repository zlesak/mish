// FE-02 / FE-05 mutants for the root stylelint.config.js, checked at real paths of the tree (the files never exist).
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import { inRepo, repoRoot } from './repo';

async function lintCss(relativePath: string, code: string): Promise<string[]> {
  const { results } = await stylelint.lint({ code, codeFilename: inRepo(relativePath), cwd: repoRoot });
  const [result] = results;
  if (!result) throw new Error(`no stylelint result for ${relativePath}`);
  expect(result.parseErrors).toEqual([]);
  return result.warnings.filter((w) => w.severity === 'error').map((w) => w.rule);
}

const component = 'apps/models/src/Card.module.css';

describe('stylelint guards fire on mutants', () => {
  it.each([
    ['FE-02 hex colour', '.card {\n  color: #1a1a1a;\n}\n', 'color-no-hex'],
    ['FE-02 named colour', '.card {\n  color: red;\n}\n', 'color-named'],
    ['FE-02 rgb() colour', '.card {\n  background-color: rgb(0 0 0 / 50%);\n}\n', 'function-disallowed-list'],
    ['FE-02 px length', '.card {\n  padding: 4px;\n}\n', 'unit-disallowed-list'],
    [
      'FE-02 colour keyword not from a token',
      '.card {\n  border-color: canvastext;\n}\n',
      'scale-unlimited/declaration-strict-value',
    ],
    ['FE-05 outline: none', '.card:focus {\n  outline: none;\n}\n', 'declaration-property-value-disallowed-list'],
  ])('%s', async (_name, code, rule) => {
    expect(await lintCss(component, code)).toContain(rule);
  });
});

describe('stylelint guards accept the allowed form (controls)', () => {
  it('values from token custom properties', async () => {
    const code =
      '.card {\n  color: var(--mish-color-text);\n  padding: var(--mish-space-2);\n  outline: var(--mish-focus-ring);\n}\n';
    expect(await lintCss(component, code)).toEqual([]);
  });

  it('raw values inside the token source', async () => {
    const code = ':root {\n  --mish-color-text: #1a1a1a;\n  --mish-space-2: 8px;\n}\n';
    expect(await lintCss('packages/tokens/src/tokens.css', code)).toEqual([]);
  });
});
