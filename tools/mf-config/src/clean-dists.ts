// First step of pnpm build:release: removes the app dists, so the release holds exactly what turbo builds or restores
// from its cache for this commit, never a file left over from an earlier build (#514, cleanAppDists).
import path from 'node:path';
import { cleanAppDists, repoRoot } from './release-layout.ts';

for (const dist of cleanAppDists()) console.log(`removed ${path.relative(repoRoot, dist)}`);
