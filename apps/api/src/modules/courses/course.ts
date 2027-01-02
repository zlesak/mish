import { z } from 'zod';
import { subjectSchema, type LastSave } from '@mish/service-kit';
import { grantGroupFields, type GrantedGroup } from '../../shared/grant-group';
import { queryText } from '../../shared/query-text';
import { queryValues } from '../../shared/query-values';
import { idSchema, nameKey } from './group';

/**
 * Courses of the `courses` module (docs/api/course.yaml `/courses/**`, ADR 0003, ADR 0009 R85, R86; CRS-004…006,
 * CRS-024…032). A course orders chapters and grants them in bulk; it carries no permission of its own: its grants are
 * written out as inherited grants of its chapters by `chapters` (events CourseAccessGranted, CourseAccessRevoked,
 * CourseChaptersChanged, CourseDeleted). Enrollments stay `x-mish-status: planned` (R85).
 */
export const COURSES_COLLECTION = 'courses_courses';
/**
 * One document per course owner, `{ _id: sub }`, written by every write that makes someone an owner (createCourse,
 * updateCourse adding co-owners) in its transaction: concurrent writes for one owner conflict and are retried, so the
 * CRS-031 count read after it includes the other's course (as GROUP_OWNERS_COLLECTION for groups, CRS-021).
 */
export const COURSE_OWNERS_COLLECTION = 'courses_course_owners';

/** CRS-031: an owner has at most this many courses. */
export const MAX_COURSES_PER_OWNER = 200;
/** CRS-031, `chapterIds` maxItems: a course has at most this many chapters. */
export const MAX_COURSE_CHAPTERS = 100;
/**
 * At most this many grants per course (as MAX_ACCESS_GRANTS of a chapter): each grant becomes an inherited grant of
 * every chapter it reaches, and `chapters` keeps them all in one projection document.
 */
export const MAX_COURSE_GRANTS = 500;
/** `Course.ownerIds`: no bound in the contract; a course is shared by a few teachers. Over this = 400. */
export const MAX_COURSE_OWNERS = 50;

export type CourseState = 'draft' | 'published';

export interface CourseTarget {
  readonly type: 'user' | 'group' | 'all-authenticated';
  readonly userId?: string;
  readonly groupId?: string;
}

export interface CourseGrantDocument {
  readonly id: string;
  readonly target: CourseTarget;
  readonly validFrom: Date | null;
  readonly validTo: Date | null;
  readonly creatorId: string;
  /** CRS-035: granted by an admin → reaches every chapter of the course; else those its creator owns or shares. */
  readonly createdByAdmin: boolean;
  readonly created: Date;
}

export interface CourseDocument {
  _id: string;
  name: string;
  /** `name` normalized for filtering and sorting (lower case, no diacritics). */
  nameKey: string;
  description: string | null;
  state: CourseState;
  /** D6: permissions use ownerIds (`course-owner`); creatorId is history. Never empty (CRS-024). */
  ownerIds: string[];
  /** Ordered, each once, ≤ MAX_COURSE_CHAPTERS (CRS-004, CRS-031). */
  chapterIds: string[];
  accessGrants: CourseGrantDocument[];
  creatorId: string;
  creatorName: string | null;
  /** `courseNameKey(creatorName)`, '' without a name: the order by author (SRC-008). */
  creatorNameKey: string;
  created: Date;
  updated: Date;
  /** Optimistic lock of updateCourse (name, description, state, chapters, owners). Grants do not change it. */
  version: number;
  /** Who wrote `version` (named in a save conflict); absent where nobody did. */
  lastSave?: LastSave;
  /**
   * Order of the course's events (docs/events.md `version` of Course* events): +1 on every write that publishes one
   * (create, update, grant, revoke); CourseDeleted carries revision + 1 (the tombstone). Separate from `version`, so
   * granting the course does not make an open course editor conflict.
   */
  revision: number;
}

// ------------------------------------------------------------------------------------------------------------ views

export interface CourseChapterView {
  readonly chapterId: string;
  readonly name: string;
  readonly state: CourseState;
  readonly accessible: boolean;
  /**
   * ADR 0010 R100, CRS-038: the course owners whose course grants reach the chapter (they own it or have a right to
   * it). Only for a teacher and an admin.
   */
  readonly grantingOwnerIds?: readonly string[];
  /**
   * CRS-045: whether a grant of the chapter that is not this course's holds now (its own one or another course's). Only
   * for the course owners and the admin.
   */
  readonly otherAccess?: boolean;
}

/** CRS-048: the students who lose something by the change, each once; `everyone` = the number is not known. */
export interface CourseImpactView {
  readonly students: number;
  readonly everyone: boolean;
  /** When all that is taken is still to come, the earliest day it would start. */
  readonly from: string | null;
  /** The chapters somebody loses, in course order. */
  readonly chapters: readonly { readonly chapterId: string; readonly students: number; readonly everyone: boolean }[];
}

/** A course owner with the display name, for those who manage the owners (CRS-033, #431); null = unknown or erased. */
export interface CourseOwnerView {
  readonly id: string;
  readonly name: string | null;
}

export interface CourseView {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly state: CourseState;
  readonly ownerIds: readonly string[];
  readonly chapterIds: readonly string[];
  readonly chapters?: readonly CourseChapterView[];
  /** Only for callers with `course.manage-owners`, only on getCourse and the writes (CRS-033). */
  readonly owners?: readonly CourseOwnerView[];
  readonly creatorId: string;
  readonly creatorName: string | null;
  readonly created: string;
  readonly updated: string;
  readonly version: number;
}

