import type { AppError } from '../result/problem';

/**
 * Why a write over an expected version was refused, from the document as it is now: gone (NOT_FOUND) or at another
 * version (VERSION_CONFLICT with `currentVersion`).
 */
export function versionProblem(stored: { readonly version: number } | null): AppError {
  return stored === null
    ? { code: 'NOT_FOUND' }
    : { code: 'VERSION_CONFLICT', params: { currentVersion: stored.version } };
}
