import { CREDIT_MAX } from '@mish/content/credit';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { SUBJECT_MAX_LENGTH, subjectSchema, type Problem, type LastSave } from '@mish/service-kit';
import { queryText } from '../../shared/query-text';
import type { AreaMapping, DerivedTexture, InputFileDesc, ModelFileNode, UploadedFileType } from '@mish/model-files';
import { queryValues } from '../../shared/query-values';

/**
 * Collections of the `models` module (AR-02: the module name is the prefix). Binary files live in the GridFS bucket
 * `models_files`; an upload's id is its GridFS file id, and a model's tree names the same ids (ADR 0005 R30).
 */
export const MODELS_COLLECTION = 'models_models';
export const UPLOADS_COLLECTION = 'models_uploads';
export const USAGE_COLLECTION = 'models_usage';
/** The quizzes' entries of the usage projection (ADR 0006 extension of R27): same shape as USAGE_COLLECTION, keyed by quizId. */
export const QUIZ_USAGE_COLLECTION = 'models_usage_quizzes';
export const FILES_BUCKET = 'models_files';

export type PublicationState = 'draft' | 'published';
export type ProcessingState = 'processing' | 'ready';

export interface UsageChapter {
  readonly id: string;
  readonly name: string | null;
  readonly state: PublicationState;
}

/** A quiz that uses the model in a texture question (QuizModelsChanged, ADR 0006 R43). */
export interface UsageQuiz {
  readonly id: string;
  readonly name: string | null;
  readonly state: PublicationState;
}

/**
 * A stored texture (MOD-002): `id` is its stable id (MOD-029) and `areas` its areas with stable ids (MOD-030), both
 * given by model-processing (relinkTextures of @mish/model-files: kept across a replacement when they pair).
 */
export type StoredTexture = DerivedTexture;

export interface ModelDocument {
  _id: ObjectId;
  name: string;
  /** Lower case without diacritics: name filters and findModelIdsByName (SRC-style substring search). */
  nameKey: string;
  description: string | null;
  studentDescription: string | null;
  state: PublicationState;
  processingState: ProcessingState;
  processingOperationId: string | null;
  creatorId: string;
  creatorName: string | null;
  /**
   * `nameKey` of the author's name (lower case, no diacritics): the accent-insensitive author filter and the sort by
   * author. Optional because documents written before M3-3 lack it (Mongo sorts them first, the filter skips them).
   */
  creatorNameKey?: string;
  /** D6: permissions use ownerId; creatorId stays the historical author. */
  ownerId: string | null;
  created: Date;
  updated: Date;
  version: number;
  /** Who wrote `version` (named in a save conflict); absent where nobody did. */
  lastSave?: LastSave;
  /** The current file tree; null until the first model-processing succeeds. */
  files: ModelFileNode | null;
  /** Every stored file id of `files`, plus `viewerFileId` (FILE-019 checks a download against it). */
  fileIds: string[];
  /**
   * The GLB converted from the model file (ADR 0005 R28, M2-12), always one of `fileIds`; null/absent = the viewer
   * loads the original (`files.id`): not converted (flag off, nothing to gain) or the conversion failed.
   */
  viewerFileId?: string | null;
  /** Why the last processing could not convert the model file (teacher warning); null/absent = no warning. */
  conversionWarning?: ConversionWarning | null;
  mainTexture: StoredTexture | null;
  otherTextures: StoredTexture[];
  hasTextures: boolean;
  /**
   * A tree waiting for model-processing (first upload or replacement, MOD-008), with the teacher's manual area mapping
   * of a replacement (MOD-031; checked by updateModel, applied when the textures get their ids).
   */
  pending: {
    files: InputFileDesc;
    operationId: string;
    /** The picture saved with these files; it becomes the model's when they do (MOD-041). */
    picture?: PendingPicture;
    areaMapping?: readonly AreaMapping[];
    /** Who started the replacement: the reason of its failure carries details only for them (FailedReplacement). */
    initiatorId?: string;
  } | null;
  /** The last replacement of files that failed, while the model keeps its old files (MOD-037); null/absent = none. */
  failedReplacement?: FailedReplacement | null;
  /**
   * Usage projection (ADR 0005 R27, ADR 0006 extension): chapters and quizzes using the model, kept by the usage
   * consumer. `quizzes` is absent on documents written before M3; every reader treats absent as empty.
   */
  usage: { chapters: UsageChapter[]; quizzes?: UsageQuiz[] };
  /**
   * Older trees kept because a quiz used the model, or an attempt or result named one of their files, when the files
   * were replaced (MOD-020, MOD-026; ADR 0007 R64, R89): their uploads stay `retained` for this model, FILE-028 lets an
   * attempt's snapshot download them, the daily cleanup releases a tree no attempt or result names any more
   * (MOD-027, cleanup.ts), deleteModel deletes them all (MOD-021). Absent on documents written before v1.1 = none.
   * Never part of a response.
   */
  previousTrees?: PreviousTree[];
  /**
   * The anatomical orientation for the viewer's view cube (MOD-034, R94, #296): which axis of the model points to the
   * front and which up; null = none (the cube shows axes only). Absent on documents written before PV-14 = null.
   */
  orientation?: ModelOrientation | null;
  /** The origin of the work (MOD-052); a document without the field or with null has none. */
  origin?: ModelOrigin | null;
  /** The picture of the model for lists (MOD-041): a record of `models_pictures`; null/absent = none. */
  picture?: ModelPicture | null;
  /** The view the author chose for the picture; null/absent = the automatic one (the default view). */
  pictureView?: PictureView | null;
}

