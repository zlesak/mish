// The cells of the authorization sweep: every operation × identity × test object of its kind (matrix.ts rows), plus
// the operation-mode dimension (`mode`, `context`, `target` × own, foreign and nonexistent target) and the result
// filters. Each cell carries its request and the expected status from the oracle. Pure, unit-tested in cells.test.ts.
import type { ContractOperation, Matrix } from './contracts';
import { ROWS, NONEXISTENT_CHILD, type Probe, type Row, type SweepFixture } from './matrix';
import {
  evaluate,
  type ChapterObject,
  type CourseObject,
  type Expectation,
  type GroupObject,
  type Identity,
  type IdentityName,
  type ImportObject,
  type ModelObject,
  type OracleContext,
  type QuizObject,
  type TestObject,
} from './oracle';

export interface FilePart {
  readonly name: string;
  readonly mimeType: string;
  readonly buffer: Buffer;
}

export interface CellRequest {
  readonly method: ContractOperation['method'];
  /** Path with the query string. */
  readonly url: string;
  readonly json?: unknown;
  /** Form parts in order (the import reads the target parts before the file). */
  readonly multipart?: readonly (readonly [string, string | FilePart])[];
  readonly idempotencyKey: boolean;
}

export interface SweepCell {
  readonly id: string;
  readonly operationId: string;
  readonly identity: IdentityName;
  /** `<kind>:<class>` of the object, `none`, or the dimension's own label. */
  readonly cls: string;
  /** Mode dimension or filter (`mode=append`, `context=quiz`, `target=group`, `groupId`, …); '' for the base matrix. */
  readonly dimension: string;
  readonly probe: Probe | 'mode' | 'filter' | 'grant-target';
  readonly request: CellRequest;
  readonly expect: { readonly status: number; readonly alt?: number; readonly code?: string };
  readonly why: string;
  /** Cells whose 404 must equal the 404 of the nonexistent object (D7): same key, `reference` marks that one. */
  readonly d7?: { readonly key: string; readonly reference: boolean };
  /** Cells whose answer must equal another cell's (filter by a foreign and by a nonexistent group). */
  readonly same?: { readonly key: string; readonly reference: boolean };
}

/** A cell the sweep does not send: allowed by the oracle, and the operation has no probe without a write. */
export interface SkippedCell {
  readonly operationId: string;
  readonly identity: IdentityName;
  readonly cls: string;
  readonly reason: string;
}

const IDENTITIES: readonly IdentityName[] = ['anonymous', 'bart', 'erik', 'member', 'alice', 'dana', 'carol'];

function fillPath(path: string, values: Readonly<Record<string, string>>): string {
  return path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`no value for {${name}} in ${path}`);
    return encodeURIComponent(value).replaceAll('%7E', '~');
  });
}

const withQuery = (path: string, query: Readonly<Record<string, string>>) => {
  const search = new URLSearchParams(query).toString();
  return search ? `${path}?${search}` : path;
};

const firstParam = (path: string) => /\{(\w+)\}/.exec(path)?.[1];

/** The request of a base cell (probe, object). */
function requestOf(op: ContractOperation, row: Row, object: TestObject | null, fixture: SweepFixture): CellRequest {
  const values: Record<string, string> = {};
  const param = firstParam(op.path);
  if (param && object && !row.objectInQuery) values[param] = object.id;
  if (object) Object.assign(values, row.pathParams?.(object) ?? {});
  Object.assign(values, row.fixturePathParams?.(fixture) ?? {});
  const query: Record<string, string> = { ...(row.query?.(object, fixture) ?? {}) };
  if (row.objectInQuery && object) query[row.objectInQuery] = object.id;
  let json: unknown;
  let multipart: CellRequest['multipart'];
  if (row.probe === 'invalid-body' && op.body) {
    // Every JSON body of the contracts has required fields: {} is refused by validation (contracts.test.ts).
    if (op.body.contentType === 'multipart/form-data') multipart = [['probe', '1']];
    else json = {};
  }
  return {
    method: op.method,
    url: withQuery(fillPath(op.path, values), query),
    ...(json !== undefined ? { json } : {}),
    ...(multipart ? { multipart } : {}),
    idempotencyKey: op.idempotencyKey !== null,
  };
}

