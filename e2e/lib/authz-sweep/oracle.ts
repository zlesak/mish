// The status oracle of the authorization sweep: the expected answer of one operation for one identity and one test
// object, derived from the permission matrix (contracts.ts) the way the matrix itself says it is enforced
// (permissions.yaml `checkOrder`: authenticate → method → media-type → role → load → condition → validate → write; the
// sweep sends the contract method and body type, so method and media-type never decide a cell). Conditions are computed
// from what the fixture knows about the object (owner, state, grants, members …), never from the server's answer.
// What the matrix leaves to the module (the README's "the module decides") is written next to the binding of the
// operation in matrix.ts, with its source. Pure, unit-tested in oracle.test.ts.
import type { ContractOperation, Matrix, Role } from './contracts';

export type IdentityName = 'anonymous' | 'bart' | 'erik' | 'member' | 'alice' | 'dana' | 'carol';

export interface Identity {
  readonly name: IdentityName;
  /** Realm roles; every signed-in user has `student` (the realm's default role, permissions.yaml `roles`). */
  readonly roles: readonly Role[];
  /** `sub` of the token; null = no token. */
  readonly sub: string | null;
  /** Groups the identity is a member of (ids). */
  readonly groups: readonly string[];
}

export type Grant =
  | { readonly type: 'all' }
  | { readonly type: 'group'; readonly groupId: string }
  | { readonly type: 'user'; readonly userId: string };

interface Base {
  /** Class name within its kind, e.g. `alice-draft`; `nonexistent` and `malformed` exist for every kind. */
  readonly cls: string;
  readonly id: string;
  readonly missing?: true;
  readonly malformed?: true;
}
export interface ChapterObject extends Base {
  readonly kind: 'chapter';
  readonly owner: string;
  readonly state: 'draft' | 'published';
  readonly grants: readonly Grant[];
  /** Version numbers in the chapter's history (listChapterVersions). */
  readonly versions: readonly number[];
  /** Its collaborators and their rights (ADR 0010: `share`, `edit` = co-author). */
  readonly collaborators: readonly { readonly userId: string; readonly right: 'share' | 'edit' }[];
}
export interface ModelObject extends Base {
  readonly kind: 'model';
  readonly owner: string;
  readonly state: 'draft' | 'published';
  readonly fileId: string;
  /** The model's picture. */
  readonly pictureId: string;
  /** The model's areas texture (an existing texture: the heatmap's 404 for an unknown one is not about access). */
  readonly textureId: string;
}
export interface QuizObject extends Base {
  readonly kind: 'quiz';
  readonly owner: string;
  readonly state: 'draft' | 'published';
  readonly chapter: ChapterObject | null;
  readonly showCorrectAnswers: boolean;
}
export interface AttemptObject extends Base {
  readonly kind: 'attempt';
  readonly user: string;
}
export interface ResultObject extends Base {
  readonly kind: 'result';
  readonly user: string;
  readonly quiz: QuizObject;
}
export interface CourseObject extends Base {
  readonly kind: 'course';
  readonly owners: readonly string[];
  readonly state: 'draft' | 'published';
  readonly chapters: readonly ChapterObject[];
}
export interface GroupObject extends Base {
  readonly kind: 'group';
  readonly owner: string;
  readonly source: 'manual' | 'moodle';
}
export interface OperationObject extends Base {
  readonly kind: 'operation';
  readonly initiator: string;
  /** OperationKind (common.yaml), e.g. file-check, analytics-export. */
  readonly type: string;
}
export interface ImageObject extends Base {
  readonly kind: 'image';
  /** Chapters whose current content shows the image. */
  readonly usedBy: readonly ChapterObject[];
  /** Chapters whose history (and not current content) holds the image. */
  readonly historyOf: readonly ChapterObject[];
}
export interface GuideObject extends Base {
  readonly kind: 'guide' | 'doc-image';
  /** Roles of the guide (for an image: of the guides that name it). */
  readonly roles: readonly Role[];
}
/** The target of a Moodle import (chapter.yaml importChapterFromMoodle): none = a new chapter. */
export interface ImportObject extends Base {
  readonly kind: 'import';
  readonly target: ChapterObject | null;
}

export type TestObject =
  | ChapterObject
  | ModelObject
  | QuizObject
  | AttemptObject
  | ResultObject
  | CourseObject
  | GroupObject
  | OperationObject
  | ImageObject
  | GuideObject
  | ImportObject;
export type Kind = TestObject['kind'];

export interface Expectation {
  /** Expected status, or `allow` = the request passes authorization and the probe decides the status. */
  readonly status: number | 'allow' | 'public';
  /** Also acceptable (the contracts leave the order open). */
  readonly alt?: number;
  /** Problem `code` the response must carry with `status`. */
  readonly code?: string;
  readonly why: string;
}

