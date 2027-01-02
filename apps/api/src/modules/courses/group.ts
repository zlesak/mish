import { z } from 'zod';
import { subjectSchema, type LastSave } from '@mish/service-kit';
import { normalizeSearchText } from '@mish/content';
import { queryText } from '../../shared/query-text';
import { queryValues } from '../../shared/query-values';

/**
 * Groups of the `courses` module (docs/api/course.yaml `/groups/**`, ADR 0007 R60–R62, CRS-014…020). In v1.1 the module
 * holds only manual groups: no courses, no enrollments (those operations stay `x-mish-status: planned`). Collection
 * names carry the module prefix (AR-02).
 */
export const GROUPS_COLLECTION = 'courses_groups';
/** One document per user: the failed join-code attempts of the last hour (CRS-018, join-limit.ts). */
export const JOIN_ATTEMPTS_COLLECTION = 'courses_join_attempts';

/**
 * One document per group owner, `{ _id: sub }`, written by every createGroup of that owner in its transaction: two
 * concurrent creations of one owner write the same document, so one of them conflicts and is retried after the other
 * committed, and the CRS-021 count it then reads includes the other's group (groups.service.ts `create`). It holds no
 * data beyond the owner's id and a counter of creations.
 */
export const GROUP_OWNERS_COLLECTION = 'courses_group_owners';

/** CRS-021 (#234): an owner has at most this many groups (ADR 0003 expects tens per teacher). */
export const MAX_GROUPS_PER_OWNER = 200;
/** CRS-015, `Group.memberIds` maxItems: a group has at most this many members (addGroupMembers and joinGroup). */
export const MAX_MEMBERS = 2000;
/** CRS-018: failed join-code attempts per user within JOIN_WINDOW_MS before every further attempt is 429. */
export const JOIN_ATTEMPT_LIMIT = 10;
export const JOIN_WINDOW_MS = 60 * 60_000;
/** R62: a code is valid for at most one year from now. */
export const MAX_CODE_VALIDITY_MS = 366 * 24 * 60 * 60_000;

export type GroupSource = 'manual' | 'moodle';

export interface JoinCodeDocument {
  /** HMAC-SHA-256 of the normalized code under the app's key (join-code.ts), hex. Never the code itself (CRS-017). */
  hash: string;
  validFrom: Date | null;
  validTo: Date;
  created: Date;
}

export interface GroupDocument {
  _id: string;
  name: string;
  /** `name` normalized for `name` filtering and sorting (lower case, no diacritics). */
  nameKey: string;
  description: string | null;
  source: GroupSource;
  /** D6: permissions use ownerId (`group-owner`); creatorId is history. */
  ownerId: string;
  creatorId: string;
  creatorName: string | null;
  created: Date;
  updated: Date;
  /** Optimistic lock of name and description (updateGroup). Members and the code do not change it (an open form). */
  version: number;
  /** Who wrote `version` (named in a save conflict); absent where nobody did. */
  lastSave?: LastSave;
  /** `sub` of the members, ≤ MAX_MEMBERS, each once. Indexed: CoursesPublicApi.groupIdsOf reads it per request. */
  memberIds: string[];
  joinCode: JoinCodeDocument | null;
  /** Bumped by every course grant to the group, so the grant and deleteGroup conflict (CRS-020). Never shown. */
  grantWrites?: number;
}

// ------------------------------------------------------------------------------------------------------------ views

export interface StudentSummary {
  readonly id: string;
  readonly name: string | null;
  readonly login: string | null;
}

export interface JoinCodeState {
  readonly validFrom: string | null;
  readonly validTo: string;
  readonly active: boolean;
  readonly created: string;
}

export interface GroupView {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly source: GroupSource;
  readonly external: null;
  readonly ownerId: string;
  /** Only for the admin (CRS-043); null = the owner is not a known user. */
  readonly ownerName?: string | null;
  readonly creatorId: string;
  readonly creatorName: string | null;
  readonly created: string;
  readonly updated: string;
  readonly version: number;
  readonly memberCount: number;
  readonly memberIds?: readonly string[];
  readonly members?: readonly StudentSummary[];
  readonly joinCode?: JoinCodeState | null;
}

