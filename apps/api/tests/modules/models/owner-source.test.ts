import { describe, expect, it } from 'vitest';
import type { ModelsService } from '../../../src/modules/models/models.service';
import { ModelOwnerSourceImpl } from '../../../src/modules/models/owner-source';

// AN-5: the port analytics reads a model's owner through.

describe('ModelOwnerSourceImpl', () => {
  const source = new ModelOwnerSourceImpl({
    get: async (id: string) => (id === 'm1' ? { ownerId: 'alice' } : id === 'm2' ? { ownerId: null } : null),
  } as unknown as ModelsService);
  it('gives the owner, null for an ownerless model, null for an unknown one', async () => {
    expect(await source.getOwner('m1')).toEqual({ ownerId: 'alice' });
    expect(await source.getOwner('m2')).toEqual({ ownerId: null });
    expect(await source.getOwner('m3')).toBeNull();
  });
});
