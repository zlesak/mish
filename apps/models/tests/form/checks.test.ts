import { deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_FILE_BYTES } from '@mish/model-files';
import { MAX_GLB_JSON_BYTES } from '@mish/model-files';
import {
  checkPickedFile,
  glbContent,
  IMAGE_TIMEOUT_MS,
  imageDimensions,
  LARGE_TEXTURE_PX,
  type PickedFile,
} from '../../src/form/checks';

const file = (name: string, parts: BlobPart[]): PickedFile => {
  const blob = new Blob(parts);
  return { name, size: blob.size, slice: (start, end) => blob.slice(start, end) };
};

/** JPEG: SOI, an APP0 segment, SOF0 with height × width, a scan and the end marker. */
function jpeg(width: number, height: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12,
    0xff, 0xd9,
  ]); // prettier-ignore
}

/** A grey PNG of width × height: signature, IHDR, its data and IEND. */
function png(width: number, height: number): Uint8Array<ArrayBuffer> {
  const chunk = (type: string, data: Uint8Array) => {
    const bytes = new Uint8Array(12 + data.length);
    new DataView(bytes.buffer).setUint32(0, data.length);
    bytes.set(new TextEncoder().encode(type), 4);
    bytes.set(data, 8);
    return bytes;
  };
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  const data = new Uint8Array(deflateSync(new Uint8Array(height * (width + 1))));
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', header),
    ...chunk('IDAT', data),
    ...chunk('IEND', new Uint8Array()),
  ]); // prettier-ignore
}

/** The JSON of a GLB with one mesh to draw. */
const DRAWABLE = {
  asset: { version: '2.0' },
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [{ componentType: 5126, count: 3, type: 'VEC3' }],
};

/** A minimal GLB 2.0 with a JSON chunk (padded to 4 bytes) and nothing else. */
function glb(json: object): Uint8Array<ArrayBuffer> {
  let text = JSON.stringify(json);
  while (text.length % 4) text += ' ';
  const body = new TextEncoder().encode(text);
  const bytes = new Uint8Array(20 + body.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true); // glTF
  view.setUint32(4, 2, true);
  view.setUint32(8, bytes.length, true);
  view.setUint32(12, body.length, true);
  view.setUint32(16, 0x4e4f534a, true); // JSON
  bytes.set(body, 20);
  return bytes;
}

const pdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const obj = 'o femur\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nf 1/1 2/2 3/3\n';
const codes = (findings: readonly { code: string }[]) => findings.map((f) => f.code);

