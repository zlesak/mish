// Sweeps over every route of the app (W14, #39, #94), driven by the apps' route lists (e2e/lib/route-list.ts:
// apps/shell/src/paths.ts and every remote's routes.ts). Per persona, every listed route is visited; the app's links
// (header, footer, pages, the account menu) are followed as a supplement. Coverage: a listed route that was not visited
// fails, and so does a route the links lead to that no list declares (a page someone forgot to register).
// Per page: one h1, a title "<app> – <h1>" unique among the pages (the shared 404 and 403 pages excepted), no serious
// or critical axe violation, a text (alt) on every content picture, no CSP violation or page error, a drawn and
// textured scene where there is one. Plus the
// security headers of every app response (CSP, frame-ancestors 'none' except the sign-in callback).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { remoteList, remotes } from '../../apps/shell/src/remotes';
import { securityHeaderProblems } from '../lib/headers';
import type { TestUser } from '../lib/keycloak';
import { notSwept, routeList } from '../lib/route-list';
import { texts } from '../lib/release';
import { accountMenuLinks, followLink, linksOnPage, settle, MAX_ROUTES } from '../lib/routes';
import { canvasColours, MIN_DISTINCT_COLOURS, modelRendered, sceneCanvas } from '../lib/scene';
import { useSession } from '../lib/session';

/**
 * Paths that are unknown on purpose: the shell's 404 page, in the shell and under every remote. Two segments under a
 * remote: one segment is a well-formed id of its detail route (`/models/:modelId`), which an anonymous visitor sees
 * as the sign-in notice, not the 404 (M2-7/M2-8).
 */
const unknownPaths = ['/does-not-exist', ...remoteList.map((name) => `${remotes[name].basePath}/does-not-exist/more`)];

/** An address that opens a dialog over another page (#863): it is that page, with its title. */
const dialogOver: Readonly<Record<string, string>> = { '/courses/join': '/courses' };

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

