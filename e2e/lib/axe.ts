// axe for pages Playwright has looked at by role or name.
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

/**
 * An axe check of the page as it stands. Firefox 159 crashes the page ("Page crashed") when two JavaScript worlds read
 * `ariaLabelledByElements` of the same element: Playwright reads it in a world of its own (getByRole with a name, the
 * picture of the page a waiting expect takes), axe in the page's. Without the property there axe reads the attribute
 * `aria-labelledby`, which finds the same: the app never sets the property itself.
 * It can go, and the callers can build AxeBuilder themselves, once Playwright's Firefox counts 1 here without a crash:
 * `<section id=s aria-labelledby=h><h2 id=h>Name</h2></section>`, `getByRole('region', { name: 'Name' }).count()`, then
 * `page.evaluate(() => document.getElementById('s').ariaLabelledByElements.length)`.
 */
export async function axeOn(page: Page): Promise<AxeBuilder> {
  if (page.context().browser()?.browserType().name() === 'firefox')
    await page.evaluate(() => void Reflect.deleteProperty(Element.prototype, 'ariaLabelledByElements'));
  return new AxeBuilder({ page });
}
