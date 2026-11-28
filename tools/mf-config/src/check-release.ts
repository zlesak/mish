// pnpm --filter @mish/mf-config check:release [release dir]: MF-01 over an assembled release (default release/current).
import path from 'node:path';
import { repoRoot } from './release-layout.ts';
import { runReleaseChecks } from './release-checks.ts';

const dir = path.resolve(process.argv[2] ?? path.join(repoRoot, 'release/current'));
if (!runReleaseChecks(dir)) process.exit(1);