/** What a model keeps of its picture: the id in its URL and the SHA-256 of the stored file (ETag). */
export interface ModelPicture {
  readonly id: string;
  readonly sha256: string;
}

/** model.yaml `ModelPictureView`: the camera's position and the point it looks at. */
export interface PictureView {
  readonly position: [number, number, number];
  readonly target: [number, number, number];
}

export interface PendingPicture extends ModelPicture {
  readonly view: PictureView | null;
}

/**
 * MOD-037: written with the compensation of the failed processing, removed by the next successful replacement. The
 * reason is a copy, so it does not depend on how long the operation is kept or who may read it.
 */
export interface FailedReplacement {
  readonly operationId: string;
  readonly initiatorId?: string;
  readonly error: Problem;
}

/** model.yaml `ModelAxis`: an axis of the model's coordinates with its direction. */
/** model.yaml `ModelOrigin` (MOD-052): who made the work, where it is from and under what licence. */
export interface ModelOrigin {
  author: string | null;
  source: string | null;
  license: string | null;
}

export const MODEL_AXES = ['+x', '-x', '+y', '-y', '+z', '-z'] as const;
export type ModelAxis = (typeof MODEL_AXES)[number];
/** model.yaml `ModelOrientation` (MOD-034). */
export interface ModelOrientation {
  readonly front: ModelAxis;
  readonly up: ModelAxis;
}

/** MOD-034: the front and the up axis must be perpendicular, that is two different axes (not +z and -z). */
export const isPerpendicular = (o: ModelOrientation): boolean => o.front[1] !== o.up[1];

/** One older tree (MOD-020, MOD-026). */
export interface PreviousTree {
  /** The model's version when the replacement retired this tree. */
  readonly version: number;
  /** Every stored file id of the tree, the converted GLB included (what FILE-028 lets a snapshot download). */
  readonly fileIds: readonly string[];
  /** The tree itself, for the download's file name. */
  readonly files: ModelFileNode | null;
  readonly retainedAt: Date;
}

/** File ids of every older tree of a model (MOD-020). */
export const previousFileIds = (doc: Pick<ModelDocument, 'previousTrees'>): string[] =>
  (doc.previousTrees ?? []).flatMap((t) => t.fileIds);

/** common.yaml `ModelConversionWarning`: the model is shown from its original file. */
export interface ConversionWarning {
  readonly code: 'MODEL_CONVERSION_FAILED';
  readonly params: {
    readonly reason: 'TIMEOUT' | 'RESOURCE_LIMIT' | 'INVALID_FILE' | 'ERROR';
    readonly fileName: string;
  };
}

