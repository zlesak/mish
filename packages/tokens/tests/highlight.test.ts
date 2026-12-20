// #387: the search highlight and the selection heatmap's cell edges, from the token values in both modes. axe cannot
// check a CSS Custom Highlight (::highlight), so the reader's colours are proved here (WCAG 1.4.3, 1.4.11).
import { describe, expect, it } from 'vitest';
import { tokenValues } from '../generated/tokens.ts';
import { contrastRatio, luminance } from '../src/wcag.ts';

const MODES = ['light', 'dark'] as const;
const colour = (mode: (typeof MODES)[number], name: string) => {
  const value = tokenValues[mode][`color-${name}` as keyof (typeof tokenValues)['light']];
  if (typeof value !== 'string') throw new Error(`no colour ${name} in ${mode}`);
  return value;
};

describe.each(MODES)('search highlight in %s mode (#387)', (mode) => {
  const c = (name: string) => colour(mode, name);

  it('text on the current occurrence reaches 4.5:1 (was 2.69 light, 1.68 dark)', () => {
    expect(contrastRatio(c('on-highlight-current'), c('highlight-current'))).toBeGreaterThanOrEqual(4.5);
  });

  it('text on the other occurrences reaches 4.5:1', () => {
    expect(contrastRatio(c('on-highlight'), c('highlight'))).toBeGreaterThanOrEqual(4.5);
  });

  // surface-sunken: an occurrence inside a code block (ContentView).
  it('an occurrence stands out from the page at 3:1 (was 1.05 light, 1.24 dark)', () => {
    for (const page of ['bg', 'surface', 'surface-tint', 'surface-sunken'])
      expect(contrastRatio(c('highlight'), c(page)), page).toBeGreaterThanOrEqual(3);
  });

  it('the current occurrence stands out from the others and from the page at 3:1', () => {
    for (const other of ['highlight', 'bg', 'surface', 'surface-tint', 'surface-sunken'])
      expect(contrastRatio(c('highlight-current'), c(other)), other).toBeGreaterThanOrEqual(3);
  });
});

describe.each(MODES)('selection heatmap cell edges in %s mode (#387)', (mode) => {
  const edge = colour(mode, 'heat-edge');
  const halo = colour(mode, 'heat-halo');
  /** The better of the two lines against a texture colour: one of them always borders the texture. */
  const best = (texture: string) => Math.max(contrastRatio(edge, texture), contrastRatio(halo, texture));

  it('reaches 3:1 on a pure red texture (was ~1.24 with no edge)', () => {
    expect(best('#ff0000')).toBeGreaterThanOrEqual(3);
  });

  it('reaches 3:1 on any opaque texture colour (every luminance from black to white)', () => {
    // Contrast depends on luminance only; 4096 colours across the cube cover it densely, primaries included.
    const hex = (n: number) => n.toString(16).padStart(2, '0');
    let worst = Infinity;
    for (let r = 0; r < 256; r += 17)
      for (let g = 0; g < 256; g += 17)
        for (let b = 0; b < 256; b += 17) worst = Math.min(worst, best(`#${hex(r)}${hex(g)}${hex(b)}`));
    expect(worst).toBeGreaterThanOrEqual(3);
    // Analytically the worst texture sits where both lines are equal: sqrt((Le + .05)(Lh + .05)) − .05.
    const lowest = Math.sqrt((luminance(edge) + 0.05) * (luminance(halo) + 0.05));
    expect((luminance(halo) + 0.05) / lowest).toBeGreaterThanOrEqual(3);
  });
});
