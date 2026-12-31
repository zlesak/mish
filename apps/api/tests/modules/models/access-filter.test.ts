import { pendingFilterFor, type PendingFilter } from '@mish/service-kit';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { ObjectId, type Document } from 'mongodb';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { ModelsService } from '../../../src/modules/models/models.service';
import {
  ALL,
  expectExpressible,
  matrix,
  NOTHING,
  only,
  seed,
  STUDENT,
  TEACHER,
} from '../../shared/list-filter.fixture';

let t: TestDatabase;
const published = new ObjectId();
const draft = new ObjectId();
beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await seed(t, 'f_models', [
    { _id: published, state: 'published' },
    { _id: draft, state: 'draft' },
  ]);
});
afterAll(async () => {
  await t.close();
});

/** The states of the documents `byIds` gives for the filter; the service is used for nothing but its collection. */
const models = async (filter: PendingFilter) => {
  const collection = t.db.collection<Document>('f_models');
  const service = Object.assign(Object.create(ModelsService.prototype), { models: () => collection }) as ModelsService;
  const docs = await service.byIds([String(published), String(draft)], filter);
  return docs.map((d) => d.state);
};

it('models: each condition and roles', async () => {
  expect(await models(only('published'))).toEqual(['published']);
  expect(await models(only('draft'))).toEqual(['draft']);
  expect(await models(ALL)).toEqual(['published', 'draft']);
  expect(await models(NOTHING)).toEqual([]);
  for (const operation of ['listModels', 'listModelsByIds', 'downloadModelPicture']) {
    expect(await models(pendingFilterFor(matrix, operation, STUDENT))).toEqual(['published']);
    expect(await models(pendingFilterFor(matrix, operation, TEACHER))).toEqual(['published', 'draft']);
  }
});

it('every condition the matrix puts on a list is one the module can express', async () => {
  for (const operation of ['listModels', 'listModelsByIds', 'downloadModelPicture'])
    await expectExpressible(operation, (f) => ModelsService.prototype['accessFilter'](f));
});

it('a condition the module does not know matches no document', async () => {
  expect(await models(only('no-such-condition'))).toEqual([]);
});
