// Round 2 (DEVCR-V3 W8): failures and navigation paths that must keep the shell usable and accessible.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { remoteList, remotes } from '../../apps/shell/src/remotes';
import { apps, texts } from '../lib/release';
import { expectSignedIn, useSession } from '../lib/session';

const shell = apps.find((a) => a.name === 'shell')!;
/** Shell files that contain @mish/ui/menu (from the release's chunk map). */
const menuFiles = Object.entries(shell.chunkMap)
  .filter(([, info]) => info.uiEntries.includes('menu'))
  .map(([file]) => `/${file}`);

test(
  'MAJOR 1: a failed load of the account menu keeps the shell usable and tells the user',
  { tag: ['@shell'] },
  async ({ page, context }) => {
    expect(menuFiles.length).toBeGreaterThan(0);
    await useSession(context, 'bart'); // #246: a visitor has "Přihlásit", not the menu
    for (const file of menuFiles) await page.route(`**${file}`, (route) => route.abort());
    await page.goto('/');
    await expectSignedIn(page, 'bart');
    const trigger = page.getByRole('button', { name: /bart/i });
    await trigger.click();
    await expect(page.getByRole('region', { name: texts.shell.toast.region })).toContainText(
      texts.shell.account.menuFailed,
    );
    // The shell is still there and usable.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.home.title);
    await expect(page.getByRole('navigation', { name: texts.shell.nav.label })).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeVisible();
    // The trigger stays and pressing it again does not break anything (Module Federation caches the failed load, so the
    // message asks for a reload).
    await trigger.click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.home.title);
    // Navigation still works.
    await page
      .getByRole('navigation', { name: texts.shell.nav.label })
      .getByRole('link', { name: texts.shell.nav.models })
      .click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.models.page.title);
  },
);

for (const name of remoteList) {
  test(
    `MAJOR 2: an unknown path under /${name} is the shell's 404 page with header, footer, one h1 and title`,
    { tag: ['@shell'] },
    async ({ page }) => {
      // Two segments: one would be a well-formed id of the remote's detail route (M2-7/M2-8).
      await page.goto(`${remotes[name].basePath}/does-not-exist/more`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.notFound.title);
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page).toHaveTitle(`${texts.shell.app.name} – ${texts.shell.notFound.title}`);
      await expect(page.getByRole('banner')).toBeVisible();
      await expect(page.getByRole('contentinfo')).toBeVisible();
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
    },
  );
}

test(
  'MINOR 6: a footer link to /info#contact lands on that section and focuses it',
  { tag: ['@shell'] },
  async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 400 });
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.home.title);
    await page.getByRole('contentinfo').getByRole('link', { name: texts.shell.info.contact }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.info.title);
    await expect(page.locator('#contact')).toBeFocused();
    // At the top of the window, below the space a section keeps above itself (Contents.module.css).
    const { top, gap } = await page.evaluate(() => {
      const section = document.getElementById('contact')!;
      return {
        top: section.getBoundingClientRect().top,
        gap: parseFloat(getComputedStyle(section).scrollMarginBlockStart),
      };
    });
    expect(gap).toBeLessThanOrEqual(24);
    expect(Math.abs(top - gap)).toBeLessThan(2);
  },
);

test(
  'NIT 11: focus moves to the new main after a react-router Link navigation, not only after <a> clicks',
  { tag: ['@shell'] },
  async ({ page }) => {
    await page.goto('/does-not-exist');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.notFound.title);
    // The 404 page links home with react-router's Link, which handles the click itself (defaultPrevented).
    await page.getByRole('main').getByRole('link', { name: texts.shell.notFound.home }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.shell.home.title);
    await expect(page.locator('#main-content')).toBeFocused();
  },
);
