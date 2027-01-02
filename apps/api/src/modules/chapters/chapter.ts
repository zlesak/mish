import { z } from 'zod';
import { SUBJECT_MAX_LENGTH, subjectSchema, type LastSave } from '@mish/service-kit';
import { queryText } from '../../shared/query-text';
import type { ChapterContent, MainArea } from '@mish/content';
import type { DiffSummary } from '@mish/content/compare';
import { queryValues } from '../../shared/query-values';
import type { Principal } from '@mish/service-kit';

/**
 * The chapter resource (docs/api/chapter.yaml, ADR 0005 R25): content, the main model and the subchapter models as ids
 * only (CH-013), plus the chapter's direct access grants (ADR 0003: the `chapters` module holds them, so reads and
 * lists filter by them over its own data). Collection name = module prefix (AR-02).
 */
export const CHAPTERS_COLLECTION = 'chapters';
/**
 * One document per group a chapter was granted to (CRS-020, docs/events.md): `deletedAtVersion` is the tombstone the
 * `GroupDeleted` consumer leaves; createChapterAccessGrant writes the same document in its transaction, so the two
 * cannot both commit on stale snapshots (write conflict, DEVCR-V11-1 N9). TTL on `expiresAt` (7 days, events.md).
 */
export const GROUP_GUARDS_COLLECTION = 'chapters_groups';
export const GROUP_GUARD_TTL_MS = 7 * 24 * 60 * 60_000;

export interface GroupGuardDocument {
  /** The group's id. */
  _id: string;
  /** null = the group was not deleted as far as `chapters` knows. */
  deletedAtVersion: number | null;
  expiresAt: Date;
}

export type PublicationState = 'draft' | 'published';

export interface SubchapterModel {
  readonly headingBlockId: string;
  readonly modelId: string;
}

export interface AccessTarget {
  readonly type: 'user' | 'group' | 'all-authenticated';
  readonly userId?: string;
  readonly groupId?: string;
}

export interface AccessGrantDocument {
  readonly id: string;
  readonly target: AccessTarget;
  /** Inclusive bounds; null = unbounded (CRS-003). */
  readonly validFrom: Date | null;
  readonly validTo: Date | null;
  readonly origin: { readonly type: 'direct' | 'course'; readonly courseId?: string; readonly courseGrantId?: string };
  readonly creatorId: string;
  readonly created: Date;
}

/**
 * ADR 0010 R99 (#393): what a collaborator may do with a chapter. `share` = add it to her courses, and her course
 * grants reach it (R100, R101); `edit` (step 2, #394, R106) = a co-author: also edit the content, import into the
 * chapter, read and restore its history and read the collaborators; includes `share`.
 */
export type CollaboratorRight = 'share' | 'edit';

export interface ChapterCollaborator {
  readonly userId: string;
  readonly right: CollaboratorRight;
}

/** CRS-034: at most this many collaborators per chapter (they live in the chapter document). */
export const MAX_COLLABORATORS = 50;