/** R62: the code applies inside [validFrom, validTo], bounds included; no validFrom = from its creation. */
export function codeActive(code: Pick<JoinCodeDocument, 'validFrom' | 'validTo'>, now: Date): boolean {
  return (
    (code.validFrom === null || code.validFrom.getTime() <= now.getTime()) && code.validTo.getTime() >= now.getTime()
  );
}

export function joinCodeState(code: JoinCodeDocument, now: Date): JoinCodeState {
  return {
    validFrom: code.validFrom?.toISOString() ?? null,
    validTo: code.validTo.toISOString(),
    active: codeActive(code, now),
    created: code.created.toISOString(),
  };
}

/** A row of listGroups: memberCount, never the members or the code (course.yaml). */
export function toListView(doc: GroupDocument): GroupView {
  return {
    id: doc._id,
    name: doc.name,
    description: doc.description,
    source: doc.source,
    external: null,
    ownerId: doc.ownerId,
    creatorId: doc.creatorId,
    creatorName: doc.creatorName,
    created: doc.created.toISOString(),
    updated: doc.updated.toISOString(),
    version: doc.version,
    memberCount: doc.memberIds.length,
  };
}

/** Detail (getGroup and every write's answer): members with name and login, the code's state without the code. */
export function toDetailView(
  doc: GroupDocument,
  people: ReadonlyMap<string, { name: string; login: string | null; student: boolean }>,
  now: Date,
): GroupView {
  const members = doc.memberIds
    .map((id): StudentSummary => {
      const p = people.get(id);
      // Members who joined by code may be teachers or admins (R62): their login is not shown (S7, as searchStudents).
      return { id, name: p?.name ?? null, login: p?.student === true ? p.login : null };
    })
    .sort((a, b) => compareNames(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    ...toListView(doc),
    memberIds: [...doc.memberIds],
    members,
    joinCode: doc.joinCode === null ? null : joinCodeState(doc.joinCode, now),
  };
}

/** Members sorted by name (course.yaml), erased ones (`name: null`) last. */
function compareNames(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a.localeCompare(b, 'cs');
}

export const groupLocation = (id: string): string => `/api/groups/${id}`;
export const nameKey = (name: string): string => normalizeSearchText(name);

// ---------------------------------------------------------------------------------------------------------- inputs

/** common.yaml `Id`. */
export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const expectedVersion = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const dateTime = z.iso.datetime({ offset: true });

/** GroupInput: shape only (400); the trimmed name must not be empty (422 REQUIRED, in the service). */
export const groupInputSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
});
export type GroupInput = z.infer<typeof groupInputSchema>;

export const groupUpdateSchema = groupInputSchema.extend({ version: expectedVersion });
export type GroupUpdate = z.infer<typeof groupUpdateSchema>;

/** GroupMembersInput: 1–500 distinct `sub`. */
export const groupMembersSchema = z.object({
  userIds: z
    .array(subjectSchema)
    .min(1)
    .max(500)
    .refine((ids) => new Set(ids).size === ids.length, 'uniqueItems'),
});
export type GroupMembersInput = z.infer<typeof groupMembersSchema>;

/** JoinCodeInput (additionalProperties: false). */
export const joinCodeInputSchema = z.strictObject({
  validFrom: dateTime.nullable().optional(),
  validTo: dateTime,
});
export type JoinCodeInput = z.infer<typeof joinCodeInputSchema>;

/** GroupJoinInput (additionalProperties: false): 1–32 characters as typed; the shape of the code is checked later. */
export const groupJoinSchema = z.strictObject({ code: z.string().min(1).max(32) });

export const ownerChangeSchema = z.object({ ownerId: subjectSchema, version: expectedVersion });
export type OwnerChange = z.infer<typeof ownerChangeSchema>;

export const memberIdSchema = subjectSchema;

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(100).default(10),
  name: queryText(200).optional(),
  source: z.enum(['manual', 'moodle']).optional(),
  // #1061: whose the group is, and who is in it. Both narrow what the matrix filter allows.
  ownerId: queryValues(subjectSchema),
  memberId: queryValues(subjectSchema),
});
export type ListQuery = z.infer<typeof listQuerySchema>;
