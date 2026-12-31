// The shell and its two remotes on the assembled release: MF-06 resilience, the lazy account
// menu, toasts from a remote in the shell's region (W6 fixture e2e ported to the real apps), fonts under the CSP.
// One h1, unique title and axe on every route: specs/sweep.spec.ts (it replaced the three-route test of W8).
import { expect, test, type Page } from '@playwright/test';
import { reactAriaStyleHashes } from '../../tools/guards/tests/react-aria-styles';
import { apps, recordJs, texts, uiEntriesIn } from '../lib/release';
import { expectSignedIn, useSession } from '../lib/session';

/** Collects CSP violations and page errors from the first byte. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy|Refused to/i.test(message.text())) {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

const h1 = (page: Page) => page.getByRole('heading', { level: 1 });

test(
  'header navigation switches remotes without reloading the shell; focus moves to the new main',
  { tag: ['@shell', '@cross-browser'] },
  async ({ page, context }) => {
    // #246: the main navigation is for signed-in users.
    await useSession(context, 'bart');
    await page.goto('/');
    await expectSignedIn(page, 'bart');
    const marker = await page.evaluate(() => ((window as unknown as { shellLoad: number }).shellLoad = Math.random()));
    const nav = page.getByRole('navigation', { name: texts.shell.nav.label });
    await nav.getByRole('link', { name: texts.shell.nav.models }).click();
    await expect(h1(page)).toHaveText(texts.models.page.title);
    await expect(nav.getByRole('link', { name: texts.shell.nav.models })).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#main-content')).toBeFocused();
    await nav.getByRole('link', { name: texts.shell.nav.chapters }).click();
    await expect(h1(page)).toHaveText(texts.chapters.page.title);
    expect(await page.evaluate(() => (window as unknown as { shellLoad: number }).shellLoad)).toBe(marker);
    await page.goBack();
    await expect(h1(page)).toHaveText(texts.models.page.title);
  },
);

test(
  'MF-06: an unreachable remoteEntry shows the catalog message, the other remote keeps working',
  { tag: ['@shell', '@cross-browser', '@platform'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    await page.route('**/remotes/chapters/remoteEntry.js', (route) => route.abort());
    await page.goto('/chapters');
    await expect(page.getByRole('alert')).toHaveText(texts.shell.remote.failedText, { timeout: 30_000 });
    await expect(h1(page)).toHaveText(texts.shell.remote.failedTitle);
    // #667: the error's heading has the keyboard.
    await expect(h1(page)).toBeFocused();
    await page
      .getByRole('navigation', { name: texts.shell.nav.label })
      .getByRole('link', { name: texts.shell.nav.models })
      .click();
    await expect(h1(page)).toHaveText(texts.models.page.title);
    await expect(page.getByRole('alert')).toHaveCount(0);
  },
);

test(
  'a visitor has no main navigation, only "Přihlásit" that returns to the page (#246); the account menu of a signed-in user loads @mish/ui/menu on first open and works with the keyboard',
  { tag: ['@shell', '@cross-browser'] },
  async ({ page, context }) => {
    const requested = recordJs(page);
    await page.goto('/info');
    const banner = page.getByRole('banner');
    await expect(page.getByRole('navigation', { name: texts.shell.nav.label })).toHaveCount(0);
    await expect(banner.getByRole('button', { name: texts.shell.account.menu })).toHaveCount(0);
    const signIn = banner.getByRole('link', { name: texts.shell.account.signIn });
    await expect(signIn).toHaveAttribute('href', '/sign-in?return=%2Finfo');
    await page.waitForLoadState('networkidle');
    expect(uiEntriesIn(requested).has('menu')).toBe(false);
    await signIn.click();
    // Sign-in returns to the page it started from: on the stack it goes on to Keycloak's login form (e2e/auth.spec.ts
    // signs in); on the local release server there is no Keycloak and the page says the service is unavailable.
    if (process.env['BASE_URL']) {
      await page.waitForURL(/\/auth\/realms\/mish\/protocol\/openid-connect\/auth\?/);
    } else {
      await expect(page).toHaveURL('/sign-in?return=%2Finfo');
      await expect(h1(page)).toHaveText(texts.shell.signIn.title);
      await expect(page.getByRole('alert')).toHaveText(texts.errors.SERVICE_UNAVAILABLE);
    }

    await useSession(context, 'bart');
    const signedIn = await context.newPage();
    await signedIn.goto('/');
    await expectSignedIn(signedIn, 'bart');
    const trigger = signedIn.getByRole('button', { name: /bart/i });
    await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    await trigger.press('Enter');
    const menu = signedIn.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: texts.shell.account.profile })).toBeFocused();
    await signedIn.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(signedIn.getByRole('button', { name: /bart/i })).toBeFocused();
  },
);

