// CH-070: which linked chapters some readers of this one may not open. The readers are this chapter's own grants (and,
// in the publish dialog, the ones being chosen); the server compares them with the targets and names only the chapters.
import { useMemo } from 'react';
import { useGetChapterLinkReach, type ChapterAccessGrant } from '@mish/api-client/chapters';
import { targetKey, type ChapterContent } from '@mish/content';
import { distinctTargets } from '../editor/useLinkTargets';
import { audienceOf, readersOf, type PublishChoice } from './publish-choice';

/** The endpoint's limit of groups; with more, the targets are compared as for single students. */
const MAX_GROUPS = 100;

export interface LinkReaders {
  readonly everybody: boolean;
  readonly students: boolean;
  readonly groupIds: readonly string[];
}

/** Who reads a chapter with these grants (the ones not over), with what `choice` would add by publishing. */
export function linkReaders(grants: readonly ChapterAccessGrant[], choice?: PublishChoice): LinkReaders {
  const now = new Date().toISOString();
  const targets = grants.filter((g) => !g.validTo || g.validTo >= now).map((g) => g.target);
  const audience = choice ? audienceOf(choice, readersOf(grants)) : 'none';
  const chosen = choice && audience === 'selected' ? choice : undefined;
  const groupIds = [
    ...new Set([
      ...targets.flatMap((t) => (t.type === 'group' && t.groupId ? [t.groupId] : [])),
      ...(chosen?.groups.map((g) => g.id) ?? []),
    ]),
  ].sort();
  return {
    everybody: audience === 'all-authenticated' || targets.some((t) => t.type === 'all-authenticated'),
    students:
      targets.some((t) => t.type === 'user') || Boolean(chosen?.students.length) || groupIds.length > MAX_GROUPS,
    groupIds: groupIds.slice(0, MAX_GROUPS),
  };
}

const NOBODY: LinkReaders = { everybody: false, students: false, groupIds: [] };

/**
 * The `targetKey`s of the chapters linked from `content` that not all of `readers` may open. Nothing is asked without
 * links or readers; while it is not known (loading, offline) nothing is judged, and `pending` says it is being read.
 */
export function useRestrictedTargets(
  content: ChapterContent | null,
  readers: LinkReaders | null,
  ownId: string | undefined,
): { restricted: ReadonlySet<string>; pending: boolean } {
  const ids = useMemo(
    () =>
      distinctTargets(content)
        .filter((t) => t.kind === 'chapter' && t.id !== ownId)
        .map((t) => t.id)
        .sort(),
    [content, ownId],
  );
  const { everybody, students, groupIds } = readers ?? NOBODY;
  const enabled = ids.length > 0 && (everybody || students || groupIds.length > 0);
  const reach = useGetChapterLinkReach(
    { chapterId: ids, everybody, students, groupId: [...groupIds] },
    { query: { enabled, staleTime: 60_000, retry: false } },
  );
  const key = (enabled ? (reach.data?.restrictedChapterIds ?? []) : []).join('|');
  const restricted = useMemo(
    () => new Set(key.split('|').flatMap((id) => (id ? [targetKey({ kind: 'chapter', id })] : []))),
    [key],
  );
  return { restricted, pending: enabled && reach.isPending };
}
