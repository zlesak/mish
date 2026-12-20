import { describe, expect, it } from 'vitest';
import { doc, h, p } from '../../src/test/docs.js';
import { buildOutline, orphanedSubchapterModels } from '../../src/outline/index.js';

describe('outline (CH-018, CH-019 for v1)', () => {
  it('CH-018: subchapters are level-1 headers in order, with their model or null', () => {
    const outline = buildOutline(doc(h('a1', 1, 'Intro'), h('a2', 2, 'Nested'), h('a3', 1, 'Body')), { a3: 'model-3' });
    expect(outline.subchapters.map((s) => [s.id, s.title, s.modelId])).toEqual([
      ['a1', 'Intro', null],
      ['a3', 'Body', 'model-3'],
    ]);
  });

  it('CH-019: lower headers belong to the previous level-1 header; headers before the first are left out; tags removed', () => {
    const outline = buildOutline(
      doc(
        h('h0', 2, 'Před'),
        p('p0', 'úvod'),
        h('h1', 1, '<b>Intro</b>'),
        h('h2', 2, 'Nested A'),
        p('p1', 'x'),
        h('h3', 3, 'Nested B'),
        h('h4', 1, 'Body'),
      ),
      { h1: 'model-1' },
    );
    expect(outline.introBlockIds).toEqual(['h0', 'p0']);
    expect(outline.subchapters).toEqual([
      {
        id: 'h1',
        title: 'Intro',
        modelId: 'model-1',
        sections: [
          { id: 'h2', title: 'Nested A', level: 2 },
          { id: 'h3', title: 'Nested B', level: 3 },
        ],
        blockIds: ['h1', 'h2', 'p1', 'h3'],
      },
      { id: 'h4', title: 'Body', modelId: null, sections: [], blockIds: ['h4'] },
    ]);
  });

  it('CH-019: no level-1 header gives no subchapters', () => {
    expect(buildOutline(doc(h('a', 2, 'x'), p('b', 'y'))).subchapters).toEqual([]);
    expect(buildOutline(doc()).subchapters).toEqual([]);
  });

  it('#50: renaming a header keeps the subchapter id and its model', () => {
    const models = { s1: 'femur' };
    const before = buildOutline(doc(h('s1', 1, 'Stehenní kost'), p('p', 'x')), models);
    const after = buildOutline(doc(h('s1', 1, 'Femur'), p('p', 'x')), models);
    expect(after.subchapters[0]).toMatchObject({ id: before.subchapters[0]!.id, title: 'Femur', modelId: 'femur' });
  });

  it('#50: moving a block keeps the subchapter ids and models', () => {
    const models = { s1: 'm1', s2: 'm2' };
    const moved = buildOutline(doc(h('s2', 1, 'Druhá'), p('p2', 'b'), h('s1', 1, 'První'), p('p1', 'a')), models);
    expect(moved.subchapters.map((s) => [s.id, s.modelId, s.blockIds])).toEqual([
      ['s2', 'm2', ['s2', 'p2']],
      ['s1', 'm1', ['s1', 'p1']],
    ]);
  });

  it('a subchapterModels key inherited from Object.prototype is not a model', () => {
    expect(buildOutline(doc(h('constructor', 1, 'x'))).subchapters[0]!.modelId).toBeNull();
  });

  it('#50: deleting a header that had a model reports "subchapter X had model Y"', () => {
    const previous = doc(h('s1', 1, 'Lebka'), p('p1', 'x'), h('s2', 1, 'Páteř'));
    const current = doc(p('p1', 'x'), h('s2', 1, 'Páteř'));
    expect(orphanedSubchapterModels(current, { s1: 'skull', s2: 'spine' }, previous)).toEqual([
      { blockId: 's1', modelId: 'skull', title: 'Lebka' },
    ]);
    // Demoted to level 2: no longer a subchapter either.
    expect(orphanedSubchapterModels(doc(h('s1', 2, 'Lebka')), { s1: 'skull' })).toEqual([
      { blockId: 's1', modelId: 'skull', title: '' },
    ]);
  });
});
