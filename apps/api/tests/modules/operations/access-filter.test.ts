import { pendingFilterFor, type PendingFilter, type Principal } from '@mish/service-kit';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { OperationsService } from '../../../src/modules/operations/operations.service';
import {
  ADMIN,
  expectExpressible,
  ALL,
  either,
  matrix,
  NOTHING,
  only,
  past,
  seed,
  STUDENT,
  TEACHER,
  LIST_OPERATIONS,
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

it('every condition the matrix puts on a list is one the module can express', async () => {
  for (const operation of LIST_OPERATIONS.operations)
    await expectExpressible(operation, (f, p) => OperationsService.prototype['accessFilter'](f, p));
});

it('the state and kind of the query only narrow what the access filter gives', async () => {
  let where: unknown;
  const collection = t.db.collection('f_operations');
  const spy = vi.spyOn(collection, 'find').mockImplementation((f) => {
    where = f;
    throw new Error('seen');
  });
  const service = Object.create(OperationsService.prototype) as OperationsService;
  Object.defineProperty(service, 'collection', { value: collection });
  const query = { page: 0, size: 10, state: 'queued', kind: 'x' } as never;
  await expect(service.list(query, only('initiator'), TEACHER)).rejects.toThrow('seen');
  expect(where).toEqual({ $and: [{ initiatorId: 'alice' }, { state: { $eq: 'queued' } }, { kind: { $eq: 'x' } }] });
  spy.mockRestore();
});

it('a condition the module does not know matches no document', async () => {
  expect(await operations(only('no-such-condition'))).toEqual([]);
  expect(await operations(either(['no-such-condition'], ['initiator']))).toEqual(['hers']);
});
