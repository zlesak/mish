// @ts-check
// WCAG 2.2 contrast over the generated token values (FE-09, #39): every pair in contrast-pairs.json must reach
// 4.5:1 (text) or 3:1 (large text, non-text: control boundaries, focus ring) in the light and in the dark mode.
// Run: pnpm --filter @mish/tokens contrast (prints a table, exits 1 on a failing pair). tests/contrast.test.ts runs the
// same check in `turbo test`.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { contrastRatio } from '../src/wcag.ts';

export { contrastRatio, luminance, parseHex } from '../src/wcag.ts';

/** @typedef {'text' | 'large-text' | 'non-text'} Kind */
/** @typedef {{ fg: string, bg: string[], kind: Kind, why?: string }} PairDefinition */
/** @typedef {{ mode: string, fg: string, bg: string, kind: Kind, ratio: number, min: number, ok: boolean }} PairResult */

/** @type {Record<Kind, number>} */
export const MINIMUM = { text: 4.5, 'large-text': 3, 'non-text': 3 };

/**
 * @param {Record<string, Record<string, string | number>>} valuesByMode token values per mode (keys like color-ink)
 * @param {PairDefinition[]} pairs
 * @returns {PairResult[]}
 */
export function checkPairs(valuesByMode, pairs) {
  /** @type {PairResult[]} */
  const results = [];
  for (const [mode, values] of Object.entries(valuesByMode)) {
    const colour = (/** @type {string} */ name) => {
      const value = values[`color-${name}`];
      if (typeof value !== 'string') throw new Error(`unknown colour token ${name}`);
      return value;
    };
    for (const pair of pairs) {
      for (const bg of pair.bg) {
        const ratio = contrastRatio(colour(pair.fg), colour(bg));
        const min = MINIMUM[pair.kind];
        results.push({ mode, fg: pair.fg, bg, kind: pair.kind, ratio, min, ok: ratio >= min });
      }
    }
  }
  return results;
}

/** @returns {PairDefinition[]} */
export function loadPairs() {
  const file = fileURLToPath(new URL('../contrast-pairs.json', import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')).pairs;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { tokenValues } = await import('../generated/tokens.ts');
  const results = checkPairs(tokenValues, loadPairs());
  for (const r of results) {
    console.log(
      `${r.ok ? 'ok  ' : 'FAIL'} ${r.mode.padEnd(5)} ${r.fg.padEnd(14)} on ${r.bg.padEnd(14)} ${r.ratio.toFixed(2).padStart(5)}:1 (min ${r.min}, ${r.kind})`,
    );
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`${results.length} pairs, ${failed.length} failing`);
  process.exitCode = failed.length ? 1 : 0;
}
