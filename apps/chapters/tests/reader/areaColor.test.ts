import { describe, expect, it } from 'vitest';
import { areaColorOf, shownAreaColor } from '../../src/reader/areaColor';

const models = [
  { id: 'm1', otherTextures: [{ id: 't1', areas: [{ areaId: 'a-1', color: '#AABBCC' }] }, { id: 't2' }] },
];
const link = { modelId: 'm1', textureId: 't1', areaId: 'a-1' };

describe('CH-037: the colour of an area link comes from the served areas', () => {
  it('finds the current colour by id; an unknown model, texture or area is null', () => {
    expect(areaColorOf(models, link)).toBe('#AABBCC');
    expect(areaColorOf(models, { ...link, areaId: 'a-2' })).toBeNull();
    expect(areaColorOf(models, { ...link, textureId: 't2' })).toBeNull();
    expect(areaColorOf(models, { ...link, modelId: 'm2' })).toBeNull();
    expect(areaColorOf(undefined, link)).toBeNull();
  });

  it('a link is shown only while the viewer shows that area of the model on screen', () => {
    const shown = { modelId: 'm1', areas: [{ textureId: 't1', color: '#aabbcc' }] };
    expect(shownAreaColor(models, shown, link)).toBe('#AABBCC');
    expect(shownAreaColor(models, { ...shown, modelId: 'm2' }, link)).toBeNull();
    expect(shownAreaColor(models, { ...shown, areas: [] }, link)).toBeNull();
  });
});
