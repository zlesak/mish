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

  // An index is a whole number from 0; anything else names nothing, whatever a list would give for it.
  const notIndexes: [string, unknown][] = [
    ['a list of one number', [0]],
    ['a text', '0'],
    ['a negative number', -1],
    ['a fraction', 0.5],
    ['the name of a property', '__proto__'],
    ['the length of a list', 'length'],
    ['nothing', null],
  ];
  const places: [string, (index: unknown) => object][] = [
    ['scene', (index) => ({ ...valid, scene: index })],
    ['node of a scene', (index) => ({ ...valid, scenes: [{ nodes: [index] }] })],
    ['child', (index) => ({ ...valid, nodes: [{ mesh: 0, children: [index] }] })],
    ['mesh', (index) => ({ ...valid, nodes: [{ mesh: index }] })],
    ['accessor', (index) => ({ ...valid, meshes: [{ primitives: [{ attributes: { POSITION: index } }] }] })],
    [
      'index accessor',
      (index) => ({ ...valid, meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: index }] }] }),
    ],
  ];
  it.each(places)('refuses a %s given by an index that is not a number', (place, json) => {
    for (const [what, index] of notIndexes) {
      // `scene: null` is read like a missing `scene`.
      if (place === 'scene' && index === null) continue;
      expect(glbHasNothingToDraw(json(index)), what).toBe(true);
    }
  });

  it('looks at each node, mesh and primitive once, however often it is named', () => {
    const looks = { node: 0, mesh: 0, primitive: 0 };
    const counted = <T extends object>(of: keyof typeof looks, key: string, value: T) =>
      Object.defineProperty({}, key, { enumerable: true, get: () => (looks[of]++, value) });
    const count = 1000;
    const all = Array.from({ length: count }, (_, i) => i);
    const primitive = counted('primitive', 'attributes', { POSITION: 0 });
    const mesh = counted(
      'mesh',
      'primitives',
      Array.from({ length: count }, () => primitive),
    );
    const node = () => Object.defineProperties(counted('node', 'children', all), { mesh: { get: () => 0 } });
    const json = { ...valid, scenes: [{ nodes: all }, { nodes: all }], nodes: all.map(node), meshes: [mesh] };
    expect(glbHasNothingToDraw(json)).toBe(false);
    expect(looks).toEqual({ node: count, mesh: 1, primitive: count });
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
