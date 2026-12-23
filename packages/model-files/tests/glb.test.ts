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

  it('parseGlbJson gives null for a broken chunk', () => {
    expect(parseGlbJson(new TextEncoder().encode('{"a":'))).toBeNull();
  });
});
