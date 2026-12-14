// Switching the colour scheme of a page that is already rendered, for axe in light and dark (#350).
//
// After `page.emulateMedia({ colorScheme })` Playwright's WebKit updates the tokens on :root and every element that
// sets a colour through var(), but a descendant that only inherits `color` keeps the old computed value until the next
// rendering update, and getComputedStyle returns that stale value. axe runs at once and read the light ink (#0e2433)
// on the dark surface (#11222f), 1.01:1 (full-ci run 49307963086; locally 2/2 red, and the same nodes read #e9eff3 a
// second later). Chromium updates synchronously. The real ratios are fine (FIX-350.md), so this is a test-timing
// artefact: switch the scheme, then wait until the media query matches and the computed colours of the page stop
// changing across rendering frames.
import { expect, type Page } from '@playwright/test';

export interface ColorSchemeOptions {
  /** Also make the theme's transitions instant (global.css, prefers-reduced-motion). */
  reducedMotion?: 'reduce' | 'no-preference';
}

/** Emulates `scheme` and resolves once the page's computed colours have settled in it. */
export async function switchColorScheme(
  page: Page,
  scheme: 'light' | 'dark',
  { reducedMotion }: ColorSchemeOptions = {},
): Promise<void> {
  await page.emulateMedia(reducedMotion ? { colorScheme: scheme, reducedMotion } : { colorScheme: scheme });
  let previous = '';
  await expect
    .poll(
      async () => {
        const sample = await page.evaluate(async (wanted) => {
          // Two frames: the rendering update that brings the inherited colours in step runs between them.
          for (let i = 0; i < 2; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
          if (!matchMedia(`(prefers-color-scheme: ${wanted})`).matches) return '';
          return [...document.querySelectorAll('body *')]
            .map((element) => {
              const style = getComputedStyle(element);
              return `${style.color}/${style.backgroundColor}`;
            })
            .join('|');
        }, scheme);
        const settled = sample !== '' && sample === previous;
        previous = sample;
        return settled;
      },
      { message: `colours settled in the ${scheme} scheme`, intervals: [0], timeout: 5_000 },
    )
    .toBe(true);
}