/**
 * `derived`: a file the server made (the converted GLB, M2-12), reserved for its model from the start and never
 * reservable by a request; otherwise treated like the model's other files.
 * `released`: the file of an old tree after a replacement switched the model (MOD-008). Terminal: never reservable
 * again, only deleted (DEVCR MINOR-2: "an upload is used once").
 * `retained`: the file of an old tree kept for attempts and results (MOD-020, MOD-026); still reserved for its model
 * (`modelId`), so the orphan cleanup never takes it while the model exists; deleted with the model (MOD-021), or
 * `released` by the daily cleanup once no attempt or result names it (MOD-027).
 */
export type UploadState = 'checking' | 'clean' | 'failed' | 'released' | 'derived' | 'retained';

/** A file in the staging area (uploadModelFile). `_id` = its GridFS file id = `uploadId`. */
export interface UploadDocument {
  _id: ObjectId;
  ownerId: string;
  /** Idempotency-Key of the upload request (unique per owner). */
  key: string;
  fileName: string;
  size: number;
  sha256: string;
  fileType: UploadedFileType | null;
  state: UploadState;
  operationId: string;
  created: Date;
  /** When the cleanup removes the file if no model uses it (AS-06). */
  expiresAt: Date;
  /** The model that uses (or is being processed with) the file; null = unused. */
  modelId: string | null;
}

/**
 * A chapter's (or quiz's) entry in the usage projection: its last applied version, or a tombstone after ChapterDeleted
 * (QuizDeleted).
 */
export interface UsageDocument {
  _id: string;
  version: number;
  deleted: boolean;
  modelIds: string[];
  name: string | null;
  state: PublicationState | null;
  /** Tombstones expire (TTL), like published outbox events (docs/events.md). */
  expireAt?: Date;
}

/**
 * "No recorded usage" as a filter (MOD-010, W7-B): no chapter and no quiz. `usage.quizzes` may be absent (pre-M3
 * documents), hence `.0 $exists: false` rather than `$size: 0`.
 */
export const NOT_IN_USE = { 'usage.chapters': { $size: 0 }, 'usage.quizzes.0': { $exists: false } } as const;
/** The opposite of NOT_IN_USE: at least one chapter or quiz. */
export const IN_USE = { $or: [{ 'usage.chapters.0': { $exists: true } }, { 'usage.quizzes.0': { $exists: true } }] };

/** common.yaml `Id` shape: anything else is 400 before the store is touched (FILE-014, MOD-013). */
export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** A syntactically valid id that is not an ObjectId cannot exist: not found (FILE-008). */
export const toObjectId = (id: string): ObjectId | null => (/^[0-9a-f]{24}$/i.test(id) ? new ObjectId(id) : null);

// ------------------------------------------------------------------------------------------------- request bodies

const fileSenseType = z.enum(['MODEL', 'MAIN_TEXTURE', 'OTHER_TEXTURE', 'CSV_FILE', 'BACKGROUND_IMAGE']);

// The shape only (depth is bounded here too, so a hostile nesting cannot exhaust the stack before the FILE-005 check).
const MAX_PARSE_DEPTH = 12;
const inputFileDesc = (depth: number): z.ZodType<InputFileDesc> =>
  z.strictObject({
    uploadId: idSchema,
    // One Unicode form, as the names of uploads; it may be longer than what was sent.
    name: z.string().normalize('NFC').max(200).nullable().optional(),
    fileSenseType,
    replacesUploadId: idSchema.optional(),
    relatedFiles:
      depth >= MAX_PARSE_DEPTH
        ? z.array(z.never()).max(0).optional()
        : z
            .array(z.lazy(() => inputFileDesc(depth + 1)))
            .max(64)
            .optional(),
  }) as z.ZodType<InputFileDesc>;

const name = z.string().max(200);
const studentDescription = z.string().max(2000).nullable().optional();
/** MOD-017: the encoded description is at most 250 000 characters (larger keeps only the thumbnail, client side). */
export const MAX_DESCRIPTION_CHARS = 250_000;
const description = z.string().max(MAX_DESCRIPTION_CHARS).nullable().optional();
const version = z.number().int().min(1);
/** model.yaml `ModelOrientation`: the shape only (a value outside the enum is 400); perpendicularity is a 422. */
const orientation = z
  .strictObject({ front: z.enum(MODEL_AXES), up: z.enum(MODEL_AXES) })
  .nullable()
  .optional();

