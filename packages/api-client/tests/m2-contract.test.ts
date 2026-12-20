// What the V2/V3 items of M2 build on (ADR 0005, DEVCR-M2-1): the generated client must carry the list filters of the
// filter-bar boards (#91), the usage and upload shapes and the new error codes. Removing one from docs/api breaks this
// file at typecheck once the client is regenerated, and check:generated fails until it is.
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ListChaptersParams } from '../src/generated/chapters';
import { ProblemCode, type ListModelsParams, type ModelUsage } from '../src/generated/models';
import { ListChaptersQueryParams } from '../src/generated/chapters.zod';
import { ListModelsQueryParams } from '../src/generated/models.zod';

describe('M2 list filters (#91, filter-bar of M2-7 and M2-8)', () => {
  it('listModels: Stav, Autor, Použití, Upraveno od–do, Moje / Moje koncepty, sort', () => {
    expectTypeOf<ListModelsParams>().toHaveProperty('state');
    expectTypeOf<ListModelsParams>().toHaveProperty('creatorId');
    expectTypeOf<ListModelsParams>().toHaveProperty('creatorName');
    expectTypeOf<ListModelsParams>().toHaveProperty('inUse');
    expectTypeOf<ListModelsParams>().toHaveProperty('updatedFrom');
    expectTypeOf<ListModelsParams>().toHaveProperty('updatedTo');
    expectTypeOf<ListModelsParams>().toHaveProperty('ownerId');
    expectTypeOf<ListModelsParams>().toHaveProperty('sortBy');
    expect(Object.keys(ListModelsQueryParams.shape)).toEqual(
      expect.arrayContaining(['state', 'creatorId', 'inUse', 'updatedFrom', 'updatedTo', 'ownerId', 'sortBy']),
    );
  });

  it('listChapters: Stav, Autor, Obsahuje model, Upraveno od–do, Moje / Moje koncepty, sort', () => {
    expectTypeOf<ListChaptersParams>().toHaveProperty('state');
    expectTypeOf<ListChaptersParams>().toHaveProperty('creatorId');
    expectTypeOf<ListChaptersParams>().toHaveProperty('modelId');
    expectTypeOf<ListChaptersParams>().toHaveProperty('updatedFrom');
    expectTypeOf<ListChaptersParams>().toHaveProperty('updatedTo');
    expectTypeOf<ListChaptersParams>().toHaveProperty('ownerId');
    expect(Object.keys(ListChaptersQueryParams.shape)).toEqual(
      expect.arrayContaining(['state', 'creatorId', 'modelId', 'updatedFrom', 'updatedTo', 'ownerId', 'sortBy']),
    );
  });
});

describe('M2 shapes', () => {
  it('model usage hides foreign quizzes behind a count (Q10)', () => {
    expectTypeOf<ModelUsage['hiddenQuizzes']>().toEqualTypeOf<number>();
  });

  it('knows the M2 problem codes, processing apart from a pending scan', () => {
    expect(Object.values(ProblemCode)).toEqual(
      expect.arrayContaining(['FILE_SCAN_PENDING', 'MODEL_PROCESSING', 'FILE_TOO_LARGE', 'MALWARE_DETECTED']),
    );
  });
});
