// W13 shell screens on the assembled release (PLAN-DETAIL W13 Done): the mode survives a reload, the cookie notice
// goes away for good after "Rozumím", an unknown URL is the 404 in the layout (signed in: on the stack), axe has no
// serious/critical violation on the new routes in both modes and at 320 px, titles and h1 are unique, the mobile menu,
// the pre-rendered landing (and that it never reaches assistive technology on another path), and the per-route
// budgets of the new routes (MF-05).
// The route sweep (sweep.spec.ts) already checks h1, title, axe and CSP on every listed route in the default view;
// this spec keeps the W13 scenarios and the dark / 320 px axe pass of the new routes.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { checkRouteBudget } from '@mish/mf-config/checks';
import { passwordOf } from '../lib/keycloak';
import { measure, recordJs, texts, uiEntriesIn } from '../lib/release';
import { expectSignedIn, phoneMenuButton, useSession } from '../lib/session';

const shell = texts.shell;
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const stack = !!process.env['BASE_URL'];

/** New and changed routes of the shell. On the local release server /profile is the "sign-in unavailable" page. */
const routes = [
  { path: '/', h1: shell.home.title },
  { path: '/info', h1: texts.info.title },
  { path: '/does-not-exist', h1: shell.notFound.title },
  ...(stack ? [] : [{ path: '/profile', h1: shell.signIn.title }]),
];