/** model.yaml `ModelOrigin`: trimmed, an empty text is null, an origin with nothing in it is null (MOD-052). */
const originText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((value) => value?.trim() || null);
const origin = z
  .strictObject({
    author: originText(CREDIT_MAX.author),
    source: originText(CREDIT_MAX.source),
    license: originText(CREDIT_MAX.license),
  })
  .transform((o) => (o.author || o.source || o.license ? o : null))
  .nullable()
  .optional();

const coordinate = z.number().min(-1e9).max(1e9);
const point = z.tuple([coordinate, coordinate, coordinate]);
/** model.yaml `ModelPictureInput`. */
const picture = z.strictObject({
  pictureId: idSchema,
  view: z.strictObject({ position: point, target: point }).nullable(),
});
export type PictureInput = z.infer<typeof picture>;
/** model.yaml `ModelPictureSource`: the files a picture was drawn from. */
const pictureSource = z.strictObject({ modelFileId: idSchema, mainTextureFileId: idSchema.nullable() });
export type PictureSource = z.infer<typeof pictureSource>;

export const modelInputSchema = z.strictObject({
  picture: picture.optional(),
  name,
  description,
  studentDescription,
  files: inputFileDesc(0),
  orientation,
  origin,
});
export type ModelInput = z.infer<typeof modelInputSchema>;

