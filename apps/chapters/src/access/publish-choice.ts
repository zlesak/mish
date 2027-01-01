import type { ChapterAccessGrant, PublishAccess } from '@mish/api-client/chapters';
import { intervalToUtc } from '@mish/access';

/**
 * Who a chapter is published for (#248, CRS-023), as the publish dialog holds it: nobody (the default of a chapter without
 * any access, CRS-013), all signed-in users, or selected groups and students with optional days from and until. The
 * server checks everything again; this only prepares the request and the dialog's own messages. Kept out of the dialog's chunk (the editor needs it).
 */
export interface Chosen {
  readonly id: string;
  readonly name: string;
}

/** `none`: nobody is added; a chapter without any access then has no reader. */
export type Audience = 'none' | 'all-authenticated' | 'selected';

export interface PublishChoice {
  /** Null until the author picks one: then it follows the access the chapter has (`ChapterReaders.fallback`). */
  readonly audience: Audience | null;
  readonly groups: readonly Chosen[];
  readonly students: readonly Chosen[];
  /** Local days (`YYYY-MM-DD`, empty = open), as the date fields give them. */
  readonly from: string;
  readonly to: string;
}

/** The contract's limit of chosen readers (`PublishAccess.targets`, maxItems). */
export const MAX_PUBLISH_TARGETS = 50;

export const DEFAULT_CHOICE: PublishChoice = {
  audience: null,
  groups: [],
  students: [],
  from: '',
  to: '',
};

/** What the access the chapter already has means for the choice (CRS-023). */
export interface ChapterReaders {
  /** It has some (direct or a course's, whether it applies now or not): it stays, confirming alone adds nothing. */
  readonly keeps: boolean;
  /** Always the least; "all signed-in" only where the chapter's own direct grant opens it to everybody now. */
  readonly fallback: Audience;
  /** None of its access applies now: after publishing as it is, no student reads it. */
  readonly nobody: boolean;
}

/** A new chapter, or one without any access. */
export const NO_READERS: ChapterReaders = { keeps: false, fallback: 'none', nobody: true };

/** The audience the dialog shows. `none` is offered only where it is the default; elsewhere it means "as it is". */
export const audienceOf = (choice: PublishChoice, readers: ChapterReaders): Audience =>
  choice.audience === null || (choice.audience === 'none' && readers.fallback !== 'none')
    ? readers.fallback
    : choice.audience;

const isDirectAll = (grant: ChapterAccessGrant): boolean =>
  grant.origin.type === 'direct' && grant.target.type === 'all-authenticated';

/** Any direct "all signed-in", whenever it applies: "selected" is refused beside it (409). */
export const hasDirectAll = (grants: readonly ChapterAccessGrant[]): boolean => grants.some(isDirectAll);

/** A direct "all signed-in" that applies now: the chapter is open to all. */
export const openToAll = (grants: readonly ChapterAccessGrant[]): boolean =>
  grants.some((g) => isDirectAll(g) && g.active);

export function readersOf(grants: readonly ChapterAccessGrant[]): ChapterReaders {
  if (grants.length === 0) return NO_READERS;
  // Beside an "all" that does not apply now "selected" is refused: nobody is preselected.
  const fallback = openToAll(grants) ? 'all-authenticated' : hasDirectAll(grants) ? 'none' : 'selected';
  return { keeps: true, fallback, nobody: !grants.some((g) => g.active) };
}

export type ChoiceProblem =
  'none-chosen' | 'too-many' | 'order' | 'invalid' | 'unfinished-from' | 'unfinished-to' | 'unfinished-both';

/** The ids of the date fields of "selected": a date begun in one of them stops the publish (#1070). */
export const PUBLISH_FROM_ID = 'publish-access-from';
export const PUBLISH_TO_ID = 'publish-access-to';

/** The request's `access`, or what is wrong with the choice (shown in the dialog; nothing is sent). */
export function publishAccess(
  choice: PublishChoice,
  readers: ChapterReaders = NO_READERS,
): { ok: true; access: PublishAccess } | { ok: false; problem: ChoiceProblem } {
  const audience = audienceOf(choice, readers);
  // Left to the chapter's own access: nothing is added, whatever that access is by now.
  const asItIs = { ok: true, access: { audience: 'existing' } } as const;
  if (audience === 'none') return asItIs;
  if (audience === 'all-authenticated')
    return readers.keeps && choice.audience === null ? asItIs : { ok: true, access: { audience } };
  const targets = [
    ...choice.groups.map((g) => ({ type: 'group' as const, groupId: g.id })),
    ...choice.students.map((s) => ({ type: 'user' as const, userId: s.id })),
  ];
  if (targets.length === 0)
    return readers.keeps && !choice.from && !choice.to ? asItIs : { ok: false, problem: 'none-chosen' };
  if (targets.length > MAX_PUBLISH_TARGETS) return { ok: false, problem: 'too-many' };
  const interval = intervalToUtc(choice.from, choice.to);
  if (!interval.ok) return { ok: false, problem: interval.reason };
  return {
    ok: true,
    access: {
      audience: 'selected',
      targets,
      ...(interval.validFrom ? { validFrom: interval.validFrom } : {}),
      ...(interval.validTo ? { validTo: interval.validTo } : {}),
    },
  };
}

/**
 * DEVCR MAJOR-2: a publish refused after the draft was saved (409 ACCESS_ALL_EXISTS / ALREADY_PUBLISHED, 422
 * GROUP_NOT_FOUND): the edit page shows the problem's own text and the dialog starts from the same choice again (never
 * silently back to "all signed-in"). Carried in the navigation state to the edit page.
 */
export interface PublishFailure {
  /** The unpublished models the server refused the publish for (MODEL_NOT_PUBLISHED, CH-075). */
  readonly models?: readonly { readonly id: string; readonly name?: string | null }[] | undefined;
  readonly problem: string | null;
}
