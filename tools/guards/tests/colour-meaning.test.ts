// #1002: in the application red means a fault, a result not met and deleting. Faults use the `danger` tokens; the raw
// red of the identity is left to the delete button, the landing page and the scale of the heatmap. The focus ring has
// two colours from @mish/tokens, which the global style sheet and the rings of their own complete with the inner line.
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