describe('checks right after a file is dropped (#44, #43)', () => {
  it('type by content: a .jpg that is a PDF is refused', async () => {
    const result = await checkPickedFile(file('femur.jpg', [pdf]));
    expect(result.type).toBeNull();
    expect(codes(result.errors)).toEqual(['FILE_TYPE_UNKNOWN']);
  });

  it('type by content: a PNG named .jpg is refused with the type it really is', async () => {
    const result = await checkPickedFile(file('femur.jpg', [png(64, 64)]));
    expect(result.type).toBe('png');
    expect(result.errors).toEqual([{ code: 'FILE_EXTENSION_MISMATCH', severity: 'error', params: { actual: 'PNG' } }]);
  });

  it('type by content: a real JPEG, OBJ, CSV and GLB pass whatever their case of extension', async () => {
    expect((await checkPickedFile(file('a.JPG', [jpeg(512, 256)]))).errors).toEqual([]);
    expect((await checkPickedFile(file('femur.obj', [obj]))).errors).toEqual([]);
    expect((await checkPickedFile(file('oblasti.csv', ['#ff0000;Hlavice\n']))).errors).toEqual([]);
    expect((await checkPickedFile(file('femur.glb', [glb(DRAWABLE)]))).errors).toEqual([]);
  });

  it('a file without a known extension is judged by its content only', async () => {
    expect((await checkPickedFile(file('femur', [obj]))).type).toBe('obj');
  });

  it('size: over 150 MB is refused before anything is read, with the size and the limit', async () => {
    const huge: PickedFile = {
      name: 'pelvis.obj',
      size: MAX_FILE_BYTES + 1,
      slice: () => {
        throw new Error('must not be read');
      },
    };
    expect((await checkPickedFile(huge)).errors).toEqual([
      { code: 'FILE_TOO_LARGE', severity: 'error', params: { sizeMb: 151, maxMb: 150 } },
    ]);
  });

  it('size: exactly 150 MB is not refused for its size', async () => {
    const edge: PickedFile = { name: 'a.obj', size: MAX_FILE_BYTES, slice: () => new Blob([obj]) };
    expect(codes((await checkPickedFile(edge)).errors)).not.toContain('FILE_TOO_LARGE');
  });

  it('an empty file is refused', async () => {
    expect(codes((await checkPickedFile(file('prazdny.obj', []))).errors)).toEqual(['FILE_EMPTY']);
  });

  it('an OBJ without geometry is damaged; without texture coordinates it is a warning', async () => {
    expect(codes((await checkPickedFile(file('a.obj', ['o nic\nvt 0 0\n']))).errors)).toEqual(['FILE_CORRUPTED']);
    const noVt = await checkPickedFile(file('tibia.obj', ['v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n']));
    expect(noVt.errors).toEqual([]);
    expect(codes(noVt.warnings)).toEqual(['OBJ_WITHOUT_TEXTURE_COORDS']);
  });

  it('an OBJ naming a file by path is refused (#44)', async () => {
    const result = await checkPickedFile(file('a.obj', [`mtllib ../secret.mtl\n${obj}`]));
    expect(result.errors).toEqual([{ code: 'OBJ_EXTERNAL_REFERENCE', severity: 'error', params: { line: 1 } }]);
  });

  it('CSV errors name every bad line, grouped by what is wrong (FILE-010)', async () => {
    const csv = ['#ff0000;Hlavice', 'ff0000;Krček', '#00ff00;', '#0000ff;Tělo;navíc', '', '#12345;Trochanter'].join(
      '\n',
    );
    const result = await checkPickedFile(file('oblasti.csv', [csv]));
    expect(result.errors).toEqual([
      { code: 'CSV_COLOR_FORMAT', severity: 'error', params: { lines: '2, 6', count: 2 } },
      { code: 'CSV_NAME_EMPTY', severity: 'error', params: { lines: '3', count: 1 } },
      { code: 'CSV_ROW_FORMAT', severity: 'error', params: { lines: '4', count: 1 } },
    ]);
  });

  it('a colour of several areas keeps the file out, one finding per colour (MOD-043)', async () => {
    const csv = '#ff0000;Hlavice\n#00ff00;Krček\n#FF0000;Tělo\n#00ff00;Hrana\n#00ff00;Hrbol\n';
    const result = await checkPickedFile(file('oblasti.csv', [csv]));
    expect(result.errors).toEqual([
      { code: 'CSV_COLOR_DUPLICATE', severity: 'error', params: { color: '#ff0000', names: 'Hlavice; Tělo' } },
      { code: 'CSV_COLOR_DUPLICATE', severity: 'error', params: { color: '#00ff00', names: 'Krček; Hrana; Hrbol' } },
    ]);
  });

  it('long names are cut and further colours are said, not dropped silently (MOD-043)', async () => {
    const csv = Array.from({ length: 22 }, (_, i) => `#0000${String(i % 11).padStart(2, '0')};${i}${'a'.repeat(200)}`);
    const { errors } = await checkPickedFile(file('oblasti.csv', [csv.join('\n')]));
    expect(errors).toHaveLength(11);
    expect(errors[0]!.params!['names']).toBe(`0${'a'.repeat(79)}…; 11${'a'.repeat(78)}…`);
    expect(errors[10]).toEqual({ code: 'CSV_COLOR_DUPLICATE_MORE', severity: 'error' });
  });

  it('the whole CSV is decoded strictly like on the server: a windows-1250 byte past 64 KiB is refused (MINOR 4)', async () => {
    const rows = Array.from({ length: 4000 }, (_, i) => `#${i.toString(16).padStart(6, '0')};Oblast ${i}`).join('\n');
    const late = new Uint8Array([0x0a, 0x23, 0x66, 0x66, 0x66, 0x66, 0x66, 0x66, 0x3b, 0x9a, 0x65, 0x72, 0x76]); // "#ffffff;Šerv" in cp1250
    const result = await checkPickedFile(file('oblasti.csv', [rows, late]));
    expect(result.errors).toEqual([{ code: 'CSV_ENCODING', severity: 'error' }]);
  });

  it('a GLB with nothing to draw is refused (#721)', async () => {
    const result = await checkPickedFile(file('femur.glb', [glb({ ...DRAWABLE, meshes: [] })]));
    expect(result.errors).toEqual([{ code: 'GLB_NO_GEOMETRY', severity: 'error' }]);
  });

  it('a CSV in Windows-1250 names the encoding, not an unknown file (#721)', async () => {
    const bytes = new Uint8Array([0x23, 0x66, 0x66, 0x30, 0x30, 0x30, 0x30, 0x3b, 0x8a, 0x65, 0x72, 0x76]);
    const result = await checkPickedFile(file('oblasti.csv', [bytes]));
    expect(result.errors).toEqual([{ code: 'CSV_ENCODING', severity: 'error' }]);
  });

  it('a JPEG header followed by garbage is a broken picture without asking a decoder (#721)', async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array<number>(60).fill(3)]);
    const result = await checkPickedFile(file('femur.jpg', [bytes]));
    expect(codes(result.errors)).toEqual(['IMAGE_BROKEN']);
  });

  it('a valid CSV reports its areas; a row without a name is refused', async () => {
    expect((await checkPickedFile(file('a.csv', ['#ff0000;Hlavice\r\n#00ff00;Krček\r\n']))).areas).toBe(2);
    // #43: two colours the viewer cannot tell apart are a warning right at the drop (the file is still used).
    const similar = await checkPickedFile(file('a.csv', ['#ff0000;Hlavice\n#f80000;Krček\n']));
    expect(similar.errors).toEqual([]);
    expect(codes(similar.warnings)).toEqual(['AREA_COLORS_SIMILAR']);
    // A text that is a CSV row by its first line, but only that one line and it is broken, is a row error.
    expect(codes((await checkPickedFile(file('a.csv', ['#ff0000;']))).errors)).toEqual(['CSV_NAME_EMPTY']);
  });

  it('texture resolution over 8192 px is a warning (slow on phones), the size is read from the header', async () => {
    const big = await checkPickedFile(file('femur_16k.jpg', [jpeg(LARGE_TEXTURE_PX * 2, LARGE_TEXTURE_PX * 2)]));
    expect(big.errors).toEqual([]);
    expect(big.warnings).toEqual([
      { code: 'TEXTURE_LARGE', severity: 'warning', params: { width: 16384, height: 16384 } },
    ]);
    expect((await checkPickedFile(file('a.png', [png(8192, 4096)]))).warnings).toEqual([]);
  });

  it('a GLB with its own textures is told apart (conflict with a dropped .jpg)', async () => {
    const own = file('femur.glb', [glb({ ...DRAWABLE, images: [{ uri: 'x' }] })]);
    expect((await checkPickedFile(own)).embeddedTextures).toBe(1);
    expect((await glbContent(file('b.glb', [glb({ asset: { version: '2.0' } })]))).images).toBe(0);
  });

  it('#605: a GLB the viewer cannot show is refused before the upload, naming the compression', async () => {
    const draco = 'KHR_draco_mesh_compression';
    const result = await checkPickedFile(file('femur.glb', [glb({ extensionsRequired: [draco] })]));
    expect(result.errors).toEqual([
      { code: 'GLB_COMPRESSION_UNSUPPORTED', severity: 'error', params: { compression: 'DRACO' } },
    ]);
    // A JSON chunk over the limit is not read, so the file is left to the server and the viewer.
    const long = glb({ extensionsRequired: [draco], extras: 'x'.repeat(MAX_GLB_JSON_BYTES) });
    expect((await checkPickedFile(file('femur.glb', [long]))).errors).toEqual([]);
    const meshopt = glb({ ...DRAWABLE, extensionsRequired: ['EXT_meshopt_compression', 'KHR_mesh_quantization'] });
    expect((await checkPickedFile(file('femur.glb', [meshopt]))).errors).toEqual([]);
  });

  it('image headers: PNG IHDR and JPEG SOF', () => {
    expect(imageDimensions(png(300, 200), 'png')).toEqual({ width: 300, height: 200 });
    expect(imageDimensions(jpeg(300, 200), 'jpeg')).toEqual({ width: 300, height: 200 });
  });
});

