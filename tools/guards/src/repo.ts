import path from 'node:path';

/** Repository root: the guards lint and check virtual files placed into the real tree. */
export const repoRoot = path.resolve(import.meta.dirname, '../../..');
export const inRepo = (relative: string): string => path.join(repoRoot, relative);