async function axe(page: Page, where: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${where}: ${v.id} (${v.impact})`);
}

test('the mode chosen in the header survives a reload (#61)', async ({ page }) => {
  await page.goto('/info');
  await page.getByRole('button', { name: shell.header.dark }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  // Before the app renders: page-init.js applied the remembered mode.
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: shell.header.dark })).toHaveAttribute('aria-pressed', 'true');
  const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.getByRole('button', { name: shell.header.dark }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: shell.header.dark })).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe(background);
});

test('the cookie notice disappears after "Rozumím" and does not come back (#68)', async ({ page }) => {
  await page.goto('/');
  const notice = page.getByRole('region', { name: shell.cookies.label });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole('link', { name: shell.cookies.more })).toHaveAttribute('href', '/info#cookies');
  await notice.getByRole('button', { name: shell.cookies.ok }).click();
  await expect(notice).toHaveCount(0);
  // #661: the keyboard goes on in the content.
  await expect(page.locator('#main-content')).toBeFocused();
  await page.reload();
  await expect(h1(page)).toHaveText(shell.home.title);
  await expect(page.getByRole('region', { name: shell.cookies.label })).toHaveCount(0);
  await page.goto('/models');
  await expect(page.getByRole('region', { name: shell.cookies.label })).toHaveCount(0);
});

test('axe: no serious or critical violation on the new routes, light and dark, 1280 and 320 px; titles and h1 unique', async ({
  page,
}) => {
  const severe: string[] = [];
  const titles = new Map<string, string>();
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      for (const route of routes) {
        await page.goto(route.path);
        await expect(h1(page)).toHaveText(route.h1);
        await expect(h1(page)).toHaveCount(1);
        titles.set(route.path, await page.title());
        severe.push(...(await axe(page, `${route.path} ${colorScheme} ${width}px`)));
        if (width === 320) {
          // Reflow (WCAG 1.4.10): no horizontal scrolling at 320 px.
          expect(await page.evaluate(() => document.documentElement.scrollWidth), route.path).toBeLessThanOrEqual(320);
        }
      }
    }
  }
  expect(severe).toEqual([]);
  expect(new Set(titles.values()).size).toBe(routes.length);
  for (const [, title] of titles) expect(title).toMatch(/^MISH – /);
});

test(
  'phone menu: at 320 px navigation and account are a sheet behind one button (#61, #655)',
  { tag: ['@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart'); // #246: the navigation is for signed-in users
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/info');
    await expectSignedIn(page, 'bart');
    const menu = phoneMenuButton(page);
    const nav = page.getByRole('navigation', { name: shell.nav.label });
    await expect(menu).toHaveAccessibleName(shell.nav.menuLabel);
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(nav).toBeHidden();
    await menu.click();
    const sheet = page.getByRole('dialog', { name: /bart/i });
    await expect(sheet.getByRole('navigation', { name: shell.nav.label }).getByRole('link')).toHaveCount(5);
    for (const item of [shell.account.profile, shell.account.myResults, shell.header.docs])
      await expect(sheet.getByRole('link', { name: item })).toBeVisible();
    for (const item of [shell.account.tour, shell.header.dark, shell.account.signOut])
      await expect(sheet.getByRole('button', { name: item, exact: true })).toBeVisible();
    // Checked once the sheet has arrived: while it fades in, its colours are not yet its own.
    await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
    expect(await axe(page, 'open phone menu')).toEqual([]);
    // Modal: the keyboard stays inside, the page does not scroll, Escape gives the focus back to the button.
    for (let press = 0; press < 14; press += 1) await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null)).toBe(true);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe('hidden');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(menu).toBeFocused();
    // A tap beside it closes it too.
    await menu.click();
    await page.mouse.click(160, 20);
    await expect(sheet).toHaveCount(0);
    // Choosing a page goes there and closes it; the button then names the module.
    await menu.click();
    await sheet.getByRole('link', { name: shell.nav.models }).click();
    await expect(h1(page)).toHaveText(texts.models.page.title);
    await expect(sheet).toHaveCount(0);
    await expect(menu).toHaveText(shell.nav.models);
    // Wide: no menu button, navigation in the header row.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(menu).toBeHidden();
    await expect(nav).toBeVisible();
  },
);

test('the header has one row from 320 px up, for a visitor and for a signed-in user (#655)', async ({
  page,
  context,
}) => {
  const oneRow = async (who: string) => {
    // 368 px: where the narrowest phones' tighter row ends.
    for (const width of [320, 367, 368, 390, 640, 768, 1024, 1104, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const header = await page.getByRole('banner').boundingBox();
      expect(header?.height, `${who} at ${width}px`).toBeLessThanOrEqual(61);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        `${who} at ${width}px`,
      ).toBeLessThanOrEqual(width);
    }
  };
  await page.goto('/info');
  await expect(h1(page)).toHaveText(texts.info.title);
  await expect(phoneMenuButton(page)).toHaveCount(0);
  await oneRow('visitor');
  if (!stack) return;
  await useSession(context, 'alice');
  await page.goto('/info');
  await page.setViewportSize({ width: 1280, height: 800 });
  await expectSignedIn(page, 'alice');
  await oneRow('teacher');
  // #1060: with Skupiny a teacher's row needs 62rem; a student, with one item less, has it from 40rem.
  const button = phoneMenuButton(page);
  await page.setViewportSize({ width: 800, height: 800 });
  await expect(button).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(button).toBeHidden();
  await context.clearCookies();
  await useSession(context, 'bart');
  await page.goto('/info');
  await expectSignedIn(page, 'bart');
  await page.setViewportSize({ width: 800, height: 800 });
  await expect(button).toBeHidden();
});

/** Scrolls down past `to` and back up to it, as a reader does: the header of a narrow window is in sight again. */
async function scrollBackTo(page: Page, to: number) {
  for (const y of [to + 300, to]) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await page.waitForFunction((top) => Math.round(window.scrollY) === top, y);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  }
}

const scrolled = (page: Page) => page.evaluate(() => Math.round(window.scrollY));
const headerTop = (page: Page) =>
  page.evaluate(() => Math.round(document.querySelector('header')!.getBoundingClientRect().top));
const offset = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--mish-header-offset').trim());

test(
  'narrow window: the header leaves and comes back, and walking it with the keyboard does not scroll the page (#655)',
  { tag: ['@cross-browser'] },
  async ({ page, browserName }) => {
    // Safari's Tab leaves links out unless Option is held.
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto('/info');
    await expect(h1(page)).toHaveText(texts.info.title);
    await scrollBackTo(page, 900);
    await expect.poll(() => headerTop(page)).toBe(0);
    const header = page.getByRole('banner');
    const height = `${(await header.boundingBox())!.height}px`;
    expect(await offset(page)).toBe(height);
    // Anchors of the page land below the header.
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingTop)).toBe(height);

    await page.evaluate(() => document.querySelector<HTMLElement>('header a')!.focus({ preventScroll: true }));
    const controls = await header.locator('a:visible, button:visible').count();
    for (let press = 1; press < controls; press += 1) {
      await page.keyboard.press(tab);
      expect(await scrolled(page), `after Tab ${press}`).toBe(900);
    }
    // While it holds the keyboard it stays, and so does what sticks under it.
    await page.mouse.wheel(0, 200);
    await expect.poll(() => scrolled(page)).toBeGreaterThan(900);
    await expect.poll(() => headerTop(page)).toBe(0);
    expect(await offset(page)).toBe(height);
    // Without it, it leaves on the way down.
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await expect.poll(() => headerTop(page)).toBeLessThan(0);
    expect(await offset(page)).toBe('');

    // In a low window it scrolls away with the page and takes nothing from it.
    await page.setViewportSize({ width: 390, height: 400 });
    await scrollBackTo(page, 900);
    await expect.poll(() => headerTop(page)).toBe(-900);
    expect(await offset(page)).toBe('');
  },
);

test(
  'phone menu: opening the sheet leaves the page where it was; a toast and the sheet do not cover each other (#655)',
  { tag: ['@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto('/info');
    await expectSignedIn(page, 'bart');
    await scrollBackTo(page, 900);
    // Once it has slid back in: a click on a header still on its way would make the test scroll to it.
    await expect.poll(() => headerTop(page)).toBe(0);
    const menu = phoneMenuButton(page);
    await menu.click();
    const sheet = page.getByRole('dialog', { name: /bart/i });
    await expect(sheet).toBeVisible();
    expect(await scrolled(page)).toBe(900);
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    expect(await scrolled(page)).toBe(900);
    // A failed sign-out says so in a toast.
    await page.route(/openid-configuration|\/protocol\/openid-connect\/(logout|revoke|token)/, (route) =>
      route.abort(),
    );
    await menu.click();
    await sheet.getByRole('button', { name: shell.account.signOut }).click();
    const toast = page.getByRole('alertdialog', { name: shell.account.signOutFailed });
    await expect(toast).toBeVisible();
    await menu.click();
    await expect(sheet).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
    for (const item of await sheet.locator('a, button').all()) {
      await item.scrollIntoViewIfNeeded();
      await item.click({ trial: true });
    }
    const top = (await page.locator('[role="dialog"]').boundingBox())!.y;
    const box = (await toast.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(top);
  },
);

test(
  'phone menu: when the sheet cannot be loaded, the button opens the navigation in the header (#655)',
  { tag: ['@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/info');
    await expectSignedIn(page, 'bart');
    await page.waitForLoadState('networkidle');
    await page.route('**/static/js/**', (route) => route.abort());
    const menu = phoneMenuButton(page);
    await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    const nav = page.getByRole('navigation', { name: shell.nav.label });
    await expect(nav.getByRole('link', { name: shell.nav.models })).toBeVisible();
    await expect(page.getByRole('banner').getByRole('link', { name: shell.header.docs })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toBeFocused();
  },
);

test('pre-rendered landing (VO-06): "/" has its content without the scripts of the app; another path never exposes it', async ({
  page,
}) => {
  await page.route('**/static/js/**', (route) => route.abort());
  await page.goto('/');
  await expect(h1(page)).toHaveText(shell.home.title);
  // #254: a visitor's calls to action lead to sign-in (the prerendered markup is the visitor's); "Začít studovat" ends on the overview.
  await expect(page.getByRole('link', { name: texts.landing.start }).first()).toHaveAttribute('href', '/sign-in');
  await expect(page.getByRole('link', { name: texts.landing.tryIt })).toHaveAttribute('href', '#chapter');
  await expect(page.getByRole('contentinfo')).toBeVisible();
  for (const other of ['/info', '/models', '/does-not-exist']) {
    await page.goto(other);
    // The app never comes: page-init.js says so in place of the landing markup (#647).
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('heading')).toHaveText('Stránku se nepodařilo načíst.');
    await expect(page.getByRole('button', { name: 'Obnovit stránku' })).toBeVisible();
    await expect(page.getByRole('link')).toHaveCount(0);
    const tree = await page.locator('body').ariaSnapshot();
    expect(tree, other).not.toContain(shell.home.title);
  }
});

test('with JavaScript the app replaces the landing markup on another path (no landing text left)', async ({ page }) => {
  await page.goto('/info');
  await expect(h1(page)).toHaveText(texts.info.title);
  await expect(page.locator('[data-prerendered]')).toHaveCount(0);
  expect(await page.locator('body').ariaSnapshot()).not.toContain(texts.landing.lead.slice(0, 40));
});

// DEVCR-V5 MAJOR 1: TTFB and FCP of a remote route went to /unmatched because they arrive before the remote renders.
test('RUM: every event of a remote route carries its template; only a real 404 is /unmatched', async ({ page }) => {
  await page.addInitScript(() => {
    const sent: string[] = [];
    (window as unknown as { __beacons: string[] }).__beacons = sent;
    navigator.sendBeacon = (_url: string | URL, body?: BodyInit | null) => {
      void (body as Blob).text().then((text) => sent.push(text));
      return true;
    };
  });
  const beacons = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await page.waitForTimeout(200); // Blob.text() of the last beacon
    return (await page.evaluate(() => (window as unknown as { __beacons: string[] }).__beacons)).map(
      (text) => JSON.parse(text) as { route: string; remote?: string; events: { name: string }[] },
    );
  };
  for (const [path, route, remote] of [
    // A remote's real route (M2-7: /models/sample is no sample any more, only an id).
    ['/models', '/models', 'models'],
    ['/chapters', '/chapters', 'chapters'],
    ['/does-not-exist', '/unmatched', 'shell'],
  ] as const) {
    await page.goto(path);
    await expect(h1(page)).toHaveCount(1);
    // RUM starts after release.json; the first vitals (TTFB, FCP) are queued by then.
    await expect.poll(async () => page.evaluate(() => performance.getEntriesByType('paint').length)).toBeGreaterThan(0);
    await page.waitForLoadState('networkidle');
    const sent = await beacons();
    const names = sent.flatMap((b) => b.events.map((e) => e.name));
    expect(names, path).toContain('TTFB');
    expect(
      sent.map((b) => `${b.route} ${b.remote ?? ''}`),
      path,
    ).toEqual(sent.map(() => `${route} ${remote}`));
  }
});

test('without JavaScript: the landing names itself, every path says JavaScript is needed', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page).toHaveTitle(`${shell.app.name} – ${shell.home.title}`);
  expect(await page.locator('meta[name="description"]').getAttribute('content')).toBe(texts.landing.description);
  // Chromium's script-disabled emulation keeps parsing <noscript> as text, so the notice is checked in the markup.
  for (const path of ['/', '/info']) {
    const html = await (await context.request.get(path)).text();
    expect(html, path).toContain(`<noscript><p>${shell.noscript}</p></noscript>`);
  }
  await context.close();
});

test('index.html: only same-origin scripts and styles, no inline code (CSP script-src and style-src)', async ({
  request,
}) => {
  const html = await (await request.get('/')).text();
  expect(html).not.toMatch(/<script(?![^>]*\bsrc="\/)[^>]*>/);
  expect(html).not.toMatch(/<style\b|\sstyle="|\son[a-z]+="/i);
  for (const [, href] of html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)) expect(href).toMatch(/^\/[^/]/);
});

test('error pages: 404 in the layout with a way back (#64)', async ({ page }) => {
  await page.goto('/models/a/b/c');
  await expect(h1(page)).toHaveText(shell.notFound.title);
  await expect(page.getByRole('banner')).toBeVisible();
  await expect(page.getByRole('contentinfo')).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: shell.notFound.chapters })).toHaveAttribute(
    'href',
    '/chapters',
  );
});

// PLAN-DETAIL W13 Done: an unknown URL shows a signed-in user the 404 in the layout. Needs Keycloak (the stack).
test(
  'signed in (alice): an unknown URL is the 404 in the layout, the profile is the name and sign-out (#62)',
  { tag: ['@stack', '@shell'] },
  async ({ page }) => {
    test.skip(!stack, 'needs the compose stack (BASE_URL) with Keycloak');
    const password = passwordOf('alice');
    await page.goto('/profile');
    await page.waitForURL(/\/auth\/realms\/mish\/protocol\/openid-connect\/auth/);
    await page.locator('#username').fill('alice');
    await page.locator('#password').fill(password);
    await page.locator('#kc-login').click();
    await expect(h1(page)).toHaveText(texts.profile.title);
    // The profile is the user's name and "Odhlásit se": no roles, no link to Keycloak's account console.
    await expect(page.locator('dd').first()).toContainText(/alice/i);
    await expect(page.getByRole('button', { name: texts.profile.signOut })).toBeVisible();
    await expect(page.getByText('MISH-ucitele', { exact: false })).toHaveCount(0);
    await expect(page.locator('main a[href*="/realms/mish/account"]')).toHaveCount(0);
    await expect(page.locator('header a[href="/info#help"]')).toHaveCount(0);
    await page.goto('/profile');
    await expect(h1(page)).toHaveText(texts.profile.title);
    await page.getByRole('link', { name: shell.app.name }).click();
    await expect(page).toHaveURL(/\/$/); // #246: the word mark always leads to the home page, the overview is "Přehled"
    await page.goto('/this-does-not-exist');
    await expect(h1(page)).toHaveText(shell.notFound.title);
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeVisible();
    await expect(page.getByRole('button', { name: /alice|Alice/ })).toBeVisible();
    expect(await axe(page, '404 signed in')).toEqual([]);
  },
);

// MF-05 for the routes W13 adds (apps/shell/e2e/budgets.spec.ts measures /, /info, the 404 and the remotes).
for (const route of [
  { path: '/sign-in', h1: shell.signIn.title },
  { path: '/profile', h1: shell.signIn.title },
]) {
  test(`route ${route.path} stays within the nfr.md budgets`, async ({ page }) => {
    test.skip(stack, 'measured on the local release server (no sign-in redirect)');
    const requested = recordJs(page);
    await page.goto(route.path);
    await expect(h1(page)).toHaveText(route.h1);
    await page.waitForLoadState('networkidle');
    const result = checkRouteBudget(route.path, measure(requested));
    const kB = (n: number) => (n / 1000).toFixed(1);
    console.log(
      `${route.path}: total ${kB(result.totals.total)} kB = shell ${kB(result.totals.shell)} + shared ${kB(result.totals.shared)}`,
    );
    expect(uiEntriesIn(requested).has('menu'), 'menu downloaded on first load').toBe(false);
    expect(result.violations).toEqual([]);
  });
}

// #875: on a phone the footer is below the fold, so it does not move in sight when a list arrives.
test(
  'an empty list on a phone does not move the footer in sight (390×844)',
  { tag: ['@platform', '@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'alice');
    await page.addInitScript(() => {
      const shifts = ((window as Window & { shifts?: number[] }).shifts = [] as number[]);
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[])
          if (!entry.hadRecentInput) shifts.push(entry.value);
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.route('**/api/quizzes?**', async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { elements: unknown[]; total: number };
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.fulfill({ response, json: { ...body, elements: [], total: 0 } });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/quizzes');
    await expect(page.locator('[data-loading]')).toHaveCount(0);
    await expect(page.getByRole('contentinfo')).not.toBeInViewport();
    const shift = await page.evaluate(() =>
      (window as Window & { shifts?: number[] }).shifts!.reduce((a, b) => a + b, 0),
    );
    expect(shift).toBeLessThan(0.1);
  },
);
