// FE-09: the committed generated/ files are exactly what Style Dictionary produces from src/*.json.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTokens } from '../scripts/build.mjs';

const generated = path.resolve(import.meta.dirname, '../generated');
let tmp = '';
let fresh: Record<string, string> = {};

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'mish-tokens-'));
  fresh = await buildTokens(tmp);
});
afterAll(() => rm(tmp, { recursive: true, force: true }));

describe('FE-09 generated tokens match the definition', () => {
  it('builds exactly the committed set of files', () => {
    expect(Object.keys(fresh).sort()).toEqual(['TOKENS.md', 'tokens.css', 'tokens.ts']);
  });

  it.each(['tokens.css', 'tokens.ts', 'TOKENS.md'])(
    'generated/%s is up to date (run `pnpm --filter @mish/tokens generate`)',
    async (name) => {
      expect(await readFile(path.join(generated, name), 'utf8')).toBe(fresh[name]);
    },
  );

  it('emits dark values and keeps references as var()', async () => {
    const css = await readFile(path.join(generated, 'tokens.css'), 'utf8');
    expect(css).toContain('--mish-color-focus: var(--mish-color-red);');
    expect(css).toMatch(/:root\[data-theme='dark'\] \{[^}]*--mish-color-ink: #e9eff3;/);
    expect(css).toMatch(/@media screen and \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme='light'\]\)/);
  });

  it('#770 the dark mode is for a screen only, and paper keeps the surfaces with a colour', async () => {
    const css = await readFile(path.join(generated, 'tokens.css'), 'utf8');
    // Neither way into the dark mode stands outside a `screen` query.
    expect(css).toMatch(/@media screen \{\s*:root\[data-theme='dark'\] \{/);
    expect(css.match(/color-scheme: dark;/g)).toHaveLength(2);
    expect(css).toMatch(/@media print \{\s*:root \{[^}]*\sprint-color-adjust: exact;/);
  });
});
