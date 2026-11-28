// Build-stats checks of an assembled release (MF-01): singleton code only in declared shared chunks, one version.
import { checkSingletonPlacement, checkSingletonVersions } from './checks.ts';
import { checkConfig, readRelease } from './release-layout.ts';

/** Prints the result; false when a check fails. */
export function runReleaseChecks(releaseDir: string, remotes?: readonly string[]): boolean {
  const apps = readRelease(releaseDir, remotes);
  const violations = [...checkSingletonPlacement(apps, checkConfig), ...checkSingletonVersions(apps)];
  if (violations.length > 0) {
    console.error(`MF-01 failed (${violations.length}):\n${violations.map((v) => `  - ${v}`).join('\n')}`);
    return false;
  }
  console.log(
    `MF-01 ok: ${apps.map((a) => a.name).join(', ')}; singleton code only in declared shared chunks, one version each`,
  );
  return true;
}
