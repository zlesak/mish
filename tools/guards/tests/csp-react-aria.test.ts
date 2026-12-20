// VO-04 / T-B1-02: the page CSP has no 'unsafe-inline'; it allows only the exact <style> texts React Aria injects
// (hashes), computed here from the installed package. A React Aria upgrade that changes a text fails this test; the
// e2e route sweep (zero CSP violations on every route of the release, e2e/specs/sweep.spec.ts) is the second net.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { globSync } from 'node:fs';
import {
  cspHash,
  injectedStyleTexts,
  reactAriaDir,
  reactAriaStyleHashes,
  STYLE_MODULES,
  STYLE_MODULES_NOT_HASHED,
  styleInjectingModules,
  styleSrc,
} from './react-aria-styles';
import { inRepo } from '../src/repo';

describe('CSP style-src and React Aria', () => {
  const styles = reactAriaStyleHashes();

  it('finds the injected styles of usePress and usePreventScroll', () => {
    expect(styles.map((s) => s.module)).toEqual([
      'dist/private/interactions/usePress.mjs',
      'dist/private/overlays/usePreventScroll.mjs',
    ]);
    expect(styles[0]?.text).toContain('[data-react-aria-pressable]');
  });

  it('every module of React Aria that injects CSS is hashed or listed with a reason (scan, not a fixed list)', () => {
    expect(styleInjectingModules()).toEqual(
      [...STYLE_MODULES.map((m) => `react-aria/${m}`), ...Object.keys(STYLE_MODULES_NOT_HASHED)].sort(),
    );
  });

  it('mutant: a new injection in another module after an upgrade is found', () => {
    const extra = 'react-aria/dist/private/interactions/useFocusVisible.mjs';
    const found = styleInjectingModules((file) =>
      file.split(path.sep).join('/').endsWith(extra)
        ? "let s = document.createElement('style'); s.textContent = `a{}`.trim();"
        : readFileSync(file, 'utf8'),
    );
    expect(found).toContain(extra);
  });

  it('@mish/ui does not use the modules that need no allowance', () => {
    const sources = globSync('src/**/*.{ts,tsx}', { cwd: inRepo('packages/ui') }).map((f) =>
      readFileSync(inRepo(`packages/ui/${f}`), 'utf8'),
    );
    expect(sources.filter((text) => /\bTokenField\b/.test(text))).toEqual([]);
  });

  it("style-src is 'self' plus exactly the hashes of those styles, no 'unsafe-inline'", () => {
    expect(styleSrc()).toEqual(["'self'", ...styles.map((s) => s.hash)]);
  });

  it('the comment in the snippet names the installed React Aria version', () => {
    const snippet = readFileSync(inRepo('infra/nginx/snippets/headers-page.conf'), 'utf8');
    expect(snippet).toContain(`react-aria ${reactAriaDir().version}`);
  });

  it('matches the hash Chromium reported for the usePress style', () => {
    expect(styles[0]?.hash).toBe("'sha256-38RhXrc7EdReTKsOm23ZPOCUgniTUUcjky8QOOrQx6o='");
  });

  it('mutant: a changed style text gives another hash, which the CSP does not allow', () => {
    const changed = injectedStyleTexts(
      "const $a = 'data-x';\nstyle.textContent = `\n[${$a}] { touch-action: none; }\n`.trim();",
    );
    expect(changed).toEqual(['[data-x] { touch-action: none; }']);
    expect(styleSrc()).not.toContain(cspHash(changed[0] ?? ''));
  });

  it("mutant: a CSP with 'unsafe-inline' or a missing hash fails", () => {
    const snippet = (styleSrcValue: string) =>
      `add_header Content-Security-Policy "default-src 'self'; style-src ${styleSrcValue}; img-src 'self'" always;`;
    expect(styleSrc(snippet("'self' 'unsafe-inline'"))).not.toEqual(["'self'", ...styles.map((s) => s.hash)]);
    expect(styleSrc(snippet(`'self' ${styles[0]?.hash}`))).not.toEqual(["'self'", ...styles.map((s) => s.hash)]);
  });
});
