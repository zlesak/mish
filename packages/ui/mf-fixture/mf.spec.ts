// The remote page renders only a Button and pushes a toast; the host renders the ToastRegion. Proves:
// 1. a remote's showToast() lands in the shell's region (one module state of @mish/ui/toast),
// 2. a Button-only page downloads no Dialog / Menu / Select / TextField code or CSS,
// 3. the remote build contains no @mish/ui code (consume only, MF-01),
// 4. the @mish/ui JavaScript of the route stays within its budget (MF-05).
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { texts } from './texts';
import type { ChunkInfo } from './uiChunkMap';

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
/**
 * docs/nfr.md: shared code per route ≤ 225 kB gzip = base singletons + the @mish/ui the route uses, provided the header
 * user menu loads on first open (W8). Base measured on the shell build (react, react-dom, react-router, TanStack
 * Query: 144,8 kB) plus @mish/i18n (38,2 kB, W5); the fixture does not load router, Query or i18n, so it adds this
 * constant to the @mish/ui it measures. Re-measure when a base singleton changes.
 */
const ROUTE_SHARED_BUDGET = 225_000;
const BASE_SINGLETONS_GZIP = 183_000;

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
  await expect(page).toHaveTitle(`${texts.list.title} – ${texts.list.siteName}`);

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

test('nfr.md budget: listing route without the user menu ≤ 225 kB shared code', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname.slice(1)));
  await page.goto('/?page=listing-plain');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.list.title);
  await expect(page.getByRole('navigation', { name: texts.list.pagination })).toBeVisible();

  const hostFiles = requested.filter((file) => file in hostChunks);
  const components = new Set(hostFiles.flatMap((file) => hostChunks[file]?.components ?? []));
  expect(components.has('menu'), 'menu downloaded on a route without the user menu').toBe(false);
  const uiGzip = hostFiles
    .filter((f) => f.endsWith('.js') && isUi(hostChunks[f]!))
    .reduce((sum, f) => sum + gzipSync(read(f), { level: 9 }).length, 0);
  console.log(
    `@mish/ui JS on the listing route without menu: ${uiGzip} B; route shared total ${BASE_SINGLETONS_GZIP + uiGzip} B`,
  );
  // The budget counts JavaScript only; CSS (tokens, global, component modules) is reported, not budgeted (nfr.md).
  const cssGzip = requested
    .filter((f) => f.endsWith('.css'))
    .reduce((sum, f) => sum + gzipSync(read(f), { level: 9 }).length, 0);
  console.log(`CSS on the listing route without menu: ${cssGzip} B gzip`);
  expect(BASE_SINGLETONS_GZIP + uiGzip).toBeLessThanOrEqual(ROUTE_SHARED_BUDGET);
});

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
