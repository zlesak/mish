// Routes of the sweeps (W14, DEVCR-V5 M2): the apps' route lists expanded into pages to visit (`listedRoutes`: the
// shell's paths.ts and each remote's routes.ts under its base path, parameters through their `example`), and the
// helpers the sweep uses to check coverage. Every listed route is visited; the app's links (page content and the open
// account menu) are followed as a supplement, and a linked route that matches no listed template (`routeTemplateOf`)
// fails the sweep instead of being swept silently. That every rendered <Route> comes from a list is a unit test in
// each app (@mish/mf-config/route-table). The list itself is assembled in route-list.ts.
import { expect, type Page } from '@playwright/test';

/** A route of a remote, relative to its base path (`@mish/mf-config/contract` RemoteRoute). */
export interface ListedRemoteRoute {
  path: string;
  example?: string;
  role?: 'student' | 'teacher' | 'admin';
}

/** A route the sweep must visit: its template (as the app declares it) and a concrete path. */
export interface ListedRoute {
  template: string;
  path: string;
  role?: ListedRemoteRoute['role'];
}

/**
 * Every route the apps declare: the shell's own paths and each remote's routes under its base path. A parameter
 * segment (`:modelId`) is visited through the route's `example`; one without an example cannot be swept and fails.
 */
export function listedRoutes(
  shellPaths: Record<string, string>,
  remoteRoutes: Record<string, { basePath: string; routes: Record<string, ListedRemoteRoute> }>,
): ListedRoute[] {
  const listed: ListedRoute[] = Object.values(shellPaths).map((path) => ({ template: path, path }));
  for (const [name, { basePath, routes }] of Object.entries(remoteRoutes))
    for (const [key, route] of Object.entries(routes)) {
      const template = route.path ? `${basePath}/${route.path}` : basePath;
      const params = route.path.split('/').filter((segment) => segment.startsWith(':'));
      if (params.length > 1) throw new Error(`${name}.${key}: one parameter per route is supported, got ${route.path}`);
      if (params.length === 1 && !route.example)
        throw new Error(`${name}.${key} (${template}) has a parameter but no example to visit`);
      const path = params.length === 1 ? template.replace(params[0]!, route.example!) : template;
      listed.push({ template, path, ...(route.role ? { role: route.role } : {}) });
    }
  return listed;
}

/** The listed template a concrete path belongs to (a static segment wins over a parameter), if any. */
export function routeTemplateOf(path: string, listed: readonly ListedRoute[]): string | undefined {
  const segments = (p: string) => p.split('/').filter(Boolean);
  const matches = listed
    .map((route) => route.template)
    .filter((template) => {
      const t = segments(template);
      const s = segments(path);
      return t.length === s.length && t.every((part, i) => part.startsWith(':') || part === s[i]);
    });
  const params = (template: string) => segments(template).filter((part) => part.startsWith(':')).length;
  return matches.sort((a, b) => params(a) - params(b))[0];
}

/**
 * What the sweep does with a route an app page links to: `visit` it when a list declares its template and no page of
 * that template is queued yet, `skip` it when one is (a listing links many details of one template, M2-7: one page
 * per template is the coverage, and the queue stays under MAX_ROUTES however much content the stack holds), and
 * report it as `unlisted` when no list declares it. Trade-off: a skipped page is never opened, so a broken link to
 * another page of an already queued template (a wrong id → 404) goes unnoticed here; the template itself is swept.
 */
export function followLink(
  link: string,
  queued: readonly string[],
  listed: readonly ListedRoute[],
): 'visit' | 'skip' | 'unlisted' {
  const template = routeTemplateOf(link, listed);
  if (!template) return 'unlisted';
  if (queued.includes(link) || queued.some((path) => routeTemplateOf(path, listed) === template)) return 'skip';
  return 'visit';
}

/** Path prefixes and files that are not app pages: Keycloak, the API, release assets, the callback page. */
const NOT_A_PAGE = /^\/(auth|api|remotes|static)(\/|$)|\.[a-z0-9]+$/i;
/** Upper bound of the crawl: a link generator gone wrong must not make the sweep endless. */
export const MAX_ROUTES = 40;

