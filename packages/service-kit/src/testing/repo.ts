import path from 'node:path';

/** Repository root, for tests that read docs/ (the matrix and the contracts are the specification). */
export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