/** Answers the oracle needs about other operations (chapter-readable is "what getChapter decides"). */
export interface OracleContext {
  readonly matrix: Matrix;
  readonly operation: (operationId: string) => ContractOperation;
}

const has = (identity: Identity, role: Role) => identity.roles.includes(role);

function grantApplies(identity: Identity, grant: Grant): boolean {
  if (identity.sub === null) return false;
  if (grant.type === 'all') return true;
  if (grant.type === 'group') return identity.groups.includes(grant.groupId);
  return grant.userId === identity.sub;
}

/**
 * `chapter.read-granted` alone. Used for `course-visible`, which permissions.yaml defines as getChapter (like
 * chapter-readable). The decisions agree: only students depend on course-visible (teacher and admin have an
 * unconditional course.read-others), and a student reads a chapter through read-granted alone.
 */
export const readGranted = (identity: Identity, chapter: ChapterObject) =>
  chapter.state === 'published' && chapter.grants.some((g) => grantApplies(identity, g));

function ownerOf(object: TestObject): string | null {
  switch (object.kind) {
    case 'chapter':
    case 'model':
    case 'quiz':
    case 'group':
      return object.owner;
    case 'import':
      return object.target?.owner ?? null;
    default:
      return null;
  }
}

type Condition = (identity: Identity, object: TestObject, ctx: OracleContext) => boolean;

function as<K extends Kind>(object: TestObject, kind: K, condition: string): Extract<TestObject, { kind: K }> {
  if (object.kind !== kind) throw new Error(`condition ${condition} needs a ${kind}, got a ${object.kind}`);
  return object as Extract<TestObject, { kind: K }>;
}

/** Decision of a read operation over a chapter, as the oracle predicts it (used by chapter-readable and history). */
function allows(ctx: OracleContext, operationId: string, identity: Identity, object: TestObject): boolean {
  return evaluate(ctx, ctx.operation(operationId), identity, object).status === 'allow';
}

/**
 * Every condition of permissions.yaml `conditions`, computed from the test object. A condition the matrix gains
 * without a line here fails the sweep (conditionsCovered in oracle.test.ts), so the oracle never guesses.
 */
export const CONDITIONS: Readonly<Record<string, Condition>> = {
  owner: (i, o) => i.sub !== null && ownerOf(o) === i.sub,
  'not-owner': (i, o) => ownerOf(o) !== i.sub,
  published: (_i, o) => 'state' in o && o.state === 'published',
  draft: (_i, o) => 'state' in o && o.state === 'draft',
  self: (i, o) => 'user' in o && o.user === i.sub,
  'access-grant': (i, o) => as(o, 'chapter', 'access-grant').grants.some((g) => grantApplies(i, g)),
  // "The chapter is readable as getChapter decides" (permissions.yaml, like chapter-readable): read-granted, read-own
  // for teachers, read-others for teachers and admins. The modules evaluate it through filterReadable (apps/api
  // quizzes/access.ts), which takes the actions of getChapter only (#374).
  'chapter-access': (i, o, ctx) => {
    const quiz = as(o, 'quiz', 'chapter-access');
    return quiz.chapter === null || allows(ctx, 'getChapter', i, quiz.chapter);
  },
  'course-owner': (i, o) => as(o, 'course', 'course-owner').owners.includes(i.sub ?? ''),
  'course-visible': (i, o) => as(o, 'course', 'course-visible').chapters.some((c) => readGranted(i, c)),
  'course-teacher': () => false,
  'quiz-owner': (i, o) => (o.kind === 'result' ? o.quiz.owner : as(o, 'quiz', 'quiz-owner').owner) === i.sub,
  'chapter-owner': (i, o) => as(o, 'chapter', 'chapter-owner').owner === i.sub,
  // ADR 0010 R99: no cell uses it (the reach of a course grant decides, a module rule; fixture.ts models that reach).
  'chapter-collaborator': (i, o) =>
    as(o, 'chapter', 'chapter-collaborator').collaborators.some((c) => c.userId === i.sub),
  // ADR 0010 R106 (#394): a co-author (`edit`); the fixture makes dana one on alice's history chapter.
  'chapter-editor': (i, o) => editor(i, o, 'chapter-editor'),
  'not-chapter-editor': (i, o) => !editor(i, o, 'not-chapter-editor'),
  'group-owner': (i, o) => as(o, 'group', 'group-owner').owner === i.sub,
  'not-group-owner': (i, o) => as(o, 'group', 'not-group-owner').owner !== i.sub,
  'group-manual': (_i, o) => as(o, 'group', 'group-manual').source === 'manual',
  'import-target': (_i, o) => as(o, 'import', 'import-target').target !== null,
  'enrolled-self': () => false,
  initiator: (i, o) => as(o, 'operation', 'initiator').initiator === i.sub,
  // Write-step conditions (permissions.yaml `cancellable`, `not-in-use`): the loader reports them true, the
  // conditional write answers 409 – they never make a 403.
  cancellable: () => true,
  'not-in-use': () => true,
  'chapter-readable': (i, o, ctx) => allows(ctx, 'getChapter', i, as(o, 'chapter', 'chapter-readable')),
  'not-chapter-readable': (i, o, ctx) => !allows(ctx, 'getChapter', i, as(o, 'chapter', 'not-chapter-readable')),
  'image-chapter-access': (i, o, ctx) => imageAccess(i, as(o, 'image', 'image-chapter-access'), ctx),
  'not-image-chapter-access': (i, o, ctx) => !imageAccess(i, as(o, 'image', 'not-image-chapter-access'), ctx),
  // Only a file of an older model tree that the caller's attempt snapshot holds; the fixture has none.
  'attempt-snapshot': () => false,
  'show-correct-answers': (_i, o) =>
    (o.kind === 'result' ? o.quiz : as(o, 'quiz', 'show-correct-answers')).showCorrectAnswers,
  'entry-role': (i, o) => (o as GuideObject).roles.some((r) => has(i, r)),
  'not-entry-role': (i, o) => !(o as GuideObject).roles.some((r) => has(i, r)),
};

