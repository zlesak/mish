import { pendingFilterFor, type PendingFilter, type Principal } from '@mish/service-kit';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { OperationsService } from '../../../src/modules/operations/operations.service';
import {
  ADMIN,
  ALL,
  either,
  matrix,
  NOTHING,
  only,
  past,
  seed,
  STUDENT,
  TEACHER,
} from '../../shared/list-filter.fixture';

let t: TestDatabase;
beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  const operation = (_id: string, initiatorId: string) => ({
    _id,
    initiatorId,
    kind: 'x',
    state: 'queued',
    resource: null,
    kindCancellable: false,
    created: past,
  });
  await seed(t, 'f_operations', [operation('hers', 'alice'), operation('his', 'bob')]);
});
afterAll(async () => {
  await t.close();
});

/** The ids `list` gives for the filter; the service is used for nothing but its collection. */
const operations = async (filter: PendingFilter, principal: Principal = TEACHER) => {
  const service = Object.create(OperationsService.prototype) as OperationsService;
  Object.defineProperty(service, 'collection', { value: t.db.collection('f_operations') });
  const page = await service.list({ page: 0, size: 10 } as never, filter, principal);
  return page.elements.map((o) => o.id).sort();
};

it('operations: each condition and roles', async () => {
  expect(await operations(only('initiator'))).toEqual(['hers']);
  expect(await operations(ALL)).toEqual(['hers', 'his']);
  expect(await operations(NOTHING)).toEqual([]);
  const list = (p: Principal) => operations(pendingFilterFor(matrix, 'listOperations', p), p);
  expect(await list(STUDENT)).toEqual(['hers']);
  expect(await list(TEACHER)).toEqual(['hers']);
  expect(await list(ADMIN)).toEqual(['hers', 'his']);
});

it('a condition the module does not know matches no document', async () => {
  expect(await operations(only('no-such-condition'))).toEqual([]);
  expect(await operations(either(['no-such-condition'], ['initiator']))).toEqual(['hers']);
});