export interface CourseGrantView {
  readonly id: string;
  readonly courseId: string;
  readonly target: CourseTarget;
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly creatorId: string;
  /** CRS-044: the teacher who gave it; null for an admin's grant and for a teacher no longer known. */
  readonly creatorName: string | null;
  readonly createdByAdmin: boolean;
  readonly created: string;
  /** CRS-039: the course's chapters this grant does not reach (CRS-035); always empty for an admin's grant. */
  readonly unreachedChapterIds: readonly string[];
  /** Only for a `group` target: its name; null = the group no longer exists. */
  readonly groupName?: string | null;
  /** Only for a group of another than the caller: its owner's name; null = not known (CRS-019). */
  readonly groupOwnerName?: string | null;
  /** Only for a `user` target: the user's display name; null = unknown or erased. */
  readonly userName?: string | null;
}

/** A course as the caller sees it: `chapterIds` are only the chapters the caller may read now (CRS-006). */
export function toCourseView(
  doc: CourseDocument,
  readable: ReadonlySet<string>,
  chapters?: readonly CourseChapterView[],
  owners?: readonly CourseOwnerView[],
): CourseView {
  return {
    id: doc._id,
    name: doc.name,
    description: doc.description,
    state: doc.state,
    ownerIds: [...doc.ownerIds],
    chapterIds: doc.chapterIds.filter((id) => readable.has(id)),
    ...(chapters === undefined ? {} : { chapters }),
    ...(owners === undefined ? {} : { owners }),
    creatorId: doc.creatorId,
    creatorName: doc.creatorName,
    created: doc.created.toISOString(),
    updated: doc.updated.toISOString(),
    version: doc.version,
  };
}

/** What names a course grant's view needs: users (givers, students, group owners), groups, and who is looking. */
export interface GrantNames {
  readonly names: ReadonlyMap<string, string>;
  readonly groups: ReadonlyMap<string, GrantedGroup>;
  readonly viewer: string;
}

export function toGrantView(
  courseId: string,
  g: CourseGrantDocument,
  unreachedChapterIds: readonly string[],
  { names, groups, viewer }: GrantNames,
): CourseGrantView {
  return {
    id: g.id,
    courseId,
    target: g.target,
    validFrom: g.validFrom?.toISOString() ?? null,
    validTo: g.validTo?.toISOString() ?? null,
    creatorId: g.creatorId,
    creatorName: g.createdByAdmin ? null : (names.get(g.creatorId) ?? null),
    createdByAdmin: g.createdByAdmin,
    created: g.created.toISOString(),
    unreachedChapterIds: [...unreachedChapterIds],
    ...(g.target.type === 'group' ? grantGroupFields(groups.get(g.target.groupId ?? ''), names, viewer) : {}),
    ...(g.target.type === 'user' ? { userName: names.get(g.target.userId ?? '') ?? null } : {}),
  };
}

export const courseLocation = (id: string): string => `/api/courses/${id}`;
export const courseGrantLocation = (courseId: string, grantId: string): string =>
  `/api/courses/${courseId}/access-grants/${grantId}`;
export const courseNameKey = (name: string): string => nameKey(name);

// ---------------------------------------------------------------------------------------------------------- inputs

export { idSchema };
/** getCourseImpact `chapterId`: a chapter of the course; without it all of them. */
export const impactChapterSchema = idSchema.optional();
const expectedVersion = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;

/**
 * CourseInput: shape only (400). `chapterIds` unique and ≤ MAX_COURSE_CHAPTERS (CRS-031: the 101st is 400); whether
 * each chapter exists and may be read is a domain rule (422, the service). Name and description are bounded like a
 * group's (the contract gives no bound; see PV-3 report).
 */
export const courseInputSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  state: z.enum(['draft', 'published']).optional(),
  chapterIds: z.array(idSchema).max(MAX_COURSE_CHAPTERS).refine(unique, 'uniqueItems'),
});
export type CourseInput = z.infer<typeof courseInputSchema>;

/**
 * CourseUpdate: `ownerIds` optional (absent = unchanged), at least one (CRS-024, Q15: the last owner cannot be removed
 * → 400 REQUEST_INVALID at /ownerIds).
 */
export const courseUpdateSchema = courseInputSchema.extend({
  ownerIds: z.array(subjectSchema).min(1).max(MAX_COURSE_OWNERS).optional(),
  version: expectedVersion,
});
export type CourseUpdate = z.infer<typeof courseUpdateSchema>;

const flag = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

export const COURSE_SORT_FIELDS = ['name', 'created', 'updated', 'description', 'creatorId', 'creatorName'] as const;

export const courseListQuerySchema = z.object({
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(100).default(10),
  sortBy: z.enum(COURSE_SORT_FIELDS).default('name'),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
  name: queryText(200).optional(),
  /**
   * #449: the listing's search box (common.yaml SearchText): part of the course name, like `name` (both given = both
   * apply). Matched literally against `nameKey` (no case, no diacritics).
   */
  searchText: queryText(200).optional(),
  /**
   * #449: Stav of the listing. Narrows only: ANDed with the matrix filter, so a student (published courses only)
   * gets an empty page for `draft` (as listChapters, D7).
   */
  state: z.enum(['draft', 'published']).optional(),
  mine: flag,
  /** #1061: courses that have any of these among their owners; narrows only, as the other filters. */
  ownerId: queryValues(subjectSchema),
  visible: flag,
  chapterId: idSchema.optional(),
});
export type CourseListQuery = z.infer<typeof courseListQuerySchema>;
