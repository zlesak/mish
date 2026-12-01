import type { APIRequestContext } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { ensureSeed, findByName, FIND_MAX_PAGES, FIND_PAGE_SIZE, seeders, type Seeder } from './seeding';
import { SEED_QUIZ_NAME } from './seed-quiz';

// A listing that answers like the API: items by name; `exists` says whether an id is the live seed.
function stack(items: { id: string; name: string }[]) {
  const get = vi.fn(async (url: string) => ({
    ok: () => true,
    status: () => 200,
    text: async () => '',
    json: async () => {
      const matching = items.filter((i) => url.includes(`name=${encodeURIComponent(i.name)}`));
      return { total: matching.length, elements: matching };
    },
  }));
  return { get } as unknown as APIRequestContext;
}
const seeder = (live: Set<string>, create: Seeder['create']): Seeder => ({
  user: 'alice',
  listing: '/api/chapters',
  name: 'Seed',
  exists: async (_api, id) => live.has(id),
  create,
});

describe('seeder reuse (M2 follow-up: lost record file)', () => {
  it('the recorded id that still answers is reused without any listing', async () => {
    const api = stack([]);
    const create = vi.fn(async () => 'new');
    expect(await ensureSeed(seeder(new Set(['rec']), create), api, 'rec')).toEqual({ id: 'rec', reused: true });
    expect(create).not.toHaveBeenCalled();
  });

  it('a lost record: the seed found by its name is reused, not created again', async () => {
    const api = stack([{ id: 'found', name: 'Seed' }]);
    const create = vi.fn(async () => 'new');
    expect(await ensureSeed(seeder(new Set(['found']), create), api, undefined)).toEqual({ id: 'found', reused: true });
    expect(create).not.toHaveBeenCalled();
  });

  it('nothing by that name: a new seed is created', async () => {
    const create = vi.fn(async () => 'new');
    expect(await ensureSeed(seeder(new Set(), create), stack([]), undefined)).toEqual({ id: 'new', reused: false });
  });

  it('a stale record and the stack has the seed under its name: reuse the found one', async () => {
    const api = stack([{ id: 'found', name: 'Seed' }]);
    const create = vi.fn(async () => 'new');
    expect(await ensureSeed(seeder(new Set(['found']), create), api, 'gone')).toEqual({ id: 'found', reused: true });
  });
});

describe('seed:quiz reuse (round 2: a seed unpublished by hand)', () => {
  const api = (quiz: { name: string; state: string; version: number }) => {
    const post = vi.fn(async () => ({
      ok: () => true,
      status: () => 200,
      text: async () => '',
      json: async () => ({}),
    }));
    const get = vi.fn(async () => ({
      ok: () => true,
      status: () => 200,
      text: async () => '',
      json: async () => quiz,
    }));
    return { api: { get, post } as unknown as APIRequestContext, post };
  };

  it('a draft seed is published again with its version, not replaced by a second seed', async () => {
    const { api: stub, post } = api({ name: SEED_QUIZ_NAME, state: 'draft', version: 3 });
    expect(await seeders.quiz.exists(stub, 'q1')).toBe(true);
    expect(post).toHaveBeenCalledWith('/api/quizzes/q1/publish', { data: { version: 3 } });
  });

  it('a published seed is left alone; another quiz under the id is not the seed', async () => {
    const published = api({ name: SEED_QUIZ_NAME, state: 'published', version: 3 });
    expect(await seeders.quiz.exists(published.api, 'q1')).toBe(true);
    expect(published.post).not.toHaveBeenCalled();
    expect(await seeders.quiz.exists(api({ name: 'Jiný', state: 'published', version: 1 }).api, 'q2')).toBe(false);
  });
});

describe('lookup by name past the first page (DEVCR-M3-3 NIT-5)', () => {
  // A substring listing like the API: every item whose name contains the filter, paged by `page` and `size`.
  const paged = (names: string[]) => {
    const get = vi.fn(async (url: string) => {
      const query = new URL(url, 'https://stack.test').searchParams;
      const filter = query.get('name') ?? '';
      const size = Number(query.get('size'));
      const page = Number(query.get('page') ?? 0);
      const matching = names.map((name, i) => ({ id: `id-${i}`, name })).filter((i) => i.name.includes(filter));
      return {
        ok: () => true,
        status: () => 200,
        text: async () => '',
        json: async () => ({ total: matching.length, elements: matching.slice(page * size, (page + 1) * size) }),
      };
    });
    return { api: { get } as unknown as APIRequestContext, get };
  };
  const lookAlikes = (n: number) => Array.from({ length: n }, (_, i) => `Seed kopie ${String(i).padStart(4, '0')}`);

  it('the exact name on the third page is found, reading only the pages it needs', async () => {
    const { api, get } = paged([...lookAlikes(2 * FIND_PAGE_SIZE + 10), 'Seed']);
    expect(await findByName(api, '/api/chapters', 'Seed')).toBe(`id-${2 * FIND_PAGE_SIZE + 10}`);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('no exact name: null after the last page, not one request more', async () => {
    const { api, get } = paged(lookAlikes(FIND_PAGE_SIZE + 1));
    expect(await findByName(api, '/api/chapters', 'Seed')).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('a stack with more look-alikes than the bound: fails loudly instead of creating a duplicate seed', async () => {
    const { api, get } = paged(lookAlikes(FIND_MAX_PAGES * FIND_PAGE_SIZE + 1));
    await expect(findByName(api, '/api/chapters', 'Seed')).rejects.toThrow(/more than 2000 items match/);
    expect(get).toHaveBeenCalledTimes(FIND_MAX_PAGES);
  });
});
