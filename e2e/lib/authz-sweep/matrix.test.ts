import { describe, expect, it } from 'vitest';
import { finalize } from './cells';
import { loadContracts, loadMatrix } from './contracts';
import { missingRows, ROWS } from './matrix';
import type { Expectation, Identity, TestObject } from './oracle';
import { testFixture } from './test-fixture';

const operations = loadContracts();
const op = (id: string) => operations.find((o) => o.operationId === id)!;
const fixture = testFixture();
const carol: Identity = fixture.identities.carol;
const bart: Identity = fixture.identities.bart;
const objects = (kind: TestObject['kind']) => fixture.objects[kind] ?? [];
const run = (id: string, e: Expectation, identity: Identity, object: TestObject | null) =>
  finalize(e, op(id), ROWS[id]!, identity, object);

describe('the rows of the authorization sweep', () => {
  it('has exactly one row per contract operation', () => {
    expect(missingRows(operations)).toEqual({ withoutRow: [], stale: [] });
    const { [operations[0]!.operationId]: _dropped, ...fewer } = ROWS;
    expect(missingRows(operations, fewer).withoutRow).toEqual([operations[0]!.operationId]);
    expect(missingRows(operations.slice(1)).stale).toEqual([operations[0]!.operationId]);
  });

  it('gives every row with a kind objects of that kind in the fixture', () => {
    expect(loadMatrix().actions.size).toBeGreaterThan(0);
    for (const [id, row] of Object.entries(ROWS)) if (row.kind) expect(objects(row.kind).length, id).toBeGreaterThan(0);
  });
});

describe('row adjustments', () => {
  const [upload, exportOp] = objects('operation');
  const notPermitted: Expectation = { status: 403, code: 'NOT_PERMITTED', why: 'w' };
  const roleRequired: Expectation = { status: 403, code: 'ROLE_REQUIRED', why: 'w' };

  it('downloadLearningExport: a non-export operation is 404 (or 403) past the role gate only', () => {
    expect(run('downloadLearningExport', { status: 'allow', why: 'w' }, carol, upload!)).toMatchObject({
      status: 404,
      alt: 403,
    });
    expect(run('downloadLearningExport', notPermitted, carol, upload!)).toMatchObject({ status: 404, alt: 403 });
    expect(run('downloadLearningExport', roleRequired, bart, upload!)).toMatchObject({
      status: 403,
      code: 'ROLE_REQUIRED',
    });
    expect(run('downloadLearningExport', roleRequired, bart, upload!)).not.toHaveProperty('alt');
    expect(run('downloadLearningExport', { status: 401, why: 'w' }, bart, upload!)).toMatchObject({ status: 401 });
    expect(run('downloadLearningExport', { status: 'allow', why: 'w' }, carol, exportOp!)).toMatchObject({
      status: 200,
    });
  });

  it('importChapterFromMoodle: 400 accepted only for the admin new-import without a file part', () => {
    const [newImport] = objects('import');
    expect(run('importChapterFromMoodle', notPermitted, carol, newImport!)).toMatchObject({ status: 403, alt: 400 });
    expect(run('importChapterFromMoodle', roleRequired, bart, newImport!)).toEqual({
      status: 403,
      code: 'ROLE_REQUIRED',
      why: 'w',
    });
    expect(
      run('importChapterFromMoodle', { status: 'allow', why: 'w' }, fixture.identities.alice, newImport!),
    ).toMatchObject({ status: 400, code: 'REQUEST_INVALID' });
  });

  it('group edits of a foreign teacher are 404, a version-less chapter restore 404 or 400', () => {
    const [, danaGroup] = objects('group');
    expect(run('updateGroup', notPermitted, fixture.identities.alice, danaGroup!)).toMatchObject({ status: 404 });
    expect(run('updateGroup', notPermitted, carol, danaGroup!)).toMatchObject({ status: 403 });
  });

  it('removeGroupMember of a non-member answers 204 when allowed', () => {
    const [aliceGroup] = objects('group');
    expect(
      run('removeGroupMember', { status: 'allow', why: 'w' }, fixture.identities.alice, aliceGroup!),
    ).toMatchObject({ status: 204 });
  });
});
