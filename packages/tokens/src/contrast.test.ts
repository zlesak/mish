// FE-09 / #39: WCAG contrast of the token colour pairs in both modes (scripts/contrast.mjs).
import { describe, expect, it } from 'vitest';
import { checkPairs, contrastRatio, loadPairs } from '../scripts/contrast.mjs';
import { tokenValues } from '../generated/tokens.ts';

const pairs = loadPairs();

describe('FE-09 token contrast (WCAG 1.4.3, 1.4.11)', () => {
  it('computes WCAG ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
    expect(contrastRatio('#fff', '#ffffffff')).toBe(1);
    expect(() => contrastRatio('#00000080', '#ffffff')).toThrow(/translucent/);
  });

  it.each(['light', 'dark'] as const)('every declared pair passes in %s mode', (mode) => {
    const failing = checkPairs({ [mode]: tokenValues[mode] }, pairs).filter((r) => !r.ok);
    expect(failing).toEqual([]);
  });

  it('every colour used as text or ring is declared in a pair', () => {
    const textLike = /^color-(ink.*|on-.*|navy.*|steel|success|warning|danger|focus.*|border-strong)$/;
    const declared = new Set(pairs.map((p) => `color-${p.fg}`));
    const missing = Object.keys(tokenValues.light).filter((name) => textLike.test(name) && !declared.has(name));
    expect(missing).toEqual([]);
  });

  it('fails a pair below the minimum (mutant: muted text too light)', () => {
    const mutant = { light: { ...tokenValues.light, 'color-ink-muted': '#8a9aa6' } };
    const failing = checkPairs(mutant, pairs).filter((r) => !r.ok);
    expect(failing.map((r) => `${r.fg}/${r.bg}`)).toContain('ink-muted/surface');
  });
});
