// The remote page renders only a Button and pushes a toast; the host renders the ToastRegion. Proves:
// 1. a remote's showToast() lands in the shell's region (one module state of @mish/ui/toast),
// 2. a Button-only page downloads no Dialog / Menu / Select / TextField code or CSS,
// 3. the remote build contains no @mish/ui code (consume only, MF-01),
// 4. the @mish/ui JavaScript of the route stays within its budget (MF-05; the whole route: e2e/specs/budgets.spec.ts).
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { unexpectedListingUiEntries } from '@mish/mf-config/checks';
import { texts } from './texts';
import type { ChunkInfo } from './uiChunkMap';

// The date filter turns local days into UTC instants (R11): run in a fixed zone.
test.use({ timezoneId: 'Europe/Prague' });

const dist = new URL('../dist/mf-fixture/', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, dist));
const hostChunks = JSON.parse(read('ui-chunks.json').toString()) as Record<string, ChunkInfo>;
const remoteChunks = JSON.parse(read('remote/ui-chunks.json').toString()) as Record<string, ChunkInfo>;
/** Packages that are part of the @mish/ui cost (React Aria and its helpers). */
const UI_PACKAGES =
  /^(react-aria|react-aria-components|react-stately|@react-aria\/.*|@react-stately\/.*|@react-types\/.*|@internationalized\/.*|@swc\/helpers|clsx|client-only|use-sync-external-store)$/;
const isUi = ({ components, packages }: ChunkInfo) =>
  components.length > 0 ||
  (packages.length > 0 && packages.some((p) => UI_PACKAGES.test(p)) && !packages.includes('react-dom'));

/** gzip budget for the @mish/ui part (entry chunks + React Aria) of a page with one Button and the toast region. */
const BUTTON_ROUTE_UI_BUDGET = 30_000;
/** gzip budget for the @mish/ui part of a typical listing route (template, header with menu, footer, #66 states). */
const LISTING_ROUTE_UI_BUDGET = 80_000;
test('a Button-only remote page: toast in the shell region, no other component downloaded', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname.slice(1)));

  await page.goto('/');
  const button = page.getByRole('button', { name: texts.button });
  await expect(button).toBeVisible();
  await button.click();
  await expect(page.getByRole('region', { name: texts.region })).toContainText(texts.toast);

  const hostFiles = requested.filter((file) => file in hostChunks);
  const components = new Set(hostFiles.flatMap((file) => hostChunks[file]?.components ?? []));
  expect([...components].sort()).toEqual(['button', 'toast']);
  for (const forbidden of ['dialog', 'menu', 'select', 'text-field', 'field', 'tabs', 'page']) {
    expect(components.has(forbidden), `${forbidden} was downloaded`).toBe(false);
  }

  const remoteFiles = requested.filter((file) => file.startsWith('remote/'));
  expect(remoteFiles.length).toBeGreaterThan(0);

  // @mish/ui entry chunks and the React Aria chunks behind them (not React, not the host's own code).
  const uiJs = hostFiles.filter((f) => f.endsWith('.js') && isUi(hostChunks[f]!));
  const uiGzip = uiJs.reduce((sum, f) => sum + gzipSync(read(f), { level: 9 }).length, 0);
  test.info().annotations.push({ type: 'ui-js-gzip', description: `${uiGzip} B in ${uiJs.length} files` });
  console.log(`@mish/ui JS on the Button route: ${uiGzip} B gzip in ${uiJs.length} files`);
  expect(uiGzip).toBeLessThanOrEqual(BUTTON_ROUTE_UI_BUDGET);
});

test('a typical listing route: measured for the singleton budget, no Dialog/Select/Tabs code', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname.slice(1)));
  await page.goto('/?page=listing');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.list.title);
  await expect(page.getByRole('navigation', { name: texts.list.pagination })).toBeVisible();
  await expect(page).toHaveTitle(`${texts.list.siteName} – ${texts.list.title}`);

  const hostFiles = requested.filter((file) => file in hostChunks);
  const components = new Set(hostFiles.flatMap((file) => hostChunks[file]?.components ?? []));
  for (const forbidden of ['dialog', 'select', 'tabs']) expect(components.has(forbidden), forbidden).toBe(false);
  const uiJs = hostFiles.filter((f) => f.endsWith('.js') && isUi(hostChunks[f]!));
  const uiGzip = uiJs.reduce((sum, f) => sum + gzipSync(read(f), { level: 9 }).length, 0);
  if (process.env['MF_DEBUG'])
    for (const f of uiJs) console.log(f, gzipSync(read(f), { level: 9 }).length, JSON.stringify(hostChunks[f]));
  console.log(`@mish/ui JS on the listing route: ${uiGzip} B gzip in ${uiJs.length} files`);
  expect(uiGzip).toBeLessThanOrEqual(LISTING_ROUTE_UI_BUDGET);
});

