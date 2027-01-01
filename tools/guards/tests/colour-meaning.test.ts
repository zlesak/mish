// #1002: in the application red means a fault, a result not met and deleting. Faults use the `danger` tokens; the raw
// red of the identity is left to the delete button, the landing page and the scale of the heatmap. The focus ring has
// two colours from @mish/tokens, which the global style sheet and the rings of their own complete with the inner line.
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../../../packages/tokens/src/wcag';
import { tokenValues } from '../../../packages/tokens/generated/tokens';
import { inRepo } from '../src/repo';

const RED =
  /--mish-color-(red|red-strong|on-red|stage-accent|stage-accent-strong)\b|['"]color-(red|on-red|stage-accent)/;
/** Where the raw red may stand, and why. */
const NAMED = [
  'packages/ui/src/primitives/Button/Button.module.css', // deleting
  'apps/shell/src/layout/actions.module.css', // the calls of the landing page
  'packages/ui/src/patterns/LandingArt/LandingArt.module.css', // the landing page's art
  'packages/ui/src/patterns/StageCallout/StageCallout.module.css', // the point of a label on the landing stage
  'packages/ui/src/patterns/StageCallout/StageCallout.stories.tsx',
  'apps/models/src/detail/SelectionHeatmap.module.css', // the scale of a heatmap
];

const sources = globSync('{apps,packages}/*/src/**/*.{css,ts,tsx,svg}', { cwd: inRepo('.') })
  .map((file) => file.replaceAll('\\', '/'))
  .filter((file) => !file.startsWith('packages/tokens/'));
const read = (file: string) => readFileSync(inRepo(file), 'utf8');
const offenders = (pattern: RegExp, allowed: readonly string[] = []) =>
  sources.filter((file) => !allowed.includes(file) && pattern.test(read(file)));

/** Rules (selector and body) of a style sheet, comments left out. */
const rules = (css: string) =>
  [...css.replaceAll(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector!.trim(),
    body: body!,
  }));