describe('a picture the browser cannot decode', () => {
  const close = vi.fn();
  const decode = vi.fn(async (_blob: Blob) => ({ close }) as unknown as ImageBitmap);
  /** What an <img> does with the file it is given. */
  let draws: 'load' | 'error' | 'never' = 'error';
  const revoke = vi.fn();
  class FakeImage {
    onload?: () => void;
    onerror?: () => void;
    set src(_url: string) {
      if (draws !== 'never') queueMicrotask(() => (draws === 'load' ? this.onload : this.onerror)?.());
    }
  }
  beforeEach(() => {
    draws = 'error';
    vi.stubGlobal('createImageBitmap', decode);
    vi.stubGlobal('Image', FakeImage);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test/picture');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    decode.mockClear();
    close.mockClear();
    revoke.mockClear();
  });

  it('passes when an <img> draws it, and the address is released', async () => {
    draws = 'load';
    decode.mockRejectedValueOnce(new DOMException('broken', 'InvalidStateError'));
    expect((await checkPickedFile(file('femur.jpg', [jpeg(64, 64)]))).errors).toEqual([]);
    expect(revoke).toHaveBeenCalledWith('blob:test/picture');
  });

  it('is not refused when the <img> never answers', async () => {
    draws = 'never';
    vi.useFakeTimers();
    decode.mockRejectedValueOnce(new DOMException('broken', 'InvalidStateError'));
    const result = checkPickedFile(file('femur.jpg', [jpeg(64, 64)]));
    await vi.advanceTimersByTimeAsync(IMAGE_TIMEOUT_MS);
    expect((await result).errors).toEqual([]);
    expect(revoke).toHaveBeenCalledWith('blob:test/picture');
  });

  it('is reported at the file, whatever its header says', async () => {
    decode.mockRejectedValueOnce(new DOMException('broken', 'InvalidStateError'));
    const result = await checkPickedFile(file('femur.png', [png(64, 64)]));
    expect(codes(result.errors)).toEqual(['IMAGE_BROKEN']);
    decode.mockRejectedValueOnce(new DOMException('broken', 'InvalidStateError'));
    expect(codes((await checkPickedFile(file('femur.jpg', [jpeg(64, 64)]))).errors)).toEqual(['IMAGE_BROKEN']);
  });

  it('a PNG the decoder refuses is broken, though an <img> would load it', async () => {
    draws = 'load';
    decode.mockRejectedValueOnce(new DOMException('broken', 'InvalidStateError'));
    expect(codes((await checkPickedFile(file('femur.png', [png(64, 64)]))).errors)).toEqual(['IMAGE_BROKEN']);
  });

  it('a PNG that the check of the file itself finds broken is not left to the decoder', async () => {
    const whole = png(64, 64);
    // Cut inside the data: the case of the decoder that takes it (WebKit). png.test.ts has the other cases.
    expect(codes((await checkPickedFile(file('femur.png', [whole.slice(0, 45)]))).errors)).toEqual(['IMAGE_BROKEN']);
    expect(decode).not.toHaveBeenCalled();
  });

  it('a sound picture passes and its bitmap is released', async () => {
    expect((await checkPickedFile(file('femur.png', [png(64, 64)]))).errors).toEqual([]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('a picture over the decoding bound is not decoded', async () => {
    const result = await checkPickedFile(file('big.png', [png(LARGE_TEXTURE_PX + 1, 64)]));
    expect(codes(result.warnings)).toEqual(['TEXTURE_LARGE']);
    expect(decode).not.toHaveBeenCalled();
  });
});