/**
 * gzip budget for the @mish/ui part of a typical listing route with the filter bar and no header user menu (M2-3):
 * nfr.md's 245 kB shared JavaScript minus the shared JavaScript every listing already has without @mish/ui (React,
 * router, Query, i18n, auth, flags: 207 988 B on /models of the release at main 164f387 + M2-3, measured by
 * e2e/specs/budgets.spec.ts and split by the release chunk map), rounded down. The real listings are measured
 * route by route by budgets.spec.ts once M2-7/M2-8 build them.
 */
const LISTING_FILTER_ROUTE_UI_BUDGET = 37_000;

test('a listing with the filter bar: URL state works, no overlay code, @mish/ui JS measured', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname.slice(1)));
  await page.goto('/?page=listing-filter&scope=mine&utm=x');
  const t = texts.filter;
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.list.title);
  // State from the URL (unknown parameter ignored), then UI → URL and Back.
  await expect(page.getByRole('button', { name: t.mine, exact: true })).toHaveAttribute('aria-pressed', 'true');
  // First load measured before the panel opens: its date fields load lazily on the first open.
  await page.waitForLoadState('networkidle');
  const firstLoad = [...requested];
  await page.getByRole('button', { name: t.filters }).click();
  await page.getByLabel(t.from).fill('2026-03-01');
  await expect(page).toHaveURL(/from=2026-03-01/);
  await expect(page.getByRole('status').filter({ hasText: t.count })).toContainText('2026-02-28T23:00:00.000Z');
  await page.goBack();
  await expect(page).not.toHaveURL(/from=/);
  await expect(page).toHaveURL(/utm=x/);

  const opened = new Set(requested.flatMap((file) => hostChunks[file]?.components ?? []));
  expect(opened.has('date-field'), 'date-field after opening the panel').toBe(true);
  const hostFiles = firstLoad.filter((file) => file in hostChunks);
  const components = new Set(hostFiles.flatMap((file) => hostChunks[file]?.components ?? []));
  expect(components.has('filter-bar'), 'filter-bar').toBe(true);
  expect(components.has('date-field'), 'date-field on first load').toBe(false);
  // The rule M2-7/M2-8 assert on the real listings (e2e budgets): only the measured entries on first load.
  // The chunk map names a part by its folder; LazySection is no entry of its own but comes with `notification` (#527).
  components.delete('lazysection');
  expect(unexpectedListingUiEntries(components)).toEqual([]);
  const uiJs = [...new Set(hostFiles)].filter((f) => f.endsWith('.js') && isUi(hostChunks[f]!));
  const uiGzip = uiJs.reduce((sum, f) => sum + gzipSync(read(f), { level: 9 }).length, 0);
  if (process.env['MF_DEBUG'])
    for (const f of uiJs) console.log(f, gzipSync(read(f), { level: 9 }).length, JSON.stringify(hostChunks[f]));
  test.info().annotations.push({ type: 'ui-js-gzip', description: `${uiGzip} B in ${uiJs.length} files` });
  console.log(`@mish/ui JS on the listing route with the filter bar: ${uiGzip} B gzip in ${uiJs.length} files`);
  expect(uiGzip).toBeLessThanOrEqual(LISTING_FILTER_ROUTE_UI_BUDGET);
});

// The nfr.md budget (225 kB shared JavaScript per route) is measured on the real shell and remotes since #18:
// e2e/specs/budgets.spec.ts, from the release's chunk maps instead of a constant base.

test('the remote build contains no @mish/ui code', () => {
  const withUi = Object.entries(remoteChunks).filter(([, info]) => isUi(info));
  expect(withUi).toEqual([]);
  const manifest = JSON.parse(read('remote/mf-manifest.json').toString()) as {
    shared: {
      name: string;
      assets: { js: { sync: string[]; async: string[] }; css: { sync: string[]; async: string[] } };
    }[];
  };
  for (const shared of manifest.shared.filter((s) => s.name.startsWith('@mish/ui'))) {
    expect([...shared.assets.js.sync, ...shared.assets.js.async, ...shared.assets.css.sync], shared.name).toEqual([]);
  }
});