// A remote's toast in the shell region is checked by specs/models-delete.spec.ts (the toast after a delete, M2-7: the
// placeholder button that raised a toast here is gone with the real listing).
test(
  'a remote uses the shell-provided @mish/ui entries; remotes carry no @mish/ui code',
  { tag: ['@shell', '@models'] },
  async ({ page }) => {
    const requested = recordJs(page);
    await page.goto('/models');
    // An anonymous visitor: the sign-in notice with its button (+ page template, header, footer), never the menu or
    // a dialog.
    await expect(page.getByRole('button', { name: texts.models.signIn.button })).toBeVisible();
    const entries = uiEntriesIn(requested);
    expect(entries.has('button') && entries.has('notification')).toBe(true);
    for (const absent of ['menu', 'dialog', 'select', 'tabs', 'text-field'])
      expect(entries.has(absent), absent).toBe(false);
    // Remote builds: no @mish/ui and no React Aria code anywhere (consume only, MF-01).
    for (const app of apps.filter((a) => a.role === 'remote')) {
      const withUi = Object.entries(app.chunkMap).filter(([, info]) =>
        info.packages.some((p) => p === '@mish/ui' || p.startsWith('react-aria') || p.startsWith('@react-aria/')),
      );
      expect(withUi, app.name).toEqual([]);
    }
  },
);

test(
  'web fonts are self-hosted and load under the production CSP',
  { tag: ['@shell', '@platform'] },
  async ({ page }) => {
    const errors = watchErrors(page);
    const fonts: string[] = [];
    page.on('request', (request) => {
      if (request.resourceType() === 'font') fonts.push(request.url());
    });
    await page.goto('/');
    await expect(h1(page)).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    // The faces the home page renders (h1 in the display face, body text in the sans face, the sample of a chapter in the
    // reading face) are loaded from the release;
    // the "<family> Fallback" faces are system fonts (local(), src/fonts.css) and not files of the release.
    const loaded = await page.evaluate(() =>
      [...document.fonts]
        .filter((face) => face.status === 'loaded')
        .map((face) => face.family.replaceAll('"', ''))
        .filter((family) => !family.endsWith(' Fallback')),
    );
    expect(new Set(loaded)).toEqual(new Set(['Plus Jakarta Sans', 'Source Sans 3', 'Source Serif 4']));
    expect(fonts.length).toBeGreaterThan(0);
    for (const url of fonts) expect(new URL(url).origin).toBe(new URL(page.url()).origin);
    // The interface fonts are preloaded from the HTML with the build's hashed URLs (rsbuild.config.ts, no layout shift
    // when they arrive): each one is a font request of the page, so the preload was used, not fetched twice.
    const preloaded = await page
      .locator('link[rel="preload"][as="font"]')
      .evaluateAll((links) => links.map((link) => (link as HTMLLinkElement).href));
    expect(preloaded.length).toBe(4);
    for (const url of preloaded) {
      expect(url).toMatch(/\/static\/font\/.+-latin-\d+-normal\.[\da-f]+\.woff2$/);
      expect(fonts.filter((requested) => requested === url)).toHaveLength(1);
    }
    expect(errors).toEqual([]);
  },
);

test(
  'preloads the active remote: remoteEntry of /models is requested before the shell renders',
  { tag: ['@shell', '@platform'] },
  async ({ page }) => {
    const order: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.endsWith('remoteEntry.js') || pathname.includes('/locales') || pathname.endsWith('.json'))
        order.push(pathname);
    });
    await page.goto('/models');
    await expect(h1(page)).toHaveText(texts.models.page.title);
    expect(order[0]).toBe('/remotes/models/remoteEntry.js');
    expect(order).not.toContain('/remotes/chapters/remoteEntry.js');
  },
);

test(
  'the styles React Aria injects are allowed by the CSP hashes (usePress here, usePreventScroll on iOS)',
  { tag: ['@shell', '@platform'] },
  async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/');
    await expect(h1(page)).toBeVisible();
    // usePress already injected its style on this page; usePreventScroll only does on iOS, so inject both texts the way
    // React Aria does and check the browser applied them (a blocked <style> has no sheet).
    const applied = await page.evaluate(
      (texts) => {
        return texts.map((text) => {
          const style = document.createElement('style');
          style.textContent = text;
          document.head.prepend(style);
          return style.sheet !== null && style.sheet.cssRules.length > 0;
        });
      },
      reactAriaStyleHashes().map((s) => s.text),
    );
    expect(applied).toEqual([true, true]);
    expect(errors).toEqual([]);
  },
);

test(
  'with reduced motion a change of the colour mode reaches every element at once',
  { tag: ['@shell', '@cross-browser'] },
  async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto('/info');
    await expect(h1(page)).toBeVisible();
    await page.emulateMedia({ colorScheme: 'dark' });
    // A transition, however short, would leave inherited ink behind its surface for a frame or more.
    expect(
      await page.evaluate(
        () => document.getAnimations().filter((animation) => animation instanceof CSSTransition).length,
      ),
    ).toBe(0);
  },
);
