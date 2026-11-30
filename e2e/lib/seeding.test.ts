import type { APIRequestContext } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { ensureSeed, type Seeder } from './seeding';

// A listing that answers like the API: items by name; `exists` says whether an id is the live seed.
function stack(items: { id: string; name: string }[]) {
  const get = vi.fn(async (url: string) => ({
    ok: () => true,
    status: () => 200,
    text: async () => '',
    json: async () => ({ elements: items.filter((i) => url.includes(`name=${encodeURIComponent(i.name)}`)) }),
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
