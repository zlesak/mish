// The rows of the authorization sweep: for every operation of the contracts, how a cell is built (which test objects
// fill its path, which probe it sends) and what the module decides beyond the matrix cells. A contract operation
// without a row fails the sweep (missingRows, matrix.test.ts and the spec), so a new operation cannot ship untested;
// a row whose operation left the contracts fails as well.
//
// Probes never write when authorization is right (permissions.yaml checkOrder: condition before validate before
// write): a write is sent with a body or query that validation refuses, a child id that does not exist, or against
// an operation that already finished. A write that has no such probe is sent only to the identities the oracle
// expects to be refused (`deny-only`); its allowed cells are reported as not probed.
// Pure, unit-tested in matrix.test.ts.
import type { ContractOperation } from './contracts';
import type {
  ChapterObject,
  CourseObject,
  Expectation,
  GroupObject,
  Identity,
  IdentityName,
  Kind,
  ModelObject,
  QuizObject,
  TestObject,
} from './oracle';

export type Probe =
  /** GET; allowed → 200. */
  | 'read'
  /** A body validation refuses (`{}` or a form without its file part); allowed → 400. */
  | 'invalid-body'
  /** DELETE or restore without the required `?version=`; allowed → 400. */
  | 'missing-version'
  /** A child id that does not exist; allowed → 404 (or the row's own answer). */
  | 'nonexistent-child'
  /** Cancel of an operation that already finished; allowed → 409 OPERATION_FINISHED. */
  | 'finished-operation'
  /** No probe without a write exists: only the cells the oracle expects to be refused are sent. */
  | 'deny-only';

/** What the fixture provides (lib/authz-sweep/fixture.ts builds it on the stack). */
export interface SweepFixture {
  readonly identities: Readonly<Record<IdentityName, Identity>>;
  /** Test objects per kind, `nonexistent` and `malformed` included. */
  readonly objects: Readonly<Partial<Record<Kind, readonly TestObject[]>>>;
  readonly params: {
    /** A word every fixture chapter contains (searchChapters). */
    readonly searchTerm: string;
    /** A published quiz every signed-in user may take (getQuizAttemptState, heatmap context `quiz`). */
    readonly anyQuiz: string;
    /** A published model (listModelsByIds). */
    readonly anyModel: string;
    /** The `sub` of a user the app has recorded (getPerson, getPersonAccess). */
    readonly anyPerson: string;
  };
  /** The result filters (listQuizResults, listQuizResultStudents, getQuizResultsOverview): the quiz each identity filters, groups, courses. */
  readonly filters: {
    readonly quizOf: Readonly<Record<IdentityName, QuizObject>>;
    readonly groups: readonly GroupObject[];
    readonly courses: readonly CourseObject[];
  };
  /** Targets of the access-grant dimension. */
  readonly grantTargets: {
    readonly chapters: readonly ChapterObject[];
    readonly courses: readonly CourseObject[];
    readonly groups: readonly GroupObject[];
  };
  /** Target chapters of the import dimension. */
  readonly importTargets: readonly ChapterObject[];
  /** Models of the heatmap's context dimension. */
  readonly heatmapModels: readonly ModelObject[];
  /** A small ZIP for the import probes (they need a file part to reach the target check). */
  readonly zip: Buffer;
}

export interface AdjustContext {
  readonly identity: Identity;
  readonly object: TestObject | null;
}

export interface Row {
  /** Kind of the path (or query) object; null = the operation loads nothing (a list, a search, a body object). */
  readonly kind: Kind | null;
  readonly probe: Probe;
  /** Values of path parameters other than the object's own id (the first path parameter). */
  readonly pathParams?: (object: TestObject) => Record<string, string>;
  /** Path parameters of a row that loads no object, fixed or from the fixture. */
  readonly fixturePathParams?: (fixture: SweepFixture) => Record<string, string>;
  /** Query parameters; `object` is the row's object (null for kind null). */
  readonly query?: (object: TestObject | null, fixture: SweepFixture) => Record<string, string>;
  /** The object goes into the query, not the path (getQuizResultsOverview). */
  readonly objectInQuery?: string;
  /** Status for an allowed cell of probe `nonexistent-child` when not 404. */
  readonly allowedStatus?: number;
  /** What the module decides beyond the cells, with its source in the contracts or the matrix. */
  readonly adjust?: { readonly source: string; readonly apply: (e: Expectation, c: AdjustContext) => Expectation };
}