/** The route a link leads to (path without query, hash or trailing slash), or null when it is not an app page. */
export function routeOfLink(href: string, origin: string): string | null {
  if (href.startsWith('#')) return null;
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  return NOT_A_PAGE.test(path) ? null : path;
}

/**
 * Content that is not there yet (#483): placeholders that stand in for a page and have a real h1 – the shell's
 * `PageLoading` (a lazy page or remote) and `AuthPending` (the session restore) – and @mish/ui's Skeleton (a page's or
 * a section's data). They render `data-loading`. Deliberately not `[aria-busy="true"]`: the 3D viewer is busy while
 * its model loads (tests wait for `data-viewer-state` with their own timeout), a tour step while its target appears, a
 * list while it refetches over the rows it shows – none of them stands in for the page.
 */
export const LOADING_SELECTOR = '[data-loading]';

/**
 * Attribute on `<html>` with the location the shell last committed (apps/shell/src/layout/renderedLocation.ts). The
 * router navigates in a transition: the URL changes at once, the previous page stays on screen until the new one is
 * ready (within one remote without any placeholder), so the URL alone says nothing about what is shown.
 */
export const RENDERED_LOCATION_ATTRIBUTE = 'data-rendered-location';

/** Whether the shell has committed the page of the current URL (false while the document is being replaced). */
async function showsCurrentLocation(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(
      (name) => document.documentElement.getAttribute(name) === `${location.pathname}${location.search}`,
      RENDERED_LOCATION_ATTRIBUTE,
    );
  } catch {
    return false; // a full navigation destroyed the context between two polls
  }
}

/**
 * Waits until the route has rendered its page, not a placeholder of it and not the previous page, and then checks it
 * has exactly one h1.
 *
 * 1. The shell has committed the current URL (`data-rendered-location`, compared in the page at every poll, so a
 *    redirect is followed). After a client-side navigation this is what waits: neither the old page (an h1, no
 *    placeholder) nor `networkidle` (Playwright's load states are per document) says the new page is there.
 * 2. Something is rendered (an h1). A placeholder renders its h1 and its `data-loading` in one commit, so from here a
 *    page that is still loading is marked.
 * 3. No placeholder is left.
 * 4. Exactly one h1, the real page's.
 * 5. `networkidle`, which only waits after a full load (`goto`, reload): code that loads without a placeholder (e.g. the
 *    dashboard's offer of the tour). After a client-side navigation it is a no-op.
 *
 * Only for pages the shell's App renders: on the last-resort AppError (App not mounted) step 1 times out.
 */
export async function settle(page: Page): Promise<void> {
  const path = () => {
    const url = new URL(page.url());
    return `${url.pathname}${url.search}`;
  };
  await expect
    .poll(() => showsCurrentLocation(page), {
      message: `${path()}: the shell shows the current URL`,
      intervals: [20, 50, 100, 250],
    })
    .toBe(true);
  await expect(page.locator('h1'), `${path()}: a page is rendered`).not.toHaveCount(0);
  await expect(page.locator(LOADING_SELECTOR), `${path()}: no loading placeholder is left`).toHaveCount(0);
  await expect(page.locator('h1'), `${path()}: exactly one h1`).toHaveCount(1);
  await page.waitForLoadState('networkidle');
}

/** App routes the current page links to (every `a[href]` in the document, wherever it sits). */
export async function linksOnPage(page: Page): Promise<string[]> {
  const origin = new URL(page.url()).origin;
  const hrefs = await page.locator('a[href]').evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''));
  return [...new Set(hrefs.map((href) => routeOfLink(href, origin)).filter((r): r is string => r !== null))];
}

/**
 * App routes the account menu links to. Its items exist only while it is open (lazy @mish/ui/menu), so a crawl of
 * the closed page never sees them (DEVCR-V5 M2: a page linked only from the menu).
 */
export async function accountMenuLinks(page: Page, trigger: string | RegExp): Promise<string[]> {
  await page.getByRole('button', { name: trigger }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const origin = new URL(page.url()).origin;
  const hrefs = await menu
    .locator('[href]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('href') ?? ''));
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  return [...new Set(hrefs.map((href) => routeOfLink(href, origin)).filter((r): r is string => r !== null))];
}