/** `identity` co-authors the chapter (or the import's target chapter). */
function editor(identity: Identity, object: TestObject, condition: string): boolean {
  const chapter = object.kind === 'import' ? object.target : as(object, 'chapter', condition);
  return chapter?.collaborators.some((c) => c.userId === identity.sub && c.right === 'edit') ?? false;
}

function imageAccess(identity: Identity, image: ImageObject, ctx: OracleContext): boolean {
  return (
    image.usedBy.some((c) => allows(ctx, 'getChapter', identity, c)) ||
    image.historyOf.some((c) => allows(ctx, 'listChapterVersions', identity, c))
  );
}

export interface EvaluateOptions {
  /** Decide with these actions instead of the operation's x-mish-permission (what the module decides, matrix.ts). */
  readonly actions?: readonly string[];
}

/**
 * checkOrder for one request. `object` null = the operation loads nothing from the path (a list, a search, a body
 * object): the guard lets a conditional allow cell through and the module filters (README "výpisy nevracejí 403").
 */
export function evaluate(
  ctx: OracleContext,
  op: ContractOperation,
  identity: Identity,
  object: TestObject | null,
  options: EvaluateOptions = {},
): Expectation {
  if (op.planned || op.placeholder !== null)
    return { status: 404, why: 'no route: x-mish-status planned / x-mish-placeholder (permissions.yaml header)' };
  if (op.public) return { status: 'public', why: 'public operation (permissions.yaml public)' };
  if (identity.sub === null) return { status: 401, code: 'UNAUTHENTICATED', why: 'checkOrder authenticate' };
  const gate = op.roles ?? [];
  if (gate.length > 0 && !gate.some((r) => has(identity, r)))
    return { status: 403, code: 'ROLE_REQUIRED', why: `checkOrder role: x-mish-roles [${gate.join(', ')}]` };
  if (object?.malformed)
    return { status: 400, alt: 404, why: 'malformed id (common.yaml Id pattern); load or validation first' };
  if (object?.missing) return { status: 404, code: 'NOT_FOUND', why: 'checkOrder load' };
  const actionIds = options.actions ?? op.permissions;
  const matched: string[] = [];
  let hide = false;
  for (const id of actionIds) {
    const action = ctx.matrix.actions.get(id);
    if (!action) throw new Error(`${op.operationId}: action ${id} is not in the matrix`);
    for (const role of identity.roles) {
      const cell = action.cells[role];
      if (!cell) continue;
      if (object === null) {
        if (cell.effect === 'allow') matched.push(`${id}/${role}${cell.when.length ? ' (filter)' : ''}`);
        continue;
      }
      const holds = cell.when.every((c) => {
        const condition = CONDITIONS[c];
        if (!condition) throw new Error(`${op.operationId}: no oracle for condition ${c}`);
        return condition(identity, object, ctx);
      });
      if (!holds) continue;
      if (cell.effect === 'allow') matched.push(`${id}/${role}`);
      else if (cell.denyAs === 404) hide = true;
    }
  }
  if (matched.length > 0) return { status: 'allow', why: `allow: ${matched.join(', ')}` };
  if (hide) return { status: 404, code: 'NOT_FOUND', why: `denyAs 404 in ${actionIds.join(', ')}` };
  return { status: 403, code: 'NOT_PERMITTED', why: `checkOrder condition: no allow cell in ${actionIds.join(', ')}` };
}
