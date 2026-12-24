import { describe, expect, it } from 'vitest';
import { detectFileType, glbHasNothingToDraw } from '../src/index.js';

const accessors = [{ count: 3 }, { count: 3 }];
const meshes = [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }];
const valid = { scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes, accessors };

describe('glbHasNothingToDraw (#721)', () => {
  it.each([
    ['one mesh', valid],
    ['no `scene`, the first one is shown', { ...valid, scene: undefined }],
    ['several scenes', { ...valid, scene: 1, scenes: [{ nodes: [] }, { nodes: [0] }] }],
    ['nodes that only group', { ...valid, nodes: [{ children: [1, 2] }, { name: 'empty' }, { mesh: 0 }] }],
    ['a primitive without indices', { ...valid, meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] }],
    ['an accessor without a bufferView', { ...valid, accessors: [{ count: 3 }, { count: 3, sparse: {} }] }],
    ['a broken mesh no scene uses', { ...valid, meshes: [...meshes, { primitives: [{ indices: 9 }] }] }],
    ['a cycle of nodes', { ...valid, nodes: [{ mesh: 0, children: [0] }] }],
    // Not an object: the chunk could not be read, the file is left to the viewer.
    ['no JSON object', null],
  ])('takes %s', (_, json) => {
    expect(glbHasNothingToDraw(json)).toBe(false);
  });

  it.each([
    ['nothing at all', { asset: { version: '2.0' } }],
    ['no meshes', { ...valid, meshes: undefined, nodes: [{}] }],
    ['an empty scene', { ...valid, scenes: [{ nodes: [] }] }],
    ['no scenes', { ...valid, scenes: undefined }],
    ['a `scene` that does not exist', { ...valid, scene: 3 }],
    ['the shown scene empty beside a full one', { ...valid, scenes: [{ nodes: [] }, { nodes: [0] }] }],
    ['a scene that names a missing node', { ...valid, scenes: [{ nodes: [0, 5] }] }],
    ['a node with a missing child', { ...valid, nodes: [{ mesh: 0, children: [4] }] }],
    ['a node pointing to a missing mesh', { ...valid, nodes: [{ mesh: 2 }] }],
    [
      'a missing mesh in another scene',
      { ...valid, scenes: [{ nodes: [0] }, { nodes: [1] }], nodes: [{ mesh: 0 }, { mesh: 2 }] },
    ],
    ['a mesh without primitives', { ...valid, meshes: [{ primitives: [] }] }],
    ['a primitive without positions', { ...valid, meshes: [{ primitives: [{ attributes: {} }] }] }],
    ['a missing accessor', { ...valid, meshes: [{ primitives: [{ attributes: { POSITION: 7 } }] }] }],
    ['a missing index accessor', { ...valid, meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 7 }] }] }],
  ])('refuses %s', (_, json) => {
    expect(glbHasNothingToDraw(json)).toBe(true);
  });

  it('walks a long chain of nodes and many nodes of one large mesh quickly', () => {
    const count = 100_000;
    const nodes = Array.from({ length: count }, (_, i) => ({ mesh: 0, children: i + 1 < count ? [i + 1] : [] }));
    const large = [{ primitives: Array.from({ length: 10_000 }, () => meshes[0]!.primitives[0]) }];
    const started = performance.now();
    expect(glbHasNothingToDraw({ ...valid, nodes, meshes: large })).toBe(false);
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

describe('detectFileType: areas CSV in another encoding (#721)', () => {
  /** "#ff0000;Šerv" as Windows-1250. */
  const cp1250 = Uint8Array.from([0x23, 0x66, 0x66, 0x30, 0x30, 0x30, 0x30, 0x3b, 0x8a, 0x65, 0x72, 0x76, 0x0a]);

  it('is a CSV with the encoding to fix, not an unknown file', () => {
    expect(detectFileType(cp1250, cp1250.length)).toEqual({
      type: 'csv',
      findings: [{ code: 'CSV_ENCODING', severity: 'error' }],
    });
  });

  it('other bytes that are not text stay unknown', () => {
    for (const head of [Uint8Array.from([0x8a, 0x65, 0x0a]), Uint8Array.from([...cp1250, 0])])
      expect(detectFileType(head, head.length).type).toBeNull();
  });
});
