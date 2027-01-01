import { currentContext } from '../logging/context';
import type { AppError } from '../result/problem';

/** Who made the write that gave a document its `version`. A later write that names nobody leaves it outdated. */
export interface LastSave {
  readonly by: string;
  readonly version: number;
}

/**
 * The field a versioned write stores next to its new `version`: `by` is the signed-in caller unless the write runs
 * outside a request and says whose it is. Nothing when nobody is known.
 */
export function lastSave(version: number, by = currentContext()?.userId): { lastSave?: LastSave } {
  return by === undefined ? {} : { lastSave: { by, version } };
}

/** What the conflict's answer may say about the writer is decided from the document as it is now. */
export interface VersionedDocument {
  readonly version: number;
  readonly lastSave?: LastSave | undefined;
  readonly ownerId?: string | null | undefined;
  readonly ownerIds?: readonly string[] | undefined;
  readonly collaborators?: readonly { readonly userId: string; readonly right: string }[] | undefined;
}

/**
 * Why a write over an expected version was refused, from the document as it is now: gone (NOT_FOUND) or at another
 * version (VERSION_CONFLICT with `currentVersion`). `savedBy` is who wrote that version, where it is known, with who may
 * edit the document now; it is never part of the answer as it is, the app turns it into a name (or "you") for them.
 */
export function versionProblem(stored: VersionedDocument | null): AppError {
  if (stored === null) return { code: 'NOT_FOUND' };
  const { version, lastSave: last } = stored;
  const editors = [
    ...(stored.ownerId ? [stored.ownerId] : []),
    ...(stored.ownerIds ?? []),
    ...(stored.collaborators ?? []).filter((c) => c.right === 'edit').map((c) => c.userId),
  ];
  return {
    code: 'VERSION_CONFLICT',
    params: { currentVersion: version },
    ...(last?.version === version ? { savedBy: { id: last.by, editors } } : {}),
  };
}
