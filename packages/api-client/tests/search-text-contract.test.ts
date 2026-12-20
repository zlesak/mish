// zlesak/mish#391: `searchText` of the listings is at most 200 characters (the API refuses more with 400 TOO_BIG,
// apps/api queryText(200)); the contract says so, so the generated client knows the limit. The server side of the
// same check is apps/api/tests/query-text-contract.test.ts (#414, every query parameter).
import { describe, expect, it } from 'vitest';
import { ListChaptersQueryParams, listChaptersQuerySearchTextMax } from '../src/generated/chapters.zod';
import { ListModelsQueryParams } from '../src/generated/models.zod';
import { ListQuizzesQueryParams } from '../src/generated/quizzes.zod';
import { searchChaptersQueryQMax } from '../src/generated/search.zod';

describe('#391 listing searchText maxLength', () => {
  it('listChapters searchText: at most 200 characters, like the server', () => {
    expect(listChaptersQuerySearchTextMax).toBe(200);
    expect(ListChaptersQueryParams.safeParse({ searchText: 'x'.repeat(200) }).success).toBe(true);
    expect(ListChaptersQueryParams.safeParse({ searchText: 'x'.repeat(201) }).success).toBe(false);
  });

  it('listModels and listQuizzes share the parameter and its limit', () => {
    for (const schema of [ListModelsQueryParams, ListQuizzesQueryParams]) {
      expect(schema.safeParse({ searchText: 'x'.repeat(200) }).success).toBe(true);
      expect(schema.safeParse({ searchText: 'x'.repeat(201) }).success).toBe(false);
    }
  });

  it('the content search keeps its own, longer limit (search.yaml q)', () => {
    expect(searchChaptersQueryQMax).toBe(500);
  });
});
