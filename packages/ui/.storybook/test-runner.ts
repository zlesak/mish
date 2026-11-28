// FE-04 / #39: axe on every story in the light and the dark mode (prefers-color-scheme emulated, i.e. the same
// path as a user's system setting), plus WCAG 1.4.10 reflow: no horizontal scrolling at 320 CSS px.
// Fails on any violation (the #39 bar is no `serious`/`critical`; lower impacts fail too, so they cannot pile up).
// Page-level rules (one main, one h1, everything in landmarks) apply only to page stories; a lone component in
// Storybook is not a page.
import { AxeBuilder } from '@axe-core/playwright';
import type { TestRunnerConfig } from '@storybook/test-runner';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const PAGE_RULES = ['landmark-one-main', 'page-has-heading-one', 'region'];
const isPageStory = (title: string) => title.startsWith('Patterns/Page');

const config: TestRunnerConfig = {
  tags: { skip: ['skip-test'] },
  async postVisit(page, context) {
    const problems: string[] = [];
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const axe = new AxeBuilder({ page }).withTags(WCAG_TAGS);
      if (!isPageStory(context.title)) axe.disableRules(PAGE_RULES);
      const { violations } = await axe.analyze();
      for (const v of violations) {
        problems.push(
          `[${colorScheme}] ${v.impact} ${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`,
        );
      }
    }

    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 320, height: viewport?.height ?? 720 });
    // Let popovers and container queries settle after the resize (two frames).
    const overflow = await page.evaluate(
      () =>
        new Promise<number>((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              resolve(document.documentElement.scrollWidth - document.documentElement.clientWidth),
            ),
          ),
        ),
    );
    if (overflow > 0) problems.push(`[320px] horizontal overflow of ${overflow}px (WCAG 1.4.10)`);
    if (viewport) await page.setViewportSize(viewport);

    if (problems.length) throw new Error(`${context.id}:\n${problems.join('\n')}`);
  },
};

export default config;
