import { describe, expect, it } from 'vitest';
import { glbJsonLength, parseGlbJson, refusedGlbCompression } from '../src/index.js';

const header = (length: number, type = 0x4e4f534a) => {
  const head = new Uint8Array(20);
  new DataView(head.buffer).setUint32(12, length, true);
  new DataView(head.buffer).setUint32(16, type, true);
  return head;
};
const DRACO = 'KHR_draco_mesh_compression';
const KTX2 = 'KHR_texture_basisu';

describe('glbJsonLength (#605)', () => {
  it('gives the declared length while the chunk lies in the file', () => {
    expect(glbJsonLength(header(100), 120)).toBe(100);
  });

  it.each([
    ['a header cut short', header(100).subarray(0, 19), 19],
    ['another first chunk', header(100, 0x004e4942), 120],
    ['an empty chunk', header(0), 20],
    ['a chunk beyond the file', header(101), 120],
  ])('gives null for %s', (_, head, size) => {
    expect(glbJsonLength(head, size)).toBeNull();
  });
});

describe('refusedGlbCompression (#605)', () => {
  it.each([
    [{ extensionsRequired: [DRACO] }, 'DRACO'],
    [{ extensionsUsed: [DRACO] }, 'DRACO'],
    [{ extensionsRequired: [KTX2] }, 'KTX2'],
    [{ extensionsUsed: [DRACO], extensionsRequired: [KTX2] }, 'DRACO_AND_KTX2'],
    [{ extensionsUsed: [KTX2] }, null],
    [{ extensionsRequired: ['VENDOR_magic', 'KHR_materials_variants'] }, null],
    [{ extensionsRequired: DRACO, extensionsUsed: [1, null] }, null],
    [null, null],
  ])('%j gives %s', (json, expected) => {
    expect(refusedGlbCompression(json)).toBe(expected);
  });

  /** A file with an optional KTX2 texture (`textures[0]`), used by a material unless said otherwise. */
  const ktx2 = (texture: Record<string, unknown>, materials?: unknown[]) => ({
    extensionsUsed: [KTX2],
    images: [{ mimeType: 'image/ktx2' }, { mimeType: 'image/png' }],
    textures: [{ extensions: { [KTX2]: { source: 0 } }, ...texture }],
    materials: materials ?? [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
  });

  it.each([
    ['no source', ktx2({})],
    ['a source beyond the images', ktx2({ source: 2 })],
    ['a source that is no index', ktx2({ source: -1 })],
    ['no source, used by a material extension', ktx2({}, [{ extensions: { X: { sheenColorTexture: { index: 0 } } } }])],
  ])('refuses an optional KTX2 texture with %s', (_, json) => {
    expect(refusedGlbCompression(json)).toBe('KTX2');
  });

  it.each([
    ['a plain source', ktx2({ source: 1 })],
    ['a WebP image instead', ktx2({ extensions: { [KTX2]: { source: 0 }, EXT_texture_webp: { source: 1 } } })],
    ['an AVIF image instead', ktx2({ extensions: { [KTX2]: { source: 0 }, EXT_texture_avif: { source: 1 } } })],
    ['no material using the texture', ktx2({}, [{}])],
    ['a KTX2 image no texture uses', { extensionsUsed: [KTX2], images: [{ mimeType: 'image/ktx2' }] }],
    ['lists that are no lists', { textures: 'x', materials: [null, 1], images: {} }],
  ])('lets a file with %s pass', (_, json) => {
    expect(refusedGlbCompression(json)).toBeNull();
  });

  it('counts Draco and an unusable KTX2 texture together', () => {
    const json = { ...ktx2({}), extensionsUsed: [DRACO, KTX2] };
    expect(refusedGlbCompression(json)).toBe('DRACO_AND_KTX2');
  });

  it('parseGlbJson gives null for a broken chunk', () => {
    expect(parseGlbJson(new TextEncoder().encode('{"a":'))).toBeNull();
  });
});
