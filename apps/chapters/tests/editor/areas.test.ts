import { describe, expect, it } from 'vitest';
import { areaExists } from '@mish/content';
import { areaCatalog } from '../../src/editor/areas';

const femur = {
  id: 'femur',
  name: 'Stehenní kost',
  otherTextures: [
    {
      id: 'mask',
      name: 'Povrch',
      areas: [
        { areaId: 'a-choch', color: '#ff0000', name: 'Velký chocholík' },
        { areaId: 'a-hlav', color: '#00ff00', name: 'Hlavice' },
        { areaId: 'a-choch', color: '#ff0000', name: 'Duplicita' },
      ],
    },
    { id: 'plain', name: 'Bez CSV', areas: [] },
  ],
};

describe('areaCatalog', () => {
  it('builds the AreaIndex of checkChapter (area ids, CH-037) and the dialog choices from the served areas', () => {
    const { index, choices } = areaCatalog([femur]);
    expect(index).toEqual({ femur: { mask: ['a-choch', 'a-hlav'] } });
    expect(choices.map((c) => `${c.modelName}/${c.textureName}/${c.areaName}/${c.areaId}/${c.color}`)).toEqual([
      'Stehenní kost/Povrch/Velký chocholík/a-choch/#ff0000',
      'Stehenní kost/Povrch/Hlavice/a-hlav/#00ff00',
    ]);
    expect(areaExists(index, { modelId: 'femur', textureId: 'mask', areaId: 'a-hlav' })).toBe(true);
    // a colour is not an area id
    expect(areaExists(index, { modelId: 'femur', textureId: 'mask', areaId: '#00ff00' })).toBe(false);
  });

  it('a model without area textures is known (no areas), a model left out is unknown', () => {
    const { index } = areaCatalog([{ id: 'tibia', name: 'Holenní kost' }]);
    expect(index).toEqual({ tibia: {} });
    expect(areaExists(index, { modelId: 'femur', textureId: 'mask', areaId: 'a-choch' })).toBe(false);
  });
});
