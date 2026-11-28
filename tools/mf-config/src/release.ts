// pnpm build:release: assembles release/<version> from the built apps (MF-04) and runs the build-stats MF-01 check.
// Version: RELEASE_VERSION, otherwise <date>-<commit>; a build of a tree with uncommitted changes gets a `-dirty.<time>`
// suffix, because it is not the commit it is named after. An existing version is never overwritten.
import { execFileSync } from 'node:child_process';
import { assembleRelease, releaseVersion, repoRoot } from './release-layout.ts';
import { runReleaseChecks } from './release-checks.ts';

const git = (...args: string[]) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
const commit = process.env['RELEASE_COMMIT'] ?? git('rev-parse', 'HEAD');
const now = new Date();
const dirty = !process.env['RELEASE_COMMIT'] && git('status', '--porcelain') !== '';
const version =
  process.env['RELEASE_VERSION'] ??
  `${releaseVersion(now, commit)}${dirty ? `-dirty.${now.toISOString().slice(11, 19).replaceAll(':', '')}` : ''}`;
const dir = assembleRelease({ version, commit });
console.log(`release ${version} assembled in ${dir}`);
if (!runReleaseChecks(dir)) process.exit(1);