/** model.yaml `AreaMapping` (MOD-031): a removed area → the colour of a new area of the same texture. */
const areaMapping = z
  .array(z.strictObject({ fromAreaId: idSchema, toColor: z.string().regex(/^#[0-9a-fA-F]{6}$/) }))
  .max(1000);

export const modelUpdateSchema = z.strictObject({
  name,
  description,
  studentDescription,
  files: inputFileDesc(0).optional(),
  areaMapping: areaMapping.optional(),
  orientation,
  origin,
  picture: picture.extend({ source: pictureSource.optional() }).optional(),
  version,
});
export type ModelUpdate = z.infer<typeof modelUpdateSchema>;

/**
 * model.yaml `ModelImpactInput` (MOD-019): the proposed tree, the same shape as `ModelUpdate.files`, and (PV-7) the
 * manual area mapping the form will send with it, so the preview counts a mapped area as kept.
 */
export const impactInputSchema = z.strictObject({ files: inputFileDesc(0), areaMapping: areaMapping.optional() });
export type ImpactInput = z.infer<typeof impactInputSchema>;

export const versionInputSchema = z.strictObject({ version });
export const ownerChangeSchema = z.strictObject({ ownerId: subjectSchema, version });

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(100).default(10),
  sortBy: z.enum(['name', 'created', 'updated', 'creatorName']).default('name'),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
  name: queryText(200).optional(),
  searchText: queryText(200).optional(),
  /** SRC-021: one author or several (repeated parameter). */
  creatorId: queryValues(z.string().max(SUBJECT_MAX_LENGTH)),
  creatorName: queryText(200).optional(),
  createdFrom: z.iso.datetime({ offset: true }).optional(),
  createdTo: z.iso.datetime({ offset: true }).optional(),
  updatedFrom: z.iso.datetime({ offset: true }).optional(),
  updatedTo: z.iso.datetime({ offset: true }).optional(),
  state: z.enum(['draft', 'published']).optional(),
  /** The current owner; several = any of them (SRC-021). */
  ownerId: queryValues(z.string().max(SUBJECT_MAX_LENGTH)),
  inUse: z.enum(['true', 'false']).optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

// ---------------------------------------------------------------------------------------------------------- views

interface QuickTextureView {
  id: string;
  name: string | null;
  textureFileId: string;
  modelId: string;
  isPrimary: boolean;
}

const quickTexture = (t: StoredTexture): QuickTextureView => ({
  id: t.id,
  name: t.name,
  textureFileId: t.textureFileId,
  modelId: t.modelId,
  isPrimary: t.isPrimary,
});
/**
 * model.yaml `Texture`: the CSV for the viewer and the areas with their stable ids (R88, MOD-030). The uploaded file's
 * name (the form offers a replacement by it) only for who may edit the model.
 */
const fullTexture = (t: StoredTexture, editor: boolean) => ({
  ...quickTexture(t),
  ...(editor && t.fileName != null ? { fileName: t.fileName } : {}),
  csvContent: t.csvContent,
  areas: (t.areas ?? []).map((a) => ({ areaId: a.areaId, color: a.color, name: a.name })),
});

/**
 * Who reads a view: the conversion warning (why the GLB could not be made, M2-12) is a note for the people who can fix
 * the files, so only a teacher or an administrator gets it; a student (or a reader the guard did not resolve) gets
 * `null`, as if there were none (M3-3 follow-up: the API, not only the UI, hides it).
 */
export type ViewReader = { readonly sub: string; readonly roles: ReadonlySet<string> } | null | undefined;
const seesConversionWarning = (reader: ViewReader): boolean =>
  reader?.roles.has('teacher') === true || reader?.roles.has('admin') === true;

/** model.edit-own / model.edit-others (permissions.yaml). */
const mayEdit = (doc: ModelDocument, reader: ViewReader): boolean =>
  reader?.roles.has(doc.ownerId === reader.sub ? 'teacher' : 'admin') ?? false;

/**
 * MOD-037: why the last replacement failed, for whoever may replace the files (model.edit-own / -others: the teacher who
 * owns the model, or an administrator for someone else's). Its `params` and `errors` (file names, lines) only for those
 * the operation itself shows them to: who started it, and an administrator (OPS-003).
 */
function replacementError(doc: ModelDocument, reader: ViewReader): Problem | null {
  const failed = doc.failedReplacement;
  if (!failed || !reader || !mayEdit(doc, reader)) return null;
  if (reader.roles.has('admin') || reader.sub === failed.initiatorId) return failed.error;
  const { type, title, status, code } = failed.error;
  return { type, title, status, code };
}

function baseView(doc: ModelDocument, reader: ViewReader) {
  return {
    id: doc._id.toHexString(),
    name: doc.name,
    creatorId: doc.creatorId,
    creatorName: doc.creatorName,
    created: doc.created.toISOString(),
    updated: doc.updated.toISOString(),
    version: doc.version,
    description: doc.description,
    ownerId: doc.ownerId,
    state: doc.state,
    studentDescription: doc.studentDescription,
    processingState: doc.processingState,
    processingOperationId: doc.processingOperationId,
    ...(doc.files === null ? {} : { model: doc.files }),
    viewerFileId: doc.viewerFileId ?? null,
    conversionWarning: seesConversionWarning(reader) ? (doc.conversionWarning ?? null) : null,
    hasTextures: doc.hasTextures,
    orientation: doc.orientation ?? null,
    origin: doc.origin ?? null,
    pictureId: doc.picture?.id ?? null,
    // The chosen view is the editor's working state: only for who may edit the model.
    ...(mayEdit(doc, reader) ? { pictureView: doc.pictureView ?? null } : {}),
  };
}

/** model.yaml `Model`: textures with their areas CSV (R38: detail only). */
export const toModelView = (doc: ModelDocument, reader: ViewReader) => ({
  ...baseView(doc, reader),
  replacementError: replacementError(doc, reader),
  mainTexture: doc.mainTexture === null ? null : fullTexture(doc.mainTexture, mayEdit(doc, reader)),
  otherTextures: doc.otherTextures.map((t) => fullTexture(t, mayEdit(doc, reader))),
});

/** model.yaml `QuickModel`: no csvContent (R38). */
export const toQuickModelView = (doc: ModelDocument, reader: ViewReader) => ({
  ...baseView(doc, reader),
  mainTexture: doc.mainTexture === null ? null : quickTexture(doc.mainTexture),
  otherTextures: doc.otherTextures.map(quickTexture),
});

/** Projection for the listing: the CSV text never leaves Mongo for a list page. */
export const LIST_PROJECTION = {
  'mainTexture.csvContent': 0,
  'otherTextures.csvContent': 0,
  'mainTexture.areas': 0,
  'otherTextures.areas': 0,
  pending: 0,
  previousTrees: 0,
} as const;

export const modelLocation = (id: string): string => `/api/models/${id}`;
