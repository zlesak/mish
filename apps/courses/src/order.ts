/** A chapter in the course editor: what the list shows; the order of the array is the course's order (CRS-004). */
export interface EditorChapter {
  chapterId: string;
  name: string;
  state: 'draft' | 'published';
  /**
   * The course owners whose course grants reach the chapter (`CourseChapter.grantingOwnerIds`, ADR 0010 R100,
   * CRS-038): they own it or have a right to it. Undefined for a chapter just picked and not saved yet – the viewer
   * picked it, so it is hers or shared with her and her grants reach it.
   */
  grantingOwnerIds?: readonly string[];
}

/** A chapter the viewer's course grants do not reach (ADR 0010 R100). */
export type ReachBadge = 'coOwners' | 'outside';

/**
 * The reach badge of a chapter for the viewer (ADR 0010 R100, CRS-038): none when her course grants reach it (she owns
 * it or has a right to it) or when every grant of hers does (`reachesAll`: an admin); `coOwners` when only a co-owner's
 * grants reach it ("Jen zpřístupnění spoluvlastníků"); `outside` when no owner's grant does ("Mimo zpřístupnění
 * kurzu": only an admin's).
 */
export function reachBadge(
  grantingOwnerIds: readonly string[] | undefined,
  viewerId: string | undefined,
  reachesAll: boolean,
): ReachBadge | null {
  if (reachesAll || grantingOwnerIds === undefined) return null;
  if (viewerId !== undefined && grantingOwnerIds.includes(viewerId)) return null;
  return grantingOwnerIds.length > 0 ? 'coOwners' : 'outside';
}

/** The most chapters a course holds (CRS-031, `chapterIds` maxItems 100). */
export const MAX_COURSE_CHAPTERS = 100;

/** `items` with the item at `from` moved to `to` (both clamped); the same array when nothing moves. */
export function move<T>(items: readonly T[], from: number, to: number): readonly T[] {
  const target = Math.max(0, Math.min(items.length - 1, to));
  if (from < 0 || from >= items.length || from === target) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved as T);
  return next;
}

/** What the course's saved content says about students and one of its chapters. */
export type Seen = 'draft' | 'yes' | 'courseDraft' | 'no';

/** The parts of a course grant that say whether it opens a chapter now. */
export interface ReachingGrant {
  unreachedChapterIds?: readonly string[] | undefined;
  validFrom?: string | null | undefined;
  validTo?: string | null | undefined;
}

export const opensNow = ({ validFrom, validTo }: ReachingGrant, now: number) =>
  (!validFrom || Date.parse(validFrom) <= now) && (!validTo || now <= Date.parse(validTo));

/**
 * Whether students see a chapter, as far as the course's answers tell: a draft is hidden; a course grant that holds now
 * and reaches the saved chapter opens it. The chapter's own grants are not asked for, so nothing is said about
 * "nobody": only that the course opens it to nobody. Null = not known (the grants are not read, or not saved yet).
 */
export function seenBy(
  chapter: Pick<EditorChapter, 'chapterId' | 'state'>,
  {
    grants,
    saved,
    published,
    now,
  }: {
    grants: readonly ReachingGrant[] | undefined;
    /** The chapters the course holds on the server. */
    saved: readonly string[];
    published: boolean;
    now: number;
  },
): Seen | null {
  if (chapter.state === 'draft') return 'draft';
  if (!grants || !saved.includes(chapter.chapterId)) return null;
  if (!grants.some((g) => opensNow(g, now) && !g.unreachedChapterIds?.includes(chapter.chapterId))) return 'no';
  return published ? 'yes' : 'courseDraft';
}
