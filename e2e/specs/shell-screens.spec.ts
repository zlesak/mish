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
import { useSession } from '../lib/session';
import { settle } from '../lib/routes';

const shell = texts.shell;
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const stack = !!process.env['BASE_URL'];

/** New and changed routes of the shell. On the local release server /profil is the "sign-in unavailable" page. */
const routes = [
  { path: '/', h1: shell.home.title },
  { path: '/informace', h1: shell.info.title },
  { path: '/neexistuje', h1: shell.notFound.title },
  ...(stack ? [] : [{ path: '/profil', h1: shell.signIn.title }]),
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
  await page.goto('/informace');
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
  await expect(notice.getByRole('link', { name: shell.cookies.more })).toHaveAttribute('href', '/informace#cookies');
  await notice.getByRole('button', { name: shell.cookies.ok }).click();
  await expect(notice).toHaveCount(0);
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

test('mobile menu: at 320 px navigation and account are behind "Menu" with aria-expanded (#61)', async ({
  page,
  context,
}) => {
  await useSession(context, 'bart'); // #246: the navigation is for signed-in users
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/informace');
  await settle(page); // the account button is inside the closed panel at 320 px
  const menu = page.getByRole('button', { name: shell.nav.menuLabel });
  const nav = page.getByRole('navigation', { name: shell.nav.label });
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(nav).toBeHidden();
  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('link', { name: shell.nav.models })).toBeVisible();
  const banner = page.getByRole('banner');
  await expect(banner.getByRole('link', { name: shell.header.docs })).toBeVisible();
  await expect(banner.getByRole('button', { name: shell.header.dark })).toBeVisible();
  const severe = await axe(page, 'open mobile menu');
  expect(severe).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(menu).toBeFocused();
  // Wide: no menu button, navigation in the header row.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(menu).toBeHidden();
  await expect(nav).toBeVisible();
});

test('pre-rendered landing (VO-06): "/" has its content without JavaScript; another path never exposes it', async ({
  page,
}) => {
  await page.route('**/static/js/**', (route) => route.abort());
  await page.goto('/');
  await expect(h1(page)).toHaveText(shell.home.title);
  // #254: a visitor's calls to action lead to sign-in (the prerendered markup is the visitor's); "Začít studovat" ends on the overview.
  await expect(page.getByRole('link', { name: shell.landing.start })).toHaveAttribute('href', '/prihlaseni');
  await expect(page.getByRole('link', { name: shell.landing.models })).toHaveAttribute(
    'href',
    '/prihlaseni?navrat=%2Fmodels',
  );
  await expect(page.getByRole('contentinfo')).toBeVisible();
  for (const other of ['/informace', '/models', '/neexistuje']) {
    await page.goto(other);
    // display: none, so it is not in the accessibility tree either (not only visually hidden).
    await expect(page.getByRole('heading')).toHaveCount(0);
    await expect(page.getByRole('link')).toHaveCount(0);
    const tree = await page.locator('body').ariaSnapshot();
    expect(tree, other).not.toContain(shell.home.title);
  }
});

test('with JavaScript the app replaces the landing markup on another path (no landing text left)', async ({ page }) => {
  await page.goto('/informace');
  await expect(h1(page)).toHaveText(shell.info.title);
  await expect(page.locator('[data-prerendered]')).toHaveCount(0);
  expect(await page.locator('body').ariaSnapshot()).not.toContain(shell.landing.lead.slice(0, 40));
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
    // A remote's real route (M2-7: /models/ukazka is no sample any more, only an id).
    ['/models', '/models', 'models'],
    ['/chapters', '/chapters', 'chapters'],
    ['/neexistuje', '/unmatched', 'shell'],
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
  expect(await page.locator('meta[name="description"]').getAttribute('content')).toBe(shell.landing.description);
  // Chromium's script-disabled emulation keeps parsing <noscript> as text, so the notice is checked in the markup.
  for (const path of ['/', '/informace']) {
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
  'signed in (alice): an unknown URL is the 404 in the layout, the profile shows the role origin (#62, #64)',
  { tag: ['@stack', '@shell'] },
  async ({ page }) => {
    test.skip(!stack, 'needs the compose stack (BASE_URL) with Keycloak');
    const password = passwordOf('alice');
    await page.goto('/profil');
    await page.waitForURL(/\/auth\/realms\/mish\/protocol\/openid-connect\/auth/);
    await page.locator('#username').fill('alice');
    await page.locator('#password').fill(password);
    await page.locator('#kc-login').click();
    await expect(h1(page)).toHaveText(shell.profile.title);
    await expect(page.getByText('MISH-ucitele', { exact: false })).toBeVisible();
    // DEVCR-V5 MAJOR 2: the link loads Keycloak's account console (a document), not the router's 404. MAJOR 4: with
    // webOrigins "+" on the account-console client its login-status iframe is allowed (no 403 loop) and it renders.
    const statusForbidden: string[] = [];
    page.on('response', (response) => {
      if (response.url().includes('login-status-iframe.html/init') && response.status() === 403)
        statusForbidden.push(response.url());
    });
    await page.getByRole('link', { name: shell.profile.manage }).click();
    await page.waitForURL(/\/auth\/realms\/mish\/account/);
    await expect(page.getByRole('heading', { name: /Osobní údaje|Personal info/ }).first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole('heading', { name: shell.notFound.title })).toHaveCount(0);
    await expect(page.locator('header a[href="/informace#dokumentace"]')).toHaveCount(0);
    expect(statusForbidden).toEqual([]);
    await page.goto('/profil');
    await expect(h1(page)).toHaveText(shell.profile.title);
    await page.getByRole('link', { name: shell.app.name }).click();
    await expect(page).toHaveURL(/\/$/); // #246: the word mark always leads to the home page, the overview is "Přehled"
    await page.goto('/tohle-neexistuje');
    await expect(h1(page)).toHaveText(shell.notFound.title);
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeVisible();
    await expect(page.getByRole('button', { name: /alice|Alice/ })).toBeVisible();
    expect(await axe(page, '404 signed in')).toEqual([]);
  },
);

// MF-05 for the routes W13 adds (apps/shell/e2e/budgets.spec.ts measures /, /informace, the 404 and the remotes).
for (const route of [
  { path: '/prihlaseni', h1: shell.signIn.title },
  { path: '/profil', h1: shell.signIn.title },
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