/** The status of an allowed cell for its probe. */
function allowedStatus(op: ContractOperation, row: Row): { status: number; code?: string } | null {
  switch (row.probe) {
    case 'read':
      return { status: 200 };
    case 'invalid-body':
    case 'missing-version':
      return { status: 400, code: 'REQUEST_INVALID' };
    case 'nonexistent-child':
      return { status: row.allowedStatus ?? 404 };
    case 'finished-operation':
      return { status: 409, code: 'OPERATION_FINISHED' };
    case 'deny-only':
      return null;
  }
  throw new Error(`${op.operationId}: unknown probe`);
}

/** Final expectation: oracle → module adjustments → the probe's answer for allowed cells. */
export function finalize(
  e: Expectation,
  op: ContractOperation,
  row: Row,
  identity: Identity,
  object: TestObject | null,
): { status: number; alt?: number; code?: string; why: string } | 'skip' {
  let x = row.adjust ? row.adjust.apply(e, { identity, object }) : e;
  if (x !== e) x = { ...x, why: `${x.why}; ${row.adjust!.source}` };
  if (x.status === 'public') {
    return op.method === 'GET'
      ? { status: 200, why: x.why }
      : { status: 400, code: 'REQUEST_INVALID', why: `${x.why}; invalid body` };
  }
  if (x.status === 'allow') {
    const allowed = allowedStatus(op, row);
    if (!allowed) return 'skip';
    return { ...allowed, why: `${x.why}; probe ${row.probe}` };
  }
  return {
    status: x.status,
    ...(x.alt !== undefined ? { alt: x.alt } : {}),
    ...(x.code ? { code: x.code } : {}),
    why: x.why,
  };
}

export interface Generated {
  readonly cells: SweepCell[];
  readonly skipped: SkippedCell[];
}

export function generateCells(
  matrix: Matrix,
  operations: readonly ContractOperation[],
  fixture: SweepFixture,
  rows: Readonly<Record<string, Row>> = ROWS,
): Generated {
  const byId = new Map(operations.map((o) => [o.operationId, o]));
  const ctx: OracleContext = {
    matrix,
    operation: (id) => {
      const op = byId.get(id);
      if (!op) throw new Error(`operation ${id} is not in the contracts`);
      return op;
    },
  };
  const cells: SweepCell[] = [];
  const skipped: SkippedCell[] = [];
  const add = (cell: Omit<SweepCell, 'id'>) => cells.push({ ...cell, id: `c${cells.length}` });

  for (const op of operations) {
    const row = rows[op.operationId];
    if (!row) continue; // missingRows reports it
    const noRoute = op.planned || op.placeholder !== null;
    const all = row.kind ? (fixture.objects[row.kind] ?? []) : [null];
    // An operation without a route answers 404 to everything: one object of its kind is enough.
    const objects = noRoute ? all.slice(0, 1) : all;
    if (objects.length === 0) throw new Error(`${op.operationId}: the fixture has no ${row.kind}`);
    for (const object of objects) {
      for (const name of IDENTITIES) {
        const identity = fixture.identities[name];
        const cls = object ? `${object.kind}:${object.cls}` : 'none';
        const result = finalize(evaluate(ctx, op, identity, object), op, row, identity, object);
        if (result === 'skip') {
          skipped.push({
            operationId: op.operationId,
            identity: name,
            cls,
            reason: 'allowed; no probe without a write',
          });
          continue;
        }
        add({
          operationId: op.operationId,
          identity: name,
          cls,
          dimension: '',
          probe: row.probe,
          request: requestOf(op, row, object, fixture),
          expect: { status: result.status, alt: result.alt, code: result.code },
          why: result.why,
          ...(object && !object.malformed
            ? { d7: { key: `${op.operationId}|${name}`, reference: !!object.missing } }
            : {}),
        });
      }
    }
  }
  cells.push(...dimensionCells(ctx, fixture, cells.length));
  startAttemptCells(ctx, fixture, cells, skipped);
  trialCells(ctx, fixture, cells);
  return { cells, skipped };
}

// ---- the operation-mode dimension ----------------------------------------------------------------------------------

const ISO = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString();

