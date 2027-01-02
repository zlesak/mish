// CH-079, CH-082: what a save counts is what the comparison of the two states shows.
import { describe, expect, it } from 'vitest';
import { saveChanges } from '../../../../src/modules/chapters/versions/changes';

const state = {
  name: 'Stehenní kost',
  description: null as string | null,
  mainModelId: 'm1',
  content: { blocks: [{ id: 'a', type: 'paragraph', data: { text: 'Text.' } }] as never },
  subchapterModels: [],
};

describe('saveChanges', () => {
  it.each([
    ['the description', { description: 'Popis' }],
    ['the default model', { mainModelId: 'm2' }],
    ['the name', { name: 'Holenní kost' }],
  ])('%s is a change of its own', (_what, change) => {
    expect(saveChanges(state, { ...state, ...change })).toMatchObject({ changes: 1, subchapters: 0 });
  });

  it('name and description are two', () => {
    expect(saveChanges(state, { ...state, name: 'Jiná', description: 'Popis' }).changes).toBe(2);
  });

  it('no description and an empty one are the same', () => {
    expect(saveChanges(state, { ...state, description: '' }).changes).toBe(0);
  });
});