const NONEXISTENT_CHILD = '000000000000000000000000';
const allowedTo =
  (status: number, code?: string) =>
  (e: Expectation): Expectation =>
    e.status === 'allow' ? { ...e, status, ...(code ? { code } : {}) } : e;
const teacherOnly = (i: Identity) => i.roles.includes('teacher') && !i.roles.includes('admin');

/** Group edits of a foreign teacher: 404, because the group itself is a 404 for them (permissions.yaml group.edit). */
const foreignGroupHidden: Row['adjust'] = {
  source: 'permissions.yaml group.edit note: a foreign group is 404 for a teacher already in read-others',
  apply: (e, { identity, object }) =>
    e.status === 403 && object?.kind === 'group' && teacherOnly(identity) && object.owner !== identity.sub
      ? { ...e, status: 404, code: 'NOT_FOUND' }
      : e,
};

const chapterVersion = (o: TestObject) => String((o.kind === 'chapter' && o.versions[0]) || 1);
const noVersion = (o: TestObject | null) => o?.kind === 'chapter' && o.versions.length === 0;

/** The public sample's reads: 404 where nothing of that id is shown, 200 where the stack has a sample. */
const NO_SAMPLE: NonNullable<Row['adjust']> = {
  source: 'CH-078: no public sample on the sweep stack',
  apply: (e) => (e.status === 'public' ? { ...e, status: 404, code: 'NOT_FOUND', alt: 200 } : e),
};

