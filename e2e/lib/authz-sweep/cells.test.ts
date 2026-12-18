import { describe, expect, it } from 'vitest';
import { generateCells } from './cells';
import { loadContracts, loadMatrix } from './contracts';
import { testFixture } from './test-fixture';

const { cells, skipped } = generateCells(loadMatrix(), loadContracts(), testFixture());
const pick = (op: string, identity: string, cls: string, dimension = '') =>
  cells.filter((c) => c.operationId === op && c.identity === identity && c.cls === cls && c.dimension === dimension);
const one = (...args: Parameters<typeof pick>) => {
  const found = pick(...args);
  expect(found, args.join(' ')).toHaveLength(1);
  return found[0]!;
};

describe('generateCells', () => {
  it('covers every operation of the contracts', () => {
    const ops = new Set([...cells.map((c) => c.operationId), ...skipped.map((s) => s.operationId)]);
    expect(ops.size).toBe(loadContracts().length);
    expect(new Set(cells.map((c) => c.id)).size).toBe(cells.length);
  });

  it('finalize: allowed reads 200, allowed invalid bodies 400 REQUEST_INVALID, denied cells keep the oracle answer', () => {
    expect(one('getChapter', 'bart', 'chapter:alice-published-all').expect).toEqual({ status: 200 });
    expect(one('getChapter', 'erik', 'chapter:alice-published-group').expect).toMatchObject({ status: 404 });
    expect(one('getChapter', 'anonymous', 'chapter:alice-published-all').expect).toMatchObject({ status: 401 });
    expect(one('updateChapter', 'alice', 'chapter:alice-published-all').expect).toEqual({
      status: 400,
      code: 'REQUEST_INVALID',
    });
    expect(one('updateChapter', 'dana', 'chapter:alice-published-all').expect).toMatchObject({
      status: 403,
      code: 'NOT_PERMITTED',
    });
    expect(one('createChapter', 'bart', 'none').expect).toMatchObject({ status: 403, code: 'ROLE_REQUIRED' });
  });

  it('sends probes that do not write: an empty JSON body, a form without its file part', () => {
    expect(one('updateChapter', 'alice', 'chapter:alice-published-all').request.json).toEqual({});
    expect(one('importChapterFromMoodle', 'alice', 'import:new').request.multipart).toEqual([['probe', '1']]);
  });

  it('pairs hidden and nonexistent objects for D7, the nonexistent one as reference', () => {
    const hidden = one('getChapter', 'erik', 'chapter:alice-published-group');
    const reference = one('getChapter', 'erik', 'chapter:nonexistent');
    expect(hidden.d7).toEqual({ key: 'getChapter|erik', reference: false });
    expect(reference.d7).toEqual({ key: 'getChapter|erik', reference: true });
    expect(one('getChapter', 'erik', 'chapter:malformed').d7).toBeUndefined();
  });

  it('skips allowed cells of deny-only writes and allowed quiz starts', () => {
    expect(skipped.some((s) => s.operationId === 'deleteCourse' && s.identity === 'alice')).toBe(true);
    expect(pick('deleteCourse', 'alice', 'course:alice-published')).toHaveLength(0);
    expect(one('deleteCourse', 'dana', 'course:alice-published').expect.status).toBe(403);
    expect(skipped.some((s) => s.operationId === 'startQuizAttempt' && s.identity === 'bart')).toBe(true);
  });

  it('startQuizAttempt: hidden quiz 404 (D7), a quiz the identity reads 403', () => {
    expect(one('startQuizAttempt', 'bart', 'quiz:alice-draft', 'quizId').expect).toMatchObject({ status: 404 });
    expect(one('startQuizAttempt', 'dana', 'quiz:alice-draft', 'quizId').expect).toMatchObject({ status: 403 });
  });
});

describe('dimension cells', () => {
  it('import mode × target: own and co-authored 409 VERSION_CONFLICT, foreign 403, nonexistent 404, admin on foreign allowed', () => {
    expect(one('importChapterFromMoodle', 'alice', 'chapter:alice-draft-history', 'mode=replace').expect).toMatchObject(
      { status: 409, code: 'VERSION_CONFLICT' },
    );
    // dana co-authors alice's history chapter (ADR 0010 R106, #394): her import reaches the version check; alice's
    // import into dana's draft (no right) is a 403.
    expect(one('importChapterFromMoodle', 'dana', 'chapter:alice-draft-history', 'mode=replace').expect).toMatchObject({
      status: 409,
      code: 'VERSION_CONFLICT',
    });
    expect(one('importChapterFromMoodle', 'alice', 'chapter:dana-draft', 'mode=replace').expect).toMatchObject({
      status: 403,
    });
    expect(one('importChapterFromMoodle', 'alice', 'chapter:nonexistent', 'mode=append').expect).toMatchObject({
      status: 404,
    });
    expect(one('importChapterFromMoodle', 'carol', 'chapter:alice-draft-history', 'mode=append').expect).toMatchObject({
      status: 409,
    });
    expect(one('importChapterFromMoodle', 'bart', 'chapter:alice-draft-history', 'mode=append').expect).toMatchObject({
      status: 403,
      code: 'ROLE_REQUIRED',
    });
  });

  it('import mode without a target: 400 for teachers, 400 or 403 for the admin', () => {
    expect(one('importChapterFromMoodle', 'alice', 'import:new', 'mode=replace').expect).toMatchObject({ status: 400 });
    expect(one('importChapterFromMoodle', 'carol', 'import:new', 'mode=replace').expect).toMatchObject({
      status: 400,
      alt: 403,
    });
  });

  it('heatmap context, grant targets and result filters are generated with their comparisons', () => {
    expect(cells.some((c) => c.operationId === 'getModelSelectionHeatmap' && c.dimension.startsWith('context='))).toBe(
      true,
    );
    const targets = cells.filter((c) => c.probe === 'grant-target');
    expect(targets.length).toBeGreaterThan(0);
    const filters = cells.filter((c) => c.probe === 'filter');
    expect(filters.some((c) => c.dimension === 'groupId' && c.same?.reference)).toBe(true);
    expect(filters.filter((c) => c.identity === 'bart').every((c) => c.expect.status === 403)).toBe(true);
  });
});