export interface ChapterDocument {
  _id: string;
  name: string;
  /** `normalizeSearchText(name)` (SRC-008): the name is searched and sorted by it. */
  nameKey: string;
  description: string | null;
  content: ChapterContent;
  mainModelId: string;
  subchapterModels: SubchapterModel[];
  /** CH-050: a main area of the shown model per subchapter (or the introduction). Missing = none (D8: no backfill). */
  mainAreas?: MainArea[];
  /** Derived (CH-017): main model first, then distinct subchapter models in document order. */
  modelIds: string[];
  state: PublicationState;
  /** D6: permissions use ownerId; creatorId is the historical author. */
  ownerId: string | null;
  creatorId: string;
  creatorName: string | null;
  /** `normalizeSearchText(creatorName)`, '' without a name: the author is searched and sorted by it. */
  creatorNameKey: string;
  created: Date;
  updated: Date;
  /** F18 / CH-023: optimistic locking, 1 for a new chapter, +1 on every write. */
  version: number;
  /** Who wrote `version` (named in a save conflict); absent where nobody did. */
  lastSave?: LastSave;
  accessGrants: AccessGrantDocument[];
  /**
   * ADR 0010 R99 (CRS-034): teachers the owner shares the chapter with, each once, never the owner (R105). Missing =
   * none (D8: no backfill). Not part of any view; the caller sees only her own right (`myRight`).
   */
  collaborators?: ChapterCollaborator[];
  /**
   * PV-13 (CH-042): who saved the current name and content and when (create, update, restore). The history records
   * them with the state a later save replaces. Not part of the chapter's views (the history shows them).
   */
  savedBy?: string;
  savedAt?: Date;
  /**
   * What that save changed (CH-079) and the name given to the current state (CH-080); both go to the history with the
   * state. Missing = null. Read only by the history operations.
   */
  savedChanges?: DiffSummary | null;
  savedLabel?: string | null;
  /** Bumped by every naming of a version, so that namings and saves of one chapter conflict (the limit holds). */
  labelSync?: number;
  /**
   * PV-3 (course-grants.ts): a counter every writer of inherited course grants bumps on each chapter it decides about,
   * so two such transactions always conflict on the chapter (no write skew between a course event and an owner change).
   * Not part of any view.
   */
  courseSync?: number;
  /** Bumped when the chapter is marked as the public sample, so that a concurrent unpublish conflicts. No view. */
  sampleSync?: number;
  /**
   * CH-039 (PV-8, chapter-issues.ts): the number of broken links to a model area in the content, stored. Written by the
   * chapter's content writes and by the model-event consumer; `hasIssues=true` lists `issueCount > 0`. Missing = 0 (D8).
   */
  issueCount?: number;
  /**
   * PV-8: bumped by the model-event consumer on every chapter it recomputes (a concurrent write of a chapter it sees
   * conflicts). A write that newly adds the chapter to a model is caught by the guard per model (chapter-issues.ts). No
   * view.
   */
  issueSync?: number;
}

/** At most this many direct grants per chapter: the grants live in the chapter document. */
export const MAX_ACCESS_GRANTS = 500;
/** Mongo's limit for one document: 16 MiB of BSON (DEVCR-M2-5 MINOR-2: more than the JSON of the same content). */
export const MAX_DOCUMENT_BSON = 16 * 1024 * 1024;
/**
 * What a content write (create, update) may leave the stored document at: the BSON limit minus room for the grants
 * (MAX_ACCESS_GRANTS × ~250 B ≈ 125 kB), so a chapter at its content limit can still be published and granted.
 */
export const CONTENT_WRITE_BSON_BUDGET = MAX_DOCUMENT_BSON - 256 * 1024;
/** What any other write (state, owner, a grant) may leave it at. */
export const OTHER_WRITE_BSON_BUDGET = MAX_DOCUMENT_BSON - 16 * 1024;

/** CH-029: at most 20 distinct models per chapter (main + subchapters), one `listModelsByIds` call. */
export const MAX_CHAPTER_MODELS = 20;

// ------------------------------------------------------------------------------------------------------------- views

export interface QuickChapterView {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly creatorId: string;
  readonly creatorName: string | null;
  readonly created: string;
  readonly updated: string;
  readonly version: number;
  readonly ownerId: string | null;
  readonly state: PublicationState;
  readonly mainModelId: string;
  readonly modelIds: readonly string[];
  /**
   * Only in listChapters and listChapterReadingProgress (MOD-041): the picture of the main model, for a caller who may
   * read that model; null otherwise, and when it has none.
   */
  readonly mainModelPictureId?: string | null;
  /** Only in the `hasIssues=true` list (CH-039): the stored number of broken area links. */
  readonly issueCount?: number;
  /** ADR 0010 R99, SRC-026: the caller's right to the chapter; only for a teacher or an admin. */
  readonly myRight?: MyRight;
}

export type MyRight = 'owner' | CollaboratorRight | null;

export interface ChapterView extends QuickChapterView {
  readonly content: ChapterContent;
  readonly subchapterModels: readonly SubchapterModel[];
  readonly mainAreas: readonly MainArea[];
}