/** CSP violations and page errors from the first byte. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy|Refused to/i.test(message.text()))
      errors.push(`${new URL(page.url()).pathname}: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`${new URL(page.url()).pathname}: ${error.message}`));
  return errors;
}

const personas: { name: string; user?: TestUser; tag: string[] }[] = [
  { name: 'anonymous visitor', tag: ['@a11y', '@shell'] },
  { name: 'alice (teacher)', user: 'alice', tag: ['@a11y', '@shell', '@stack'] },
  { name: 'bart (student)', user: 'bart', tag: ['@a11y', '@shell', '@stack'] },
];

test('the route list matches what the apps declare and every exception is listed', { tag: ['@platform'] }, () => {
  const templates = routeList.map((route) => route.template);
  expect(new Set(templates).size, 'a route declared twice').toBe(templates.length);
  for (const path of Object.keys(notSwept)) expect(templates, `notSwept ${path} is not a listed route`).toContain(path);
});

for (const persona of personas) {
  test(
    `every route for the ${persona.name}: listed and linked, one h1, unique title, axe, no CSP violation`,
    { tag: persona.tag },
    async ({ page, context }) => {
      test.setTimeout(300_000);
      const errors = watchErrors(page);
      const accountButton = persona.user ? new RegExp(persona.user, 'i') : texts.shell.account.signIn;
      if (persona.user) {
        await useSession(context, persona.user);
        // DEVCR-V5 N3: the persona really is signed in (an expired warm-up session would sweep as a visitor).
        await page.goto('/');
        await settle(page);
        await expect(page.getByRole('button', { name: accountButton })).toBeVisible();
      }
      // Listed routes first; an anonymous visitor is sent to sign in on role routes (features/prihlaseni.feature).
      const listed = routeList.filter((route) => !notSwept[route.template]);
      const queue = listed.filter((route) => persona.user || !route.role).map((route) => route.path);
      const skipped = listed.filter((route) => !queue.includes(route.path)).map((route) => route.template);
      const visited = new Set<string>();
      const notListed = new Set<string>();
      const titles = new Map<string, string>();
      const problems: string[] = [];

      const visit = async (route: string, expectNotFound: boolean) => {
        await page.goto(route);
        await settle(page);
        visited.add(route);
        const h1 = (await page.locator('h1').textContent())?.trim() ?? '';
        const title = await page.title();
        if (title !== `${texts.shell.app.name} – ${h1}`) problems.push(`${route}: title "${title}" for h1 "${h1}"`);
        const notFound = h1 === texts.shell.notFound.title;
        if (expectNotFound !== notFound)
          problems.push(`${route}: ${notFound ? 'is the 404 page' : `expected the 404 page, got "${h1}"`}`);
        // The shared error pages carry the same title on every route that shows them (DEVCR-V5 N2); so does content
        // that cannot be opened, which says the same whatever it was (#993, NAV-012).
        if (!notFound && h1 !== texts.shell.forbidden.title && h1 !== texts.common.unavailable.title) {
          const other = titles.get(title);
          if (other && dialogOver[route] !== other && dialogOver[other] !== route)
            problems.push(`${route}: title "${title}" also used by ${other}`);
          titles.set(title, route);
        }
        // A route with a 3D scene: the model is drawn with its texture (a blocked texture fetch is otherwise only a
        // console line, and the model is drawn flat).
        if ((await sceneCanvas(page).count()) > 0) {
          await modelRendered(page);
          await expect
            .poll(() => canvasColours(page), { timeout: 15_000 })
            .toBeGreaterThanOrEqual(MIN_DISTINCT_COLOURS)
            .catch(() => problems.push(`${route}: the scene shows no texture`));
        }
        const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
        for (const v of violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'))
          problems.push(`${route}: axe ${v.id} (${v.impact}) ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
        // Content pictures (chapters, guides: <figure><img>) carry information, so an empty alt is a defect here even
        // though axe accepts it as "decorative" (#49; M2-14 mutant: the seeded chapter's image without its alt).
        // A second copy of a picture says so with aria-hidden (the form of a model, on both backgrounds).
        for (const src of await page
          .locator('main figure img:not([aria-hidden="true"])')
          .evaluateAll((images) =>
            images
              .filter((img) => !img.getAttribute('alt')?.trim())
              .map((img) => (img.getAttribute('src') ?? '').slice(0, 40)),
          ))
          problems.push(`${route}: content image without a text for a screen reader (alt): ${src}…`);
        if (!expectNotFound) for (const link of await linksOnPage(page)) follow(link);
      };
      /**
       * A linked route: visited when some list declares it and no page of its template is queued (one page per
       * template, M2-7), otherwise reported (register it, then it is swept).
       */
      const follow = (link: string) => {
        if (unknownPaths.includes(link) || notSwept[link]) return;
        const decision = followLink(link, queue, routeList);
        if (decision === 'visit') queue.push(link);
        else if (decision === 'unlisted') notListed.add(link);
      };

      // What the account menu links to (its items exist only while it is open), from the home page.
      await page.goto('/');
      await settle(page);
      // A visitor has no menu but "Přihlásit" (a plain link, crawled with the page, #246) and no main navigation.
      if (persona.user) for (const link of await accountMenuLinks(page, accountButton)) follow(link);
      else await expect(page.getByRole('navigation', { name: texts.shell.nav.label })).toHaveCount(0);

      for (let i = 0; i < queue.length; i++) {
        if (queue.length > MAX_ROUTES) throw new Error(`more than ${MAX_ROUTES} routes: ${queue.join(', ')}`);
        await visit(queue[i]!, false);
      }
      for (const path of unknownPaths) await visit(path, true);

      const unvisited = listed.filter((route) => !skipped.includes(route.template) && !visited.has(route.path));
      console.log(
        `${persona.name}: ${visited.size} pages: ${[...visited].join(' ')}; ` +
          `not swept for this persona: ${[...skipped, ...Object.keys(notSwept)].join(', ') || '–'}`,
      );
      expect([...notListed], 'linked routes that no route list declares (apps/*/src/{paths,routes}.ts)').toEqual([]);
      expect(
        unvisited.map((r) => r.path),
        'listed routes the sweep never visited',
      ).toEqual([]);
      expect(problems).toEqual([]);
      expect(errors).toEqual([]);
    },
  );
}

test(
  "security headers of every app response: CSP, frame-ancestors 'none' except the sign-in callback",
  { tag: ['@platform', '@stack'] },
  async ({ page, request }) => {
    test.setTimeout(180_000);
    const origin = new URL(test.info().project.use.baseURL!).origin;
    const responses = new Map<string, Record<string, string>>();
    page.on('response', (response) => {
      const url = new URL(response.url());
      // Keycloak's own pages (/auth/…) carry Keycloak's policy; blob: URLs (the scene's texture) are not responses of
      // the server at all.
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
      if (url.origin === origin && !url.pathname.startsWith('/auth/')) responses.set(url.pathname, response.headers());
    });
    const routes = [
      ...routeList.filter((route) => !route.role && !notSwept[route.template]).map((route) => route.path),
      ...unknownPaths,
    ];
    for (const route of routes) {
      await page.goto(route);
      await settle(page);
    }
    // The callback page and its script are requested by the hidden restore frame only after a sign-in; ask directly.
    for (const path of ['/auth-callback.html', '/auth-callback.js']) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      responses.set(path, response.headers());
    }
    for (const route of routes) responses.set(route, (await request.get(route)).headers());
    console.log(`headers checked on ${responses.size} responses (${routes.length} routes + assets)`);
    const problems = [...responses].flatMap(([path, headers]) => securityHeaderProblems(path, headers));
    expect(problems).toEqual([]);
  },
);