function dimensionCells(ctx: OracleContext, fixture: SweepFixture, start: number): SweepCell[] {
  const out: SweepCell[] = [];
  const add = (cell: Omit<SweepCell, 'id'>) => out.push({ ...cell, id: `c${start + out.length}` });
  const ids = IDENTITIES;
  const result = (e: Expectation, allowed: { status: number; code?: string }) =>
    e.status === 'allow' || e.status === 'public'
      ? { status: allowed.status, code: allowed.code, why: `${e.why}; allowed → ${allowed.status}` }
      : { status: e.status, alt: e.alt, code: e.code, why: e.why };

  // Moodle import into an existing chapter (chapter.yaml importChapterFromMoodle, R93): `mode` × target. The form
  // carries the target before a file part and a stale targetVersion, so an allowed import stops at 409
  // VERSION_CONFLICT ("při startu") and writes nothing; a foreign target is 403, a nonexistent one 404. With a target
  // only chapter.import-moodle-existing decides (import into a new chapter is chapter.import-moodle).
  const importOp = ctx.operation('importChapterFromMoodle');
  for (const mode of ['replace', 'append'] as const) {
    for (const target of fixture.importTargets) {
      const object: ImportObject = {
        kind: 'import',
        cls: target.cls,
        id: target.id,
        target: target.missing ? null : target,
      };
      for (const name of ids) {
        const identity = fixture.identities[name];
        const e = target.missing
          ? evaluate(ctx, importOp, identity, target)
          : evaluate(ctx, importOp, identity, object, {
              // The target actions the import decides itself (PV-12), a co-author's included (ADR 0010 R106, #394).
              actions: ['chapter.import-moodle-existing', 'chapter.import-moodle-existing-collaborator'],
            });
        add({
          operationId: importOp.operationId,
          identity: name,
          cls: `chapter:${target.cls}`,
          dimension: `mode=${mode}`,
          probe: 'mode',
          request: {
            method: 'POST',
            url: importOp.path,
            multipart: [
              ['targetChapterId', target.id],
              ['targetVersion', '999999'],
              ['mode', mode],
              ['file', { name: 'kniha.zip', mimeType: 'application/zip', buffer: fixture.zip }],
            ],
            idempotencyKey: true,
          },
          expect: result(e, { status: 409, code: 'VERSION_CONFLICT' }),
          why: result(e, { status: 409 }).why,
          d7: { key: `${importOp.operationId}|${name}|mode=${mode}`, reference: !!target.missing },
        });
      }
    }
    // `mode` without a target: IMPORT_TARGET_INCOMPLETE for whoever may import (a new chapter: teachers only, D2). The
    // form names neither action (chapter.yaml: "nekonzistentní pole … 400"), so an admin past the operation gate may
    // get the 400 or the 403 of chapter.import-moodle; nothing is written either way.
    for (const name of ids) {
      const identity = fixture.identities[name];
      const decided = evaluate(ctx, importOp, identity, { kind: 'import', cls: 'new', id: '', target: null });
      const e: Expectation =
        decided.status === 403 && decided.code === 'NOT_PERMITTED'
          ? { ...decided, status: 400, alt: 403, code: undefined, why: `${decided.why}; inconsistent form: 400 or 403` }
          : decided;
      add({
        operationId: importOp.operationId,
        identity: name,
        cls: 'import:new',
        dimension: `mode=${mode}`,
        probe: 'mode',
        request: {
          method: 'POST',
          url: importOp.path,
          multipart: [
            ['mode', mode],
            ['file', { name: 'kniha.zip', mimeType: 'application/zip', buffer: fixture.zip }],
          ],
          idempotencyKey: true,
        },
        expect: result(e, { status: 400, code: 'REQUEST_INVALID' }),
        why: result(e, { status: 400 }).why,
      });
    }
  }

  // Heatmap `context` (analytics.yaml getModelSelectionHeatmap): `model` is served, `quiz` is planned and answers 400
  // PLANNED – after authorization, so a caller who may not see the heatmap still gets 403/404.
  const heatmap = ctx.operation('getModelSelectionHeatmap');
  for (const context of ['model', 'quiz'] as const) {
    for (const model of fixture.heatmapModels) {
      for (const name of ids) {
        const e = evaluate(ctx, heatmap, fixture.identities[name], model);
        const query: Record<string, string> = { textureId: model.textureId, context };
        if (context === 'quiz') query['quizId'] = fixture.params.anyQuiz;
        const r = result(e, context === 'model' ? { status: 200 } : { status: 400, code: 'REQUEST_INVALID' });
        add({
          operationId: heatmap.operationId,
          identity: name,
          cls: `model:${model.cls}`,
          dimension: `context=${context}`,
          probe: 'mode',
          request: {
            method: 'GET',
            url: withQuery(fillPath(heatmap.path, { modelId: model.id }), query),
            idempotencyKey: false,
          },
          expect: { status: r.status, alt: r.alt, code: r.code },
          why: r.why,
          ...(model.malformed
            ? {}
            : { d7: { key: `${heatmap.operationId}|${name}|context=${context}`, reference: !!model.missing } }),
        });
      }
    }
  }

  // Access-grant `target` (common.yaml AccessTarget) on chapters and courses: all-authenticated and the groups the
  // caller may use get a body with validTo before validFrom (422, no write); a group the caller may not use – a foreign
  // or a nonexistent one – gets a valid body and must answer 422 GROUP_NOT_FOUND, the same for both (CRS-019).
  const grantOps: [ContractOperation, readonly (ChapterObject | CourseObject)[]][] = [
    [ctx.operation('createChapterAccessGrant'), fixture.grantTargets.chapters],
    [ctx.operation('createCourseAccessGrant'), fixture.grantTargets.courses],
  ];
  const targets: (GroupObject | null)[] = [null, ...fixture.grantTargets.groups];
  for (const [op, objects] of grantOps) {
    for (const object of objects) {
      for (const group of targets) {
        for (const name of ids) {
          const identity = fixture.identities[name];
          const e = evaluate(ctx, op, identity, object);
          const usable =
            group === null || (!group.missing && (identity.roles.includes('admin') || group.owner === identity.sub));
          const target = group === null ? { type: 'all-authenticated' } : { type: 'group', groupId: group.id };
          const json = usable
            ? { target, validFrom: ISO(2), validTo: ISO(1) }
            : { target, validFrom: null, validTo: ISO(1) };
          const r = result(e, { status: 422, code: 'VALIDATION_FAILED' });
          const label = group === null ? 'all-authenticated' : `group:${group.cls}`;
          const sameKey = `${op.operationId}|${name}|${object.cls}`;
          add({
            operationId: op.operationId,
            identity: name,
            cls: `${object.kind}:${object.cls}`,
            dimension: `target=${label}`,
            probe: 'grant-target',
            request: {
              method: 'POST',
              url: fillPath(op.path, { chapterId: object.id, courseId: object.id }),
              json,
              idempotencyKey: true,
            },
            expect: { status: r.status, alt: r.alt, code: r.code },
            why: usable ? `${r.why}; dates out of order` : `${r.why}; group not usable: GROUP_NOT_FOUND`,
            ...(e.status === 'allow' && !usable ? { same: { key: sameKey, reference: !!group?.missing } } : {}),
          });
        }
      }
    }
  }

  // Result filters (assessment.yaml listQuizResults, listQuizResultStudents, getQuizResultsOverview; R87): after the decision of the operation
  // the module decides the filter with result.filter-group(-others) / result.filter-course. A foreign and a
  // nonexistent group must give the same answer (Q14 B); a foreign course is 403, a nonexistent one 404.
  for (const opId of ['listQuizResults', 'listQuizResultStudents', 'getQuizResultsOverview']) {
    const op = ctx.operation(opId);
    for (const [param, objects, actions] of [
      ['groupId', fixture.filters.groups, ['result.filter-group', 'result.filter-group-others']],
      ['courseId', fixture.filters.courses, ['result.filter-course']],
    ] as const) {
      for (const object of objects) {
        for (const name of ids) {
          const identity = fixture.identities[name];
          const quiz: QuizObject = fixture.filters.quizOf[name];
          const first = evaluate(ctx, op, identity, opId === 'getQuizResultsOverview' ? quiz : null);
          // A caller without any filter cell (a student) is refused whatever the filter names ("student s filtrem 403").
          const mayFilter = actions.some((a) => identity.roles.some((r) => ctx.matrix.actions.get(a)?.cells[r]));
          const e =
            first.status !== 'allow'
              ? first
              : mayFilter
                ? evaluate(ctx, op, identity, object, { actions })
                : ({ status: 403, code: 'NOT_PERMITTED', why: 'no filter cell for any role of the caller' } as const);
          const r = result(e, { status: 200 });
          add({
            operationId: opId,
            identity: name,
            cls: `${object.kind}:${object.cls}`,
            dimension: param,
            probe: 'filter',
            request: {
              method: 'GET',
              url: withQuery(op.path, { quizId: quiz.id, [param]: object.id }),
              idempotencyKey: false,
            },
            expect: { status: r.status, alt: r.alt, code: r.code },
            why: r.why,
            ...(param === 'groupId' && e.status === 404 && !object.malformed
              ? { same: { key: `${opId}|${name}|${param}`, reference: !!object.missing } }
              : {}),
          });
        }
      }
    }
  }
  return out;
}

