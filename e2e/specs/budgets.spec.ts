// MF-05: first load of every route against the budget rows of docs/nfr.md, measured from the release's chunk maps
// (not from mf-manifest.json, which lists no files for the @mish/ui entries). gzip -9 of each downloaded script.
//
// "First load" = every script requested until the network is idle, plus a settle period: any script requested after
// the network went idle fails the test (code must not slip past the budget by loading late; code that is meant to
// load later must wait for a user action, like the account menu).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  checkRouteBudget,
  unexpectedListingUiEntries,
  type MeasuredFile,
  type RouteResult,
} from '@mish/mf-config/checks';
import { remoteList, remotes } from '../../apps/shell/src/remotes';
import { measure, recordJs, remoteTexts, texts, uiEntriesIn } from '../lib/release';

const SETTLE_MS = 3000;
/** performance mark of @mish/3d-viewer after the first frame with the model (MODEL_RENDERED_MARK). */
const MODEL_RENDERED = 'mish:model-rendered';

/** Shell pages, and for every remote of the release its start page and a sub-route (an unknown one: the 404). */
const routes = [
  { path: '/', h1: texts.shell.home.title },
  { path: '/informace', h1: texts.shell.info.title },
  { path: '/neexistuje', h1: texts.shell.notFound.title },
  ...remoteList.flatMap((name) => [
    // The start page of a remote is its listing (models, chapters): nfr.md 245 kB holds only with lazy extras (M2-3).
    { path: remotes[name].basePath, h1: remoteTexts[name]!.page.title, listing: true },
    { path: `${remotes[name].basePath}/neexistuje`, h1: texts.shell.notFound.title },
  ]),
  // A route with a scene (@mish/3d-viewer + three): measured once the model is drawn; 250 kB viewer row, 600 kB route.
  { path: '/models/ukazka', h1: texts.models.sample.name, scene: true },
  { path: '/chapters/ukazka', h1: texts.chapters.sample.title, scene: true },
];

/** One JSON per route in test-results/route-budgets/ (the numbers for the report and the CI artifact). */
function save(result: RouteResult, files: MeasuredFile[]): void {
  const dir = path.resolve(import.meta.dirname, '../test-results/route-budgets');
  mkdirSync(dir, { recursive: true });
  const name = result.route === '/' ? 'home' : result.route.slice(1).replaceAll('/', '_');
  writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ ...result, files }, null, 2));
}

for (const route of routes) {
  test(`route ${route.path} stays within the nfr.md budgets`, { tag: ['@platform'] }, async ({ page }) => {
    const requested = recordJs(page);
    await page.goto(route.path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(route.h1);
    if ('scene' in route)
      await page.waitForFunction((mark) => performance.getEntriesByName(mark).length > 0, MODEL_RENDERED);
    await page.waitForLoadState('networkidle');
    const idle = requested.length;
    await page.waitForTimeout(SETTLE_MS);
    const late = requested.slice(idle);

    const files = measure(requested);
    const result = checkRouteBudget(route.path, files);
    save(result, files);
    const kB = (n: number) => (n / 1000).toFixed(1);
    console.log(
      `${route.path}: total ${kB(result.totals.total)} kB = shell ${kB(result.totals.shell)} + shared ${kB(result.totals.shared)}` +
        ` + remoteEntry ${kB(result.totals.remoteEntry)} + remote ${kB(result.totals.remote)} + scene ${kB(result.totals.scene)}`,
    );
    expect.soft(late, 'scripts requested after the network went idle').toEqual([]);
    // nfr.md condition of the 225 kB row: the header's user menu (popover stack) is not part of the first load.
    expect.soft(uiEntriesIn(requested).has('menu'), 'menu downloaded on first load').toBe(false);
    // M2-3: a listing downloads only the measured @mish/ui entries on first load; the filter panel's date-field,
    // dialogs and upload components load on demand (listingFirstLoadUiEntries in @mish/mf-config/checks).
    if ('listing' in route)
      expect
        .soft(unexpectedListingUiEntries(uiEntriesIn(requested)), 'eager @mish/ui entries on a listing')
        .toEqual([]);
    expect.soft(result.violations).toEqual([]);
    // The scene code is counted in its own row only where a scene is shown; every other route has none of it.
    expect.soft(result.totals.scene > 0, 'scene code downloaded').toBe('scene' in route);
  });
}