export interface AccessGrantView {
  readonly id: string;
  readonly chapterId: string;
  readonly target: AccessTarget;
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly origin: AccessGrantDocument['origin'];
  readonly active: boolean;
  /** Only for a `group` target (v1.1): the group's name from `courses`; null = the group no longer exists (CRS-020). */
  readonly groupName?: string | null;
  /** Only for a group of another than the caller: its owner's name; null = not known (CRS-019). */
  readonly groupOwnerName?: string | null;
  /** Only for a `user` target (#234, CRS-022): the user's display name from `users`; null = unknown or erased. */
  readonly userName?: string | null;
  readonly creatorId: string;
  readonly created: string;
}

/**
 * The caller's right to a chapter (ADR 0010 R99, SRC-026): `owner`, her collaborator right, or null. Only a teacher or
 * an admin gets it (`undefined` for anyone else: a student learns nothing about who shares what, T-B9-12).
 */
export function myRight(
  doc: Pick<ChapterDocument, 'ownerId' | 'collaborators'>,
  principal: Principal | undefined,
): MyRight | undefined {
  if (principal === undefined || !(principal.roles.has('teacher') || principal.roles.has('admin'))) return undefined;
  if (doc.ownerId !== null && doc.ownerId === principal.sub) return 'owner';
  return doc.collaborators?.find((c) => c.userId === principal.sub)?.right ?? null;
}

/** The ids of a chapter's collaborators with a right that includes `share` (R100: `share` and `edit`). */
export const sharingIds = (doc: Pick<ChapterDocument, 'collaborators'>): string[] =>
  (doc.collaborators ?? []).map((c) => c.userId);

/** `principal`: the caller, for `myRight` (teacher and admin only); without it the view has none. */
export function toQuickView(
  doc: Omit<ChapterDocument, 'content' | 'accessGrants' | 'subchapterModels' | 'mainAreas'>,
  principal?: Principal,
): QuickChapterView {
  const right = myRight(doc, principal);
  return {
    id: doc._id,
    name: doc.name,
    description: doc.description,
    creatorId: doc.creatorId,
    creatorName: doc.creatorName,
    created: doc.created.toISOString(),
    updated: doc.updated.toISOString(),
    version: doc.version,
    ownerId: doc.ownerId,
    state: doc.state,
    mainModelId: doc.mainModelId,
    modelIds: doc.modelIds,
    ...(right === undefined ? {} : { myRight: right }),
  };
}

/** Detail: no `models`, no `quizzes` (CH-011, R25, #73). */
export function toView(doc: ChapterDocument, principal?: Principal): ChapterView {
  const { content, subchapterModels, mainAreas = [] } = doc;
  return { ...toQuickView(doc, principal), content, subchapterModels, mainAreas };
}

/** Fields a list reads: never the content or the grants (CH-014). */
export const LIST_PROJECTION = {
  content: 0,
  accessGrants: 0,
  subchapterModels: 0,
  mainAreas: 0,
  nameKey: 0,
  creatorNameKey: 0,
  issueSync: 0,
} as const;

/** API paths are served under /api. */
export const chapterLocation = (id: string): string => `/api/chapters/${id}`;
export const grantLocation = (chapterId: string, grantId: string): string =>
  `/api/chapters/${chapterId}/access-grants/${grantId}`;

// ---------------------------------------------------------------------------------------------------------- inputs

/** common.yaml `Id`. */
export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const blockIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const expectedVersion = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/**
 * ChapterInput. Shape only (400); domain rules (422) come after, in the service. Unknown and read-only keys (id,
 * creatorId, created, state …) are dropped, so a client cannot set them (CH-006, CH-007). `content` is validated by
 * `parseContent` of @mish/content, which also sanitizes it (T-B7-01), so it is taken as is here.
 */
export const chapterInputSchema = z.object({
  name: z.string().min(1).max(200),
  /** DEVCR-M2-5 MINOR-4: a list row carries the description, so it is bounded (contract `maxLength: 2000`). */
  description: z.string().max(2000).nullable().optional(),
  content: z.unknown().refine((v) => v !== undefined, 'required'),
  mainModelId: idSchema,
  subchapterModels: z
    .array(z.object({ headingBlockId: blockIdSchema, modelId: idSchema }))
    .max(200)
    .optional(),
  /** CH-050: at most one per subchapter and one for the introduction (`headingBlockId` null). */
  mainAreas: z
    .array(
      z.object({
        headingBlockId: blockIdSchema.nullable(),
        textureId: z.string().min(1).max(64),
        areaId: z.string().min(1).max(64),
      }),
    )
    .max(201)
    .optional(),
});
export type ChapterInput = z.infer<typeof chapterInputSchema>;

