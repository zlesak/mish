// Seeding the stack (lib/seed.ts): one item per kind through the API, in one serial step of the warm-up, reused
// within a run when its recorded id still answers (idempotent). A failure throws: on a stack the suite never falls
// back to a stand-in id. M2-8 adds `chapter` as one more entry of `seeders` (after `model`, which it needs).
import type { APIRequestContext } from '@playwright/test';
import { apiAs, createModelViaApi } from './api';
import type { TestUser } from './keycloak';
import { readSeed, SEED_MODEL_NAME, seedKinds, writeSeed, type SeedKind } from './seed';

interface Seeder {
  user: TestUser;
  /** The recorded item still exists as the seed (right name and state, readable by its user). */
  exists: (api: APIRequestContext, id: string) => Promise<boolean>;
  create: (api: APIRequestContext) => Promise<string>;
}

const seeders: Record<SeedKind, Seeder> = {
  model: {
    user: 'alice',
    exists: async (api, id) => {
      const response = await api.get(`/api/models/${encodeURIComponent(id)}`);
      if (!response.ok()) return false;
      const model = (await response.json()) as { name?: string; state?: string };
      // Still published: an unpublished seed would be a 404 for bart's sweep.
      return model.name === SEED_MODEL_NAME && model.state === 'published';
    },
    create: (api) => createModelViaApi(api, { name: SEED_MODEL_NAME, publish: true }),
  },
};

/** Seeds every kind in order; returns what was created or reused. */
export async function seedStack(): Promise<Record<string, { id: string; reused: boolean }>> {
  const done: Record<string, { id: string; reused: boolean }> = {};
  for (const kind of seedKinds) {
    const seeder = seeders[kind];
    const api = await apiAs(seeder.user);
    try {
      const known = readSeed()[kind];
      if (known && (await seeder.exists(api, known))) {
        done[kind] = { id: known, reused: true };
        continue;
      }
      const id = await seeder.create(api);
      writeSeed(kind, id);
      done[kind] = { id, reused: false };
    } finally {
      await api.dispose();
    }
  }
  return done;
}