/**
 * startQuizAttempt with the quiz in the body (assessment.yaml): a draft or an invisible quiz is 404 (D7). An allowed
 * start creates an attempt, so only the cells the oracle refuses are sent.
 */
function startAttemptCells(ctx: OracleContext, fixture: SweepFixture, cells: SweepCell[], skipped: SkippedCell[]) {
  const op = ctx.operation('startQuizAttempt');
  for (const quiz of fixture.objects.quiz ?? []) {
    for (const name of IDENTITIES) {
      const identity = fixture.identities[name];
      let e = evaluate(ctx, op, identity, quiz);
      const cls = `quiz:${quiz.cls}`;
      if (e.status === 'allow') {
        skipped.push({ operationId: op.operationId, identity: name, cls, reason: 'allowed start creates an attempt' });
        continue;
      }
      // assessment.yaml startQuizAttempt: a draft and a quiz of an inaccessible chapter are 404 (D7) for whom the quiz
      // is hidden; who reads the quiz (getQuiz, e.g. teachers by read-others) learns nothing new from a 403.
      if (
        e.status === 403 &&
        e.code === 'NOT_PERMITTED' &&
        evaluate(ctx, ctx.operation('getQuiz'), identity, quiz).status !== 'allow'
      )
        e = { ...e, status: 404, code: 'NOT_FOUND', why: `${e.why}; assessment.yaml startQuizAttempt: 404 (D7)` };
      cells.push({
        id: `c${cells.length}`,
        operationId: op.operationId,
        identity: name,
        cls,
        dimension: 'quizId',
        probe: 'deny-only',
        request: {
          method: 'POST',
          url: op.path,
          json: { quizId: quiz.malformed ? 'bad~id' : quiz.id },
          idempotencyKey: true,
        },
        expect: { status: e.status as number, alt: e.alt, code: e.code },
        why: e.why,
        ...(quiz.malformed ? {} : { d7: { key: `${op.operationId}|${name}|quizId`, reference: !!quiz.missing } }),
      });
    }
  }
}

/** startQuizTrial with the quiz in the body: it writes nothing, so every cell is sent. */
function trialCells(ctx: OracleContext, fixture: SweepFixture, cells: SweepCell[]) {
  const op = ctx.operation('startQuizTrial');
  for (const quiz of fixture.objects.quiz ?? []) {
    for (const name of IDENTITIES) {
      const e = evaluate(ctx, op, fixture.identities[name], quiz);
      cells.push({
        id: `c${cells.length}`,
        operationId: op.operationId,
        identity: name,
        cls: `quiz:${quiz.cls}`,
        dimension: 'quizId',
        probe: e.status === 'allow' ? 'read' : 'deny-only',
        request: {
          method: 'POST',
          url: op.path,
          json: { quizId: quiz.malformed ? 'bad~id' : quiz.id },
          idempotencyKey: false,
        },
        expect: e.status === 'allow' ? { status: 200 } : { status: e.status as number, alt: e.alt, code: e.code },
        why: e.why,
      });
    }
  }
}

export { IDENTITIES, NONEXISTENT_CHILD };
export type { ModelObject };