export const chapterUpdateSchema = chapterInputSchema.extend({ version: expectedVersion });
export type ChapterUpdate = z.infer<typeof chapterUpdateSchema>;

export const versionInputSchema = z.object({ version: expectedVersion });

/** changeChapterOwner (ChapterOwnerChange): `keepPreviousOwnerAs: 'edit'` keeps the previous owner as a co-author (O5). */
export const ownerChangeSchema = z.object({
  ownerId: subjectSchema,
  version: expectedVersion,
  keepPreviousOwnerAs: z.literal('edit').optional(),
});
export type OwnerChange = z.infer<typeof ownerChangeSchema>;

/** putChapterCollaborator (CRS-034): `share`, or `edit` (a co-author, step 2, #394; includes `share`). */
export const collaboratorInputSchema = z.strictObject({ right: z.enum(['share', 'edit']) });
export type CollaboratorInput = z.infer<typeof collaboratorInputSchema>;
/** The `userId` path parameter: a `sub` (as ownerChangeSchema's ownerId). */
export const collaboratorIdSchema = subjectSchema;

export const deleteQuerySchema = z.object({ version: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });

const dateTime = z.iso.datetime({ offset: true });

/** At most this many readers (groups, students) chosen when publishing (#248, CRS-023). */
export const MAX_PUBLISH_TARGETS = 50;

/**
 * publishChapter (#248, CRS-023): the version and, optionally, who reads. Without `access` (or with `existing`) no
 * grant is added (CRS-013); `all-authenticated` grants "all signed-in"; `selected` grants exactly these groups and
 * students, optionally from–to, in the same write that publishes.
 */
export const publishInputSchema = z.object({
  version: expectedVersion,
  access: z
    .discriminatedUnion('audience', [
      z.strictObject({ audience: z.literal('all-authenticated') }),
      z.strictObject({ audience: z.literal('existing') }),
      z.strictObject({
        audience: z.literal('selected'),
        targets: z
          .array(
            z.discriminatedUnion('type', [
              z.strictObject({ type: z.literal('user'), userId: subjectSchema }),
              z.strictObject({ type: z.literal('group'), groupId: idSchema }),
            ]),
          )
          .min(1)
          .max(MAX_PUBLISH_TARGETS),
        validFrom: dateTime.nullable().optional(),
        validTo: dateTime.nullable().optional(),
      }),
    ])
    .optional(),
});
export type PublishInput = z.infer<typeof publishInputSchema>;
export type PublishAccess = NonNullable<PublishInput['access']>;

export const SORT_FIELDS = ['name', 'created', 'updated', 'description', 'creatorId', 'creatorName'] as const;

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(100).default(10),
  sortBy: z.enum(SORT_FIELDS).default('name'),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
  name: queryText(200).optional(),
  searchText: queryText(200).optional(),
  /** SRC-021: one author or several (repeated parameter). */
  creatorId: queryValues(z.string().max(SUBJECT_MAX_LENGTH)),
  creatorName: queryText(200).optional(),
  createdFrom: dateTime.optional(),
  createdTo: dateTime.optional(),
  updatedFrom: dateTime.optional(),
  updatedTo: dateTime.optional(),
  state: z.enum(['draft', 'published']).optional(),
  /** The current owner; several = any of them (SRC-021). */
  ownerId: queryValues(z.string().max(SUBJECT_MAX_LENGTH)),
  /** SRC-021: chapters containing any of the models. */
  modelId: queryValues(idSchema),
  modelName: queryText(200).optional(),
  /** CH-039: only `true` filters (`chapter.list-issues`); `false` is the plain list. Anything else is a 400. */
  hasIssues: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  /** SRC-026 (ADR 0010 R101): only `true` filters (what the caller may add to a course); `false` is the plain list. */
  shareable: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;
