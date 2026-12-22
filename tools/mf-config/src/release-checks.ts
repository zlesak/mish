// Build-stats checks of an assembled release (MF-01): singleton code only in declared shared chunks, one version; and
// no Web Worker carries the federation runtime (it throws in a worker realm, BUG 1 of the real-model validation); and
// no served file names a build path (#514: the release must not depend on the checkout it was built in).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  checkNoBuildPathServed,
  checkNoTypeScriptServed,
  checkSingletonPlacement,
  checkSingletonVersions,
  checkWorkerIsolation,
} from './checks.ts';
import { checkConfig, listServedFiles, readRelease, readWorkers } from './release-layout.ts';

/** Served text files (code, styles, pages, data) → their contents. */
function readServedText(releaseDir: string, files: readonly string[]): Map<string, string> {
  const text = files.filter((file) => /\.(?:[cm]?js|css|html|json|txt|xml|svg|webmanifest|map)$/.test(file));
  return new Map(text.map((file) => [file, readFileSync(path.join(releaseDir, file), 'utf8')]));
}

/** Prints the result; false when a check fails. */
export function runReleaseChecks(releaseDir: string, remotes?: readonly string[]): boolean {
  const apps = readRelease(releaseDir, remotes);
  const workers = readWorkers(releaseDir, apps);
  const served = listServedFiles(releaseDir);
  const violations = [
    ...checkSingletonPlacement(apps, checkConfig),
    ...checkSingletonVersions(apps),
    ...checkWorkerIsolation(workers),
    ...checkNoTypeScriptServed(served),
    ...checkNoBuildPathServed(readServedText(releaseDir, served)),
  ];
  if (violations.length > 0) {
    console.error(`MF-01 failed (${violations.length}):\n${violations.map((v) => `  - ${v}`).join('\n')}`);
    return false;
  }
  console.log(
    `MF-01 ok: ${apps.map((a) => a.name).join(', ')}; singleton code only in declared shared chunks, one version each; ` +
      `${workers.length} worker(s) without the federation runtime; no served file names a build path`,
  );
  return true;
}