export const ROWS: Readonly<Record<string, Row>> = {
  // analytics.yaml
  ingestLearningEvents: { kind: null, probe: 'invalid-body' },
  getMyLearningSummary: { kind: null, probe: 'read' },
  getMyLearningData: { kind: null, probe: 'read' },
  updateMyLearningPreferences: { kind: null, probe: 'invalid-body' },
  getChapterReach: { kind: 'chapter', probe: 'read' },
  getModelProblemAreas: { kind: 'model', probe: 'read' },
  getQuizStudyImpact: { kind: 'quiz', probe: 'read' },
  getModelSelectionHeatmap: {
    kind: 'model',
    probe: 'read',
    query: (o) => ({ textureId: o?.kind === 'model' ? o.textureId : NONEXISTENT_CHILD }),
  },
  startLearningExport: { kind: null, probe: 'invalid-body' },
  downloadLearningExport: {
    kind: 'operation',
    probe: 'read',
    adjust: {
      // The export loader loads exports only (checkOrder load before condition): any other operation is 404 to all.
      source: 'analytics.yaml downloadLearningExport: an operation that is not an export is a 404',
      // Only past the role gate: 401 and 403 ROLE_REQUIRED stay as they are, with their code.
      apply: (e, { object }) =>
        (e.status === 'allow' || (e.status === 403 && e.code === 'NOT_PERMITTED')) &&
        object?.kind === 'operation' &&
        !object.missing &&
        !object.malformed &&
        object.type !== 'analytics-export'
          ? { ...e, status: 404, alt: 403, code: undefined }
          : e,
    },
  },
  // assessment.yaml
  startQuizAttempt: { kind: null, probe: 'invalid-body' },
  startQuizTrial: { kind: null, probe: 'invalid-body' },
  scoreQuizTrial: { kind: null, probe: 'invalid-body' },
  getQuizAttemptState: { kind: null, probe: 'read', query: (_o, f) => ({ quizId: f.params.anyQuiz }) },
  listMyAttempts: { kind: null, probe: 'read', query: () => ({ state: 'in-progress' }) },
  getQuizAttempt: { kind: 'attempt', probe: 'read' },
  saveAttemptAnswer: { kind: 'attempt', probe: 'invalid-body', pathParams: () => ({ questionId: 'q1' }) },
  submitQuizAttempt: { kind: 'attempt', probe: 'invalid-body' },
  listQuizResults: { kind: null, probe: 'read' },
  listQuizResultStudents: { kind: null, probe: 'read', query: (_o, f) => ({ quizId: f.params.anyQuiz }) },
  getQuizResultsOverview: { kind: 'quiz', probe: 'read', objectInQuery: 'quizId' },
  getQuizResult: { kind: 'result', probe: 'read' },
  getQuizResultSummary: { kind: 'result', probe: 'read' },
  // chapter.yaml
  listChapters: { kind: null, probe: 'read' },
  createChapter: { kind: null, probe: 'invalid-body' },
  importChapterFromMoodle: {
    kind: 'import',
    probe: 'invalid-body',
    adjust: {
      // An accepted exception to checkOrder (condition before validate): the target is part of the streamed form, so
      // the module decides chapter.import-moodle(-existing) only on a form it can read. An admin past the operation
      // gate (D2: no import into a new chapter) may therefore get the 400 of the missing file part instead of 403;
      // nothing is written either way. The role gate (403 ROLE_REQUIRED) stays strict.
      source: 'chapter.yaml importChapterFromMoodle: a form without its file part; the archive is a stream',
      apply: (e, { object }) =>
        e.status === 403 && e.code === 'NOT_PERMITTED' && object?.kind === 'import' && object.target === null
          ? { ...e, alt: 400 }
          : e,
    },
  },
  listChapterReadingProgress: { kind: null, probe: 'read' },
  getChapterLinkReach: { kind: null, probe: 'read' },
  uploadChapterImage: { kind: null, probe: 'invalid-body' },
  getChapterImage: { kind: 'image', probe: 'read' },
  getChapter: { kind: 'chapter', probe: 'read' },
  updateChapter: { kind: 'chapter', probe: 'invalid-body' },
  deleteChapter: { kind: 'chapter', probe: 'missing-version' },
  getChapterSummary: { kind: 'chapter', probe: 'read' },
  publishChapter: { kind: 'chapter', probe: 'invalid-body' },
  unpublishChapter: { kind: 'chapter', probe: 'invalid-body' },
  changeChapterOwner: { kind: 'chapter', probe: 'invalid-body' },
  // CH-078: marking is the admin's; PUT is sent with `{}` (400), DELETE would take the sample back, so only refusals.
  getChapterPublicSample: { kind: 'chapter', probe: 'read' },
  setChapterPublicSample: { kind: 'chapter', probe: 'invalid-body' },
  deleteChapterPublicSample: { kind: 'chapter', probe: 'deny-only' },
  listChapterVersions: { kind: 'chapter', probe: 'read' },
  // ADR 0010 (#393): the owner and the admin manage the collaborators (chapter.manage-collaborators). PUT is sent with
  // `{}` (no right: 400 before the teacher check); DELETE of someone who is not a collaborator changes nothing (204).
  listChapterCollaborators: { kind: 'chapter', probe: 'read' },
  // CRS-049 (#1062): asked of someone who is no collaborator, it answers with nothing to lose.
  getChapterCollaboratorImpact: {
    kind: 'chapter',
    probe: 'read',
    pathParams: () => ({ userId: NONEXISTENT_CHILD }),
  },
  putChapterCollaborator: {
    kind: 'chapter',
    probe: 'invalid-body',
    pathParams: () => ({ userId: NONEXISTENT_CHILD }),
  },
  deleteChapterCollaborator: {
    kind: 'chapter',
    probe: 'nonexistent-child',
    pathParams: () => ({ userId: NONEXISTENT_CHILD }),
    allowedStatus: 204,
  },
  getChapterVersion: {
    kind: 'chapter',
    probe: 'read',
    pathParams: (o) => ({ versionNumber: chapterVersion(o) }),
    adjust: {
      source: 'chapter.yaml getChapterVersion: a version the history does not hold is a 404',
      apply: (e, { object }) => (e.status === 'allow' && noVersion(object) ? { ...e, status: 404 } : e),
    },
  },
  restoreChapterVersion: {
    kind: 'chapter',
    probe: 'missing-version',
    pathParams: (o) => ({ versionNumber: chapterVersion(o) }),
    adjust: {
      source: 'chapter.yaml restoreChapterVersion: without a history version the load of the version may answer first',
      apply: (e, { object }) => (e.status === 'allow' && noVersion(object) ? { ...e, status: 400, alt: 404 } : e),
    },
  },
  setChapterVersionLabel: {
    kind: 'chapter',
    probe: 'invalid-body',
    pathParams: (o) => ({ versionNumber: chapterVersion(o) }),
  },
  getChapterReadingProgress: { kind: 'chapter', probe: 'read' },
  updateChapterReadingProgress: { kind: 'chapter', probe: 'invalid-body' },
  listChapterAccessGrants: { kind: 'chapter', probe: 'read' },
  createChapterAccessGrant: { kind: 'chapter', probe: 'invalid-body' },
  deleteChapterAccessGrant: {
    kind: 'chapter',
    probe: 'nonexistent-child',
    pathParams: () => ({ grantId: NONEXISTENT_CHILD }),
  },
  // course.yaml
  listCourses: { kind: null, probe: 'read' },
  createCourse: { kind: null, probe: 'invalid-body' },
  getCourse: { kind: 'course', probe: 'read' },
  updateCourse: { kind: 'course', probe: 'invalid-body' },
  deleteCourse: { kind: 'course', probe: 'deny-only' },
  getCourseImpact: { kind: 'course', probe: 'read' },
  listCourseAccessGrants: { kind: 'course', probe: 'read' },
  createCourseAccessGrant: { kind: 'course', probe: 'invalid-body' },
  deleteCourseAccessGrant: {
    kind: 'course',
    probe: 'nonexistent-child',
    pathParams: () => ({ grantId: NONEXISTENT_CHILD }),
  },
  listEnrollments: { kind: 'course', probe: 'read' },
  createEnrollment: { kind: 'course', probe: 'invalid-body' },
  deleteEnrollment: {
    kind: 'course',
    probe: 'nonexistent-child',
    pathParams: () => ({ enrollmentId: NONEXISTENT_CHILD }),
  },
  listMyEnrollments: { kind: null, probe: 'read' },
  listGroups: { kind: null, probe: 'read' },
  createGroup: { kind: null, probe: 'invalid-body' },
  getGroup: { kind: 'group', probe: 'read' },
  updateGroup: { kind: 'group', probe: 'invalid-body', adjust: foreignGroupHidden },
  deleteGroup: {
    kind: 'group',
    probe: 'deny-only',
    adjust: {
      source: 'permissions.yaml group.read-others denyAs 404 (group.delete has no note: 403 or 404)',
      apply: (e, c) => {
        const hidden = foreignGroupHidden.apply(e, c);
        return hidden === e ? e : { ...hidden, alt: 403, code: undefined };
      },
    },
  },
  addGroupMembers: { kind: 'group', probe: 'invalid-body', adjust: foreignGroupHidden },
  removeGroupMember: {
    kind: 'group',
    probe: 'nonexistent-child',
    pathParams: () => ({ userId: 'no-such-user' }),
    allowedStatus: 204,
    adjust: foreignGroupHidden,
  },
  createGroupJoinCode: { kind: 'group', probe: 'invalid-body', adjust: foreignGroupHidden },
  deleteGroupJoinCode: { kind: 'group', probe: 'deny-only', adjust: foreignGroupHidden },
  listMyGroups: { kind: null, probe: 'read' },
  joinGroup: { kind: null, probe: 'invalid-body' },
  changeGroupOwner: { kind: 'group', probe: 'invalid-body' },
  // docs.yaml
  listDocsGuides: { kind: null, probe: 'read' },
  getDocsGuide: { kind: 'guide', probe: 'read' },
  getDocsImage: { kind: 'doc-image', probe: 'read' },
  // flags.yaml, rum.yaml (public)
  getWebFlags: { kind: null, probe: 'read' },
  ingestRumEvents: { kind: null, probe: 'invalid-body' },
  // chapter.yaml (public, CH-078): without a marked sample everything but the status is 404.
  getPublicSampleStatus: { kind: null, probe: 'read' },
  getPublicSample: { kind: null, probe: 'read', adjust: NO_SAMPLE },
  downloadPublicSampleImage: {
    kind: null,
    probe: 'read',
    fixturePathParams: () => ({ imageId: NONEXISTENT_CHILD }),
    adjust: NO_SAMPLE,
  },
  downloadPublicSampleModelFile: {
    kind: null,
    probe: 'read',
    fixturePathParams: () => ({ modelId: NONEXISTENT_CHILD, fileId: NONEXISTENT_CHILD }),
    adjust: NO_SAMPLE,
  },
  // model.yaml
  listModels: { kind: null, probe: 'read' },
  createModel: { kind: null, probe: 'invalid-body' },
  uploadModelFile: { kind: null, probe: 'invalid-body' },
  uploadModelPicture: { kind: null, probe: 'invalid-body' },
  listModelsByIds: { kind: null, probe: 'read', query: (_o, f) => ({ ids: f.params.anyModel }) },
  getModel: { kind: 'model', probe: 'read' },
  updateModel: { kind: 'model', probe: 'invalid-body' },
  deleteModel: { kind: 'model', probe: 'missing-version' },
  getModelSummary: { kind: 'model', probe: 'read' },
  publishModel: { kind: 'model', probe: 'invalid-body' },
  unpublishModel: { kind: 'model', probe: 'invalid-body' },
  changeModelOwner: { kind: 'model', probe: 'invalid-body' },
  getModelUsage: { kind: 'model', probe: 'read' },
  previewModelImpact: { kind: 'model', probe: 'invalid-body' },
  downloadModelPicture: {
    kind: 'model',
    probe: 'read',
    pathParams: (o) => ({ pictureId: o.kind === 'model' ? o.pictureId : NONEXISTENT_CHILD }),
  },
  downloadModelFile: {
    kind: 'model',
    probe: 'read',
    pathParams: (o) => ({ fileId: o.kind === 'model' ? o.fileId : NONEXISTENT_CHILD }),
  },
  // operations.yaml
  listOperations: { kind: null, probe: 'read' },
  getOperation: { kind: 'operation', probe: 'read' },
  streamOperationEvents: { kind: 'operation', probe: 'read' },
  cancelOperation: { kind: 'operation', probe: 'finished-operation' },
  requestPersonalDataErasure: { kind: null, probe: 'invalid-body' },
  // quiz.yaml
  listQuizzes: { kind: null, probe: 'read' },
  createQuiz: { kind: null, probe: 'invalid-body' },
  getQuiz: { kind: 'quiz', probe: 'read' },
  updateQuiz: { kind: 'quiz', probe: 'invalid-body' },
  deleteQuiz: { kind: 'quiz', probe: 'missing-version' },
  getQuizSummary: { kind: 'quiz', probe: 'read' },
  getQuizWithAnswers: { kind: 'quiz', probe: 'read' },
  publishQuiz: { kind: 'quiz', probe: 'invalid-body' },
  unpublishQuiz: { kind: 'quiz', probe: 'invalid-body' },
  changeQuizOwner: { kind: 'quiz', probe: 'invalid-body' },
  listQuizTimeExceptions: { kind: 'quiz', probe: 'read' },
  setQuizTimeException: { kind: 'quiz', probe: 'invalid-body' },
  deleteQuizTimeException: {
    kind: 'quiz',
    probe: 'nonexistent-child',
    pathParams: () => ({ exceptionId: NONEXISTENT_CHILD }),
  },
  // search.yaml
  reindexSearch: { kind: null, probe: 'deny-only' },
  searchChapters: { kind: null, probe: 'read', query: (_o, f) => ({ q: f.params.searchTerm }) },
  // users.yaml
  searchStudents: { kind: null, probe: 'read', query: () => ({ q: 'bart' }) },
  searchTeachers: { kind: null, probe: 'read', query: () => ({ q: 'dana' }) },
  listUsers: { kind: null, probe: 'read', query: () => ({ role: 'teacher' }) },
  searchPeople: { kind: null, probe: 'read', query: () => ({ q: 'bart' }) },
  getUseSummary: { kind: null, probe: 'read' },
  getPerson: { kind: null, probe: 'read', fixturePathParams: (f) => ({ userId: f.params.anyPerson }) },
  getPersonAccess: { kind: null, probe: 'read', fixturePathParams: (f) => ({ userId: f.params.anyPerson }) },
};

/** Contract operations without a row, and rows whose operation is not in the contracts. */
export function missingRows(operations: readonly ContractOperation[], rows: Readonly<Record<string, Row>> = ROWS) {
  const ids = new Set(operations.map((o) => o.operationId));
  return {
    withoutRow: [...ids].filter((id) => !(id in rows)).sort(),
    stale: Object.keys(rows)
      .filter((id) => !ids.has(id))
      .sort(),
  };
}

export { allowedTo, NONEXISTENT_CHILD };
