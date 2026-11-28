// Reads the assembled release the e2e tests run against: manifests and chunk maps of every app (@mish/mf-config).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { checkConfig, readRelease } from '@mish/mf-config/release';
import { classifyFile, type MeasuredFile } from '@mish/mf-config/checks';

export { catalogText, remoteTexts, texts } from './texts';

export const releaseDir = path.resolve(import.meta.dirname, '../..', process.env['RELEASE_DIR'] ?? 'release/current');
export const apps = readRelease(releaseDir);
/** gzip -9 of a release file: the size nfr.md budgets (deterministic, independent of the server's level). */
export const gzipOf = (urlPath: string) => gzipSync(readFileSync(path.join(releaseDir, urlPath)), { level: 9 }).length;

/** Every built JS file of the release (chunk maps), as URL paths. */
const releaseScripts = new Set(
  apps.flatMap((app) =>
    Object.keys(app.chunkMap)
      .filter((file) => /\.m?js$/.test(file))
      .map((file) => app.base + file),
  ),
);

/**
 * Every script request of the page, from the first byte (register before goto): anything the browser loads as a
 * script, whatever its file name, and any JS file of the release however it is loaded (a Web Worker's script is not
 * of type `script`).
 */
export function recordJs(page: Page): string[] {
  const requested: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.resourceType() === 'script' || releaseScripts.has(pathname)) requested.push(pathname);
  });
  return requested;
}

/** Downloaded JS files with their gzip size and budget row; throws on a file the chunk maps do not know. */
export function measure(requested: readonly string[]): MeasuredFile[] {
  return [...new Set(requested)].map((file) => {
    const kind = classifyFile(file, apps, checkConfig);
    if (!kind) throw new Error(`${file} is not in any chunk map of the release`);
    return { path: file, gzip: gzipOf(file), ...kind };
  });
}

/** @mish/ui entry points whose code the files contain. */
export function uiEntriesIn(requested: readonly string[]): Set<string> {
  const entries = new Set<string>();
  for (const file of requested) {
    const app = apps.find((a) => file.startsWith(a.base) && (a.role === 'remote' || !file.startsWith('/remotes/')));
    for (const entry of app?.chunkMap[file.slice(app.base.length)]?.uiEntries ?? []) entries.add(entry);
  }
  return entries;
}