describe('the meaning of red', () => {
  it('the raw red stands only in the named places', () => {
    expect(offenders(RED, NAMED)).toEqual([]);
  });

  it('every named place still uses it', () => {
    expect(NAMED.filter((file) => !RED.test(read(file)))).toEqual([]);
  });

  it('no button is red for being the main one', () => {
    expect(offenders(/variant=\{?['"]accent['"]|linkButtonClass\(['"]accent['"]/)).toEqual([]);
  });

  it('mutant: a token of the raw red is found', () => {
    expect(RED.test('a { color: var(--mish-color-red); }')).toBe(true);
    expect(RED.test("const c = tokens['color-red'];")).toBe(true);
    expect(RED.test('a { color: var(--mish-color-danger); }')).toBe(false);
  });
});

describe('the focus ring has two lines', () => {
  const styles = sources.filter((file) => file.endsWith('.css'));

  it('the global style draws the inner line of every ring', () => {
    const global = rules(read('packages/ui/src/global.css')).find((rule) => rule.selector === ':focus-visible');
    expect(global?.body).toContain('box-shadow: var(--mish-shadow-focus);');
  });

  it('the canvas of the viewer has its second line around the outline', () => {
    const css = read('packages/3d-viewer/src/react/ModelViewer.module.css');
    const around = rules(css).find((rule) => rule.selector === '.canvasHost:has(> .canvas:focus-visible)::after');
    expect(around?.body).toContain('border: var(--mish-focus-width) solid var(--mish-color-stage-strong);');
  });

  it('a ring of the stage swaps both of its colours', () => {
    const half = styles.flatMap((file) =>
      rules(read(file))
        .filter(
          ({ selector, body }) =>
            // The scene's canvas paints over its own shadow: its second line is drawn by the box around it.
            selector !== '.canvas:focus-visible' &&
            selector.includes('focus-visible') &&
            /outline(-color)?:[^;]*--mish-color-on-stage/.test(body) &&
            !/box-shadow:[^;]*--mish-shadow-focus-stage/.test(body),
        )
        .map(({ selector }) => `${file}: ${selector}`),
    );
    expect(half).toEqual([]);
  });
});

type Token = keyof (typeof tokenValues)['light'];
const modes = ['light', 'dark'] as const;
const colour = (mode: (typeof modes)[number], name: string) => String(tokenValues[mode][`color-${name}` as Token]);
const ruleOf = (file: string, selector: string) =>
  rules(read(file)).find((rule) => rule.selector.replaceAll(/\s+/g, ' ') === selector)?.body ?? '';
/** The colour token a declaration of the rule uses. */
const used = (body: string, property: string) =>
  new RegExp(`(?<![-\\w])${property}:[^;]*var\\(--mish-color-([a-z-]+)\\)`).exec(body)?.[1] ?? '';

/**
 * Rings the inner line of the global style does not reach (drawn by a box around the focused control, for an active
 * option, or by an element with a shadow of its own), left with one line: the app's own surfaces under each.
 */
const ONE_LINE: Record<string, readonly string[]> = {
  'packages/3d-viewer/src/react/SpecimenPanel.module.css: .option[data-active]': ['surface', 'surface-tint', 'info-bg'],
  'packages/3d-viewer/src/react/SpecimenPanel.module.css: .textureOption:has(:focus-visible)': [
    'surface',
    'surface-tint',
    'info-bg',
  ],
  'packages/3d-viewer/src/react/SpecimenPanel.module.css: .row:focus-visible': ['surface'],
  'apps/quizzes/src/editor/Editor.module.css: .areaOption[data-active]': ['surface', 'surface-tint', 'info-bg'],
  'apps/shell/src/dashboard/Dashboard.module.css: .grid .act a:focus-visible::after': ['surface', 'surface-sunken'],
  'apps/shell/src/profile/ProfilePage.module.css: .segment:has(input:focus-visible)': ['bg', 'surface'],
};

describe('a ring of one line stands on a ground that is given', () => {
  it('every ring the global inner line does not reach has its own, or is listed with its grounds', () => {
    const bare = sources
      .filter((file) => file.endsWith('.css'))
      .flatMap((file) =>
        rules(read(file))
          .filter(
            ({ selector, body }) =>
              /(:has\(.*focus|focus-visible[^,]*::|\[data-active\])/.test(selector) &&
              /outline:[^;]*--mish-color-/.test(body) &&
              !/box-shadow:[^;]*--mish-shadow-focus/.test(body),
          )
          .map(({ selector }) => `${file}: ${selector.replaceAll(/\s+/g, ' ')}`),
      )
      .filter((place) => !(place in ONE_LINE));
    expect(bare).toEqual([]);
  });

  it.each(Object.entries(ONE_LINE))('%s has 3:1 on what is under it', (place, grounds) => {
    const [file, selector] = place.split(': ') as [string, string];
    expect(ruleOf(file, selector)).toContain('--mish-color-focus');
    for (const mode of modes)
      for (const ground of grounds)
        expect(contrastRatio(colour(mode, 'focus'), colour(mode, ground)), `${mode} ${ground}`).toBeGreaterThanOrEqual(
          3,
        );
  });
});

it('the handle of a side panel, half over the scene, has two lines', () => {
  const file = 'packages/remote-kit/src/SidePanelEdge.module.css';
  const line = used(ruleOf(file, '.edge:not([data-quiet]) .handle:focus-visible .bulge'), 'stroke');
  const around = used(ruleOf(file, '.edge:not([data-quiet]) .handle:focus-visible .halo'), 'stroke');
  for (const mode of modes) {
    // Inside, the line on the bulge's fill; towards the scene, one of the two; and the two beside each other.
    expect(contrastRatio(colour(mode, line), colour(mode, 'bg'))).toBeGreaterThanOrEqual(3);
    expect(
      Math.max(...[line, around].map((name) => contrastRatio(colour(mode, name), colour(mode, 'stage')))),
    ).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(colour(mode, line), colour(mode, around))).toBeGreaterThanOrEqual(3);
  }
});

it('the bar of a slow step is seen on the header and on the page', () => {
  const body = ruleOf('apps/shell/src/layout/SlowStep.module.css', '.sign:not(:empty)');
  const line = used(body, 'border-block-start');
  const edge = used(body, 'border-block-end');
  for (const mode of modes)
    for (const [one, other] of [
      [edge, 'stage'],
      [line, 'bg'],
      [line, edge],
    ] as const)
      expect(
        contrastRatio(colour(mode, one), colour(mode, other)),
        `${mode}: ${one} on ${other}`,
      ).toBeGreaterThanOrEqual(3);
});

/** Boxes of bars and lists that scroll, so cut at their edge, and hold controls whose ring lies outside them. */
const SCROLLING: Record<string, readonly string[]> = {
  'packages/ui/src/patterns/SaveBar/SaveBar.module.css': ['.notices', '.check'],
  'apps/chapters/src/editor/content/editor.css': ['.mish-editor-toolbar', '.mish-editor-targets'],
  'apps/quizzes/src/player/Player.module.css': ['.barNumbers', '.numbersScroll', '.fullScroll'],
};

it.each(Object.entries(SCROLLING))('%s leaves room for the focus ring where it cuts', (file, selectors) => {
  for (const selector of selectors) {
    // The first rule of the selector is its base one.
    expect(ruleOf(file, selector), selector).toMatch(/overflow[-a-z]*:/);
    expect(ruleOf(file, selector), selector).toMatch(/padding(-block)?: var\(--mish-space-\d+\)/);
  }
});
