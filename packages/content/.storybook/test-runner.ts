// FE-04 / #39 / R34: for every story of the reader axe in the light and the dark mode (0 violations of the WCAG tags,
// so 0 serious/critical) and no horizontal scrolling at 320 CSS px; plus, for every story, no script element, event
// handler attribute or javascript: URL in the rendered content (the XSS corpus story renders all samples).
import { AxeBuilder } from '@axe-core/playwright';
import type { TestRunnerConfig } from '@storybook/test-runner';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
// A lone component in Storybook is not a page.
const PAGE_RULES = ['landmark-one-main', 'page-has-heading-one', 'region'];

const config: TestRunnerConfig = {
  tags: { skip: ['skip-test'] },
  async postVisit(page, context) {
    const problems: string[] = [];

    const injected = await page.evaluate(() => {
      const root = document.querySelector('#storybook-root');
      if (!root) return ['no #storybook-root'];
      const found: string[] = [];
      for (const el of root.querySelectorAll('*')) {
        if (['script', 'iframe', 'object', 'embed', 'svg', 'math', 'style'].includes(el.localName))
          found.push(`<${el.localName}>`);
        for (const attr of Array.from(el.attributes)) {
          if (attr.name.startsWith('on')) found.push(`${attr.name} on <${el.localName}>`);
          if (
            (attr.name === 'href' || attr.name === 'src') &&
            !/^(https?:|mailto:|data:image\/(png|jpeg|webp);|\/|#|[^:]*$)/i.test(attr.value)
          ) {
            found.push(`${attr.name}="${attr.value.slice(0, 40)}"`);
          }
        }
      }
      return found;
    });
    for (const p of injected) problems.push(`[content] ${p}`);

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).disableRules(PAGE_RULES).analyze();
      for (const v of violations) {
        problems.push(
          `[${colorScheme}] ${v.impact} ${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`,
        );
      }
    }

    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 320, height: viewport?.height ?? 720 });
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
