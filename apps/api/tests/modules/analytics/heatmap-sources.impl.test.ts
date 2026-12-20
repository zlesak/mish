import { describe, expect, it } from 'vitest';
import type { ModelOwnerSource, ModelsPublicApi } from '../../../src/modules/models';
import { SelectionHeatmapSourcesImpl } from '../../../src/modules/analytics/heatmap-sources.impl';

// How the heatmap (PV-9) composes the port of `models`, and its clock.

describe('SelectionHeatmapSourcesImpl', () => {
  const owners = new Map([
    ['m1', 'alice'],
    ['m-empty', 'alice'],
  ]);
  const impl = new SelectionHeatmapSourcesImpl(
    { getOwner: async (id: string) => (owners.has(id) ? { ownerId: owners.get(id)! } : null) } as ModelOwnerSource,
    {
      getModelForQuiz: async (id: string) =>
        id === 'm1'
          ? {
              modelId: 'm1',
              version: 4,
              fileId: 'f',
              textures: [
                { textureId: 'tx-main', textureFileId: 'f1', isPrimary: true },
                { textureId: 'tx-areas', textureFileId: 'f2', isPrimary: false },
              ],
            }
          : null,
    } as unknown as ModelsPublicApi,
  );

  it('the owner, the current version and the texture ids; an unknown model is null', async () => {
    expect(await impl.model('m1')).toEqual({ ownerId: 'alice', version: 4, textureIds: ['tx-main', 'tx-areas'] });
    expect(await impl.model('m-none')).toBeNull();
  });

  it('a model without files keeps its owner (403 stays 403) and has no texture (any textureId is 404)', async () => {
    expect(await impl.model('m-empty')).toEqual({ ownerId: 'alice', version: 1, textureIds: [] });
  });

  it('the clock is the real one (the daily cut-off is computed from it)', () => {
    const before = Date.now();
    const now = impl.now().getTime();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });
});
