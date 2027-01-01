import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { MAX_CSV_BYTES, SNIFF_BYTES } from '@mish/model-files';
import { checkContent } from '../../../src/modules/models/file-checks';
import { makePng } from '../chapters/images/images.fixture';

// The checks of an upload's content, by type, over a file in memory: the verdict and what of the file was read.

function glbHeader(size: number): Buffer {
  const b = Buffer.alloc(20);
  b.write('glTF', 0, 'latin1');
  b.writeUInt32LE(2, 4);
  b.writeUInt32LE(size, 8);
  return b;
}
function gltf(json: Record<string, unknown>): Buffer {
  const text = JSON.stringify(json);
  const chunk = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4, ' '));
  const b = Buffer.concat([glbHeader(20 + chunk.length), chunk]);
  b.writeUInt32LE(chunk.length, 12);
  b.writeUInt32LE(0x4e4f534a, 16);
  return b;
}
const drawable = {
  asset: { version: '2.0' },
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [{ componentType: 5126, count: 3, type: 'VEC3' }],
};
const draco = { ...drawable, extensionsUsed: ['KHR_draco_mesh_compression'] };
const csv = (text: string) => Buffer.from(text, 'latin1');

async function check(content: Buffer) {
  const reads: string[] = [];
  const result = await checkContent({
    fileName: 'f',
    size: content.length,
    head: content.subarray(0, SNIFF_BYTES),
    readAll: async () => (reads.push('all'), content),
    readHead: async (bytes) => (reads.push('head'), content.subarray(0, bytes)),
    open: () => (reads.push('open'), Readable.from([content])),
    signal: new AbortController().signal,
    glbNotChecked: () => reads.push('not-checked'),
  });
  const verdict = result.ok
    ? result.value
    : [result.error.code, ...('errors' in result.error ? (result.error.errors ?? []).map((e) => e.code) : [])].join(
        ' ',
      );
  return [verdict, reads] as const;
}

describe('checkContent', () => {
  it.each<[string, Buffer, string, string[]]>([
    ['an unknown type', Buffer.from('no model at all'), 'FILE_TYPE_MISMATCH FILE_TYPE_UNKNOWN', []],
    ['a CSV', csv('#AABBCC;Lalok\n'), 'csv', ['all']],
    ['a CSV in another encoding', csv('#ff0000;Kr\xe8ek\n'), 'FILE_TYPE_MISMATCH CSV_ENCODING', ['all']],
    [
      'a CSV whose encoding breaks past the head',
      csv(`${'#ff0000;A\n'.repeat(7000)}#00ff00;Kr\xe8ek\n`),
      'FILE_TYPE_MISMATCH CSV_ENCODING',
      ['all'],
    ],
    ['a CSV over its limit, not read whole', csv('#ff0000;A\n'.repeat(MAX_CSV_BYTES / 10 + 1)), 'FILE_TOO_LARGE', []],
    ['a drawable GLB', gltf(drawable), 'glb', []],
    ['a corrupted GLB', glbHeader(64), 'FILE_TYPE_MISMATCH FILE_CORRUPTED', []],
    ['a compressed GLB', gltf(draco), 'MODEL_COMPRESSION_UNSUPPORTED', []],
    ['a GLB with nothing to draw', gltf({ asset: { version: '2.0' } }), 'FILE_TYPE_MISMATCH GLB_NO_GEOMETRY', []],
    [
      'a GLB whose JSON goes past the head',
      gltf({ ...draco, extras: 'x'.repeat(SNIFF_BYTES) }),
      'MODEL_COMPRESSION_UNSUPPORTED',
      ['head'],
    ],
    [
      'a GLB with a JSON chunk over the read limit',
      gltf({ ...draco, extras: 'x'.repeat(4 * 1024 * 1024) }),
      'glb',
      ['not-checked'],
    ],
    ['an OBJ', Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'), 'obj', ['open']],
    ['a sound PNG', makePng(), 'png', ['open', 'open']],
    ['a cut PNG', makePng().subarray(0, 40), 'IMAGE_INVALID IMAGE_BROKEN', ['open']],
    ['a cut JPEG', Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8]), 'IMAGE_INVALID IMAGE_BROKEN', ['open']],
  ])('%s', async (_, content, verdict, reads) => {
    expect(await check(content)).toEqual([verdict, reads]);
  });

  it('a refused OBJ: a path in mtllib', async () => {
    const [verdict] = await check(Buffer.from('mtllib ../x.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'));
    expect(verdict).toMatch(/^FILE_TYPE_MISMATCH /);
  });
});
