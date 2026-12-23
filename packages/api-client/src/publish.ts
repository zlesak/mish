import { ApiError, isApiError } from './problem';

/** No answer, or only a server's or gateway's error: the request may have been done all the same. */
export const isUnanswered = (error: unknown): boolean =>
  !isApiError(error) || error.status >= 500 || error.status === 408;

/**
 * Publishes the `version` the author has just saved. After a publish without an answer the object is read again.
 * `changed`: someone else has changed it since the save. `unknown`: it could not be read. The publish's error is thrown
 * when nothing was published.
 */
export async function publishSaved(
  publish: () => Promise<unknown>,
  read: () => Promise<{ version?: number; state?: string }>,
  version: number,
): Promise<'published' | 'changed' | 'unknown'> {
  try {
    await publish();
  } catch (error) {
    if (isApiError(error) && error.code === 'VERSION_CONFLICT') return 'changed';
    if (!isUnanswered(error)) throw error;
    const found = await read().catch(() => undefined);
    if (!found) return 'unknown';
    // A publish adds one version.
    if (found.state === 'published' && (found.version === version || found.version === version + 1)) return 'published';
    if (found.version !== version) return 'changed';
    throw error;
  }
  return 'published';
}

/**
 * The version to write over. `saved` is that of a publish whose result is unknown: the object is read first and written
 * over only while it is still the draft that save left. Anything else fails as a version conflict before anything is
 * sent, so no version is taken over silently: it may be published by now.
 */
export async function nextVersion(
  read: () => Promise<{ version?: number; state?: string }>,
  opened = 1,
  saved?: number,
): Promise<number> {
  if (saved === undefined) return opened;
  const found = await read();
  if (found.version === saved && found.state === 'draft') return saved;
  throw new ApiError({ type: 'about:blank', title: 'Conflict', status: 409, code: 'VERSION_CONFLICT' });
}
