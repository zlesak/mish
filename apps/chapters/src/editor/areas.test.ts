import { describe, expect, it } from 'vitest';
import { areaExists } from '@mish/content';
import { areaCatalog } from './areas';

const femur = {
  id: 'femur',
  name: 'Stehenní kost',
  otherTextures: [
    { id: 'mask', name: 'Povrch', csvContent: '#FF0000;Velký chocholík\n#00ff00;Hlavice\n#ff0000;Duplicita\n' },
    { id: 'plain', name: 'Bez CSV', csvContent: null },
  ],
};

describe('areaCatalog', () => {
  it('builds the AreaIndex of checkChapter and the dialog choices from the texture CSVs', () => {
    const { index, choices } = areaCatalog([femur]);
    expect(index).toEqual({ femur: { mask: ['#ff0000', '#00ff00'] } });
    expect(choices.map((c) => `${c.modelName}/${c.textureName}/${c.areaName}/${c.color}`)).toEqual([
      'Stehenní kost/Povrch/Velký chocholík/#ff0000',
      'Stehenní kost/Povrch/Hlavice/#00ff00',
    ]);
    expect(areaExists(index, { modelId: 'femur', textureId: 'mask', color: '#00ff00' })).toBe(true);
  });

  it('a model without area textures is known (no areas), a model left out is unknown', () => {
    const { index } = areaCatalog([{ id: 'tibia', name: 'Holenní kost' }]);
    expect(index).toEqual({ tibia: {} });
    expect(areaExists(index, { modelId: 'femur', textureId: 'mask', color: '#ff0000' })).toBe(false);
  });

  it('skips rows the strict parser refuses (as the server gate does)', () => {
    const { choices } = areaCatalog([
      { id: 'm', otherTextures: [{ id: 't', csvContent: '#abc;Krátká\nbad\n#123456;Ok' }] },
    ]);
    expect(choices.map((c) => c.areaName)).toEqual(['Ok']);
  });
});
