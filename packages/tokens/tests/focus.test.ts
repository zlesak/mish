// The focus ring has two colours, an inner and an outer line (WCAG 1.4.11): whatever it lies on – a page of either
// mode, a tinted surface, a navy bar, the scene, the red call to action or a picture – one of the two has 3:1 against
// it, and the two have it against each other. Red is kept for faults, results not met and deleting.
import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../src/wcag.ts';
import { tokenValues } from '../generated/tokens.ts';

const modes = ['light', 'dark'] as const;
type Mode = (typeof modes)[number];

/** [outer line, inner line] of the ring of a page and of the ring on the stage. */
const rings = (mode: Mode) => ({
  page: [tokenValues[mode]['color-focus'], tokenValues[mode]['color-focus-halo']] as const,
  stage: [tokenValues[mode]['color-on-stage'], tokenValues[mode]['color-stage-strong']] as const,
});

const opaque = /^#[0-9a-f]{6}$/i;
const hex = (n: number) => n.toString(16).padStart(2, '0');
/** Every opaque colour token of both modes, and a grid over RGB for pictures and textures. */
const grounds = [
  ...new Set([
    ...modes.flatMap((mode) =>
      Object.entries(tokenValues[mode]).flatMap(([name, value]) =>
        name.startsWith('color-') && typeof value === 'string' && opaque.test(value) ? [value] : [],
      ),
    ),
    ...Array.from(
      { length: 16 ** 3 },
      (_, i) => `#${hex((i >> 8) * 17)}${hex(((i >> 4) & 15) * 17)}${hex((i & 15) * 17)}`,
    ),
  ]),
];

const worst = (ring: readonly [string, string]) =>
  Math.min(...grounds.map((ground) => Math.max(contrastRatio(ring[0], ground), contrastRatio(ring[1], ground))));

describe.each(modes)('focus ring in %s mode', (mode) => {
  it.each(['page', 'stage'] as const)('the %s ring has 3:1 on every ground by one of its two lines', (where) => {
    const ring = rings(mode)[where];
    expect(worst(ring)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(ring[0], ring[1])).toBeGreaterThanOrEqual(3);
  });

  it('is not red', () => {
    const reds = [tokenValues[mode]['color-red'], tokenValues[mode]['color-red-strong']];
    for (const line of Object.values(rings(mode)).flat()) expect(reds).not.toContain(line);
  });
});

it('one red line would not do on the navy stage (the check sees it)', () => {
  expect(worst([tokenValues.light['color-red'], tokenValues.light['color-red']])).toBeLessThan(3);
});

it('the shapes of the inner line use the ring colours', () => {
  const { light } = tokenValues;
  expect(light['shadow-focus']).toContain('var(--mish-color-focus-halo)');
  expect(light['shadow-focus-inset']).toMatch(/^inset .*var\(--mish-color-focus-halo\)/);
  expect(light['shadow-focus-stage']).toContain('var(--mish-color-stage-strong)');
});
