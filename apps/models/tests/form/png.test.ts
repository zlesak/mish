// @vitest-environment node
// The browser's own DecompressionStream and Blob.stream, which jsdom's Blob lacks.
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pngBroken, PNG_MAX_CHUNKS, PNG_MAX_RAW_BYTES, rawLength, UNPACK_MS } from '../../src/form/png';

const bytes = (...parts: (Uint8Array | number[] | string)[]) =>
  Buffer.concat(parts.map((p) => Buffer.from(p as Uint8Array)));
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
// The check never reads a checksum.
const chunk = (type: string, data: Uint8Array = new Uint8Array()) => bytes(u32(data.length), type, data, u32(0));
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const header = (width: number, height: number, depth = 8, colour = 2, interlace = 0) =>
  chunk('IHDR', bytes(u32(width), u32(height), [depth, colour, 0, 0, interlace]));
const png = (...chunks: Uint8Array[]) => bytes(SIGNATURE, ...chunks, chunk('IEND'));
const file = (content: Uint8Array) => {
  const blob = new Blob([content as Uint8Array<ArrayBuffer>]);
  return { name: 'x.png', size: blob.size, slice: (a?: number, b?: number) => blob.slice(a, b) };
};
const broken = (content: Uint8Array) => pngBroken(file(content));

/** The unpacked length of a 5 × 3 picture, counted pixel by pixel. */
function length(depth: number, channels: number, interlace: number) {
  const passes = interlace
    ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]
    : [[0, 0, 1, 1]]; // prettier-ignore
  let total = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const width = [0, 1, 2, 3, 4].filter((x) => x >= x0! && (x - x0!) % dx! === 0).length;
    const rows = [0, 1, 2].filter((y) => y >= y0! && (y - y0!) % dy! === 0).length;
    if (width > 0) total += rows * (1 + Math.ceil((width * depth * channels) / 8));
  }
  return total;
}
const KINDS = [
  ...[1, 2, 4, 8, 16].map((depth) => [depth, 0, 1] as const),
  ...[1, 2, 4, 8].map((depth) => [depth, 3, 1] as const),
  ...([8, 16] as const).flatMap((d) => [[d, 2, 3] as const, [d, 4, 2] as const, [d, 6, 4] as const]),
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the picture data of a PNG', () => {
  it.each([0, 1])('has the length its header demands (interlace %i), at every depth and colour type', async (i) => {
    for (const [depth, colour, channels] of KINDS) {
      const n = length(depth, channels, i);
      const of = (size: number) => png(header(5, 3, depth, colour, i), chunk('IDAT', deflateSync(Buffer.alloc(size))));
      expect([depth, colour, await broken(of(n))]).toEqual([depth, colour, false]);
      expect([depth, colour, await broken(of(n - 1))]).toEqual([depth, colour, true]);
    }
  });

  const raw = deflateSync(Buffer.alloc(length(8, 3, 0)));
  const head = header(5, 3);

  it('may be split into many chunks', async () => {
    const parts = [...raw].map((byte) => chunk('IDAT', Uint8Array.of(byte)));
    expect(await broken(png(head, chunk('tEXt', Buffer.alloc(9)), ...parts))).toBe(false);
  });

  it('that cannot be unpacked is broken', async () => {
    expect(await broken(png(head, chunk('IDAT', Buffer.alloc(40, 0x5a))))).toBe(true);
    expect(await broken(png(head, chunk('IDAT', raw.subarray(0, raw.length - 6))))).toBe(true);
    expect(await broken(png(head, chunk('IDAT')))).toBe(true);
  });

  it('that the browser fails to read is not judged', async () => {
    const whole = file(png(head, chunk('IDAT', raw)));
    vi.spyOn(Blob.prototype, 'stream').mockReturnValue(
      new ReadableStream({ start: (c) => c.error(new DOMException('gone', 'NotReadableError')) }),
    );
    expect(await pngBroken(whole)).toBe(false);
  });

  it('that says more than the header asks for is drawn, so it passes', async () => {
    expect(await broken(png(head, chunk('IDAT', deflateSync(Buffer.alloc(5000)))))).toBe(false);
    expect(await broken(png(head, chunk('IDAT', bytes(raw, 'junk after the end'))))).toBe(false);
  });

  it('is not judged in the CgBI variant of Apple, which has no zlib header', async () => {
    expect(await broken(png(chunk('CgBI', Buffer.alloc(4)), head, chunk('IDAT', Buffer.alloc(9, 1))))).toBe(false);
  });

  it('is not unpacked beyond the memory bound or in a browser without the interface', async () => {
    const garbage = chunk('IDAT', Buffer.alloc(9, 1));
    expect(rawLength(8192, 8192, 16, 6, 0)).toBeLessThan(PNG_MAX_RAW_BYTES);
    expect(await broken(png(header(20_000, 20_000), garbage))).toBe(false);
    vi.stubGlobal('DecompressionStream', undefined);
    expect(await broken(png(head, garbage))).toBe(false);
    vi.unstubAllGlobals();
  });

  it('passes when unpacking takes too long', async () => {
    let clock = 0;
    let chunks = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    // Data that never reach their length, each piece after the whole time: only the time limit ends it in time.
    vi.stubGlobal(
      'DecompressionStream',
      class {
        readable = new ReadableStream<Uint8Array>({
          pull: (controller) => {
            clock += UNPACK_MS;
            if (++chunks > 100) controller.close();
            else controller.enqueue(new Uint8Array(0));
          },
        });
        writable = new WritableStream();
      },
    );
    expect(await broken(png(head, chunk('IDAT', raw)))).toBe(false);
    vi.unstubAllGlobals();
  });

  // Chromium: bytes after the end of the zlib data are an error, which drops what is still queued.
  it('passes when the error says that the data had ended', async () => {
    vi.stubGlobal(
      'DecompressionStream',
      class {
        readable = new ReadableStream({
          start: (controller) => controller.error(new TypeError('Junk found after end of compressed data.')),
        });
        writable = new WritableStream();
      },
    );
    expect(await broken(png(head, chunk('IDAT', raw)))).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe('the walk through the chunks', () => {
  it('refuses a cut file', async () => {
    const whole = png(header(5, 3), chunk('IDAT', deflateSync(Buffer.alloc(48))));
    expect(await broken(whole.subarray(0, whole.length - 12))).toBe(true);
    expect(await broken(whole.subarray(0, 40))).toBe(true);
    // The checksum of IEND is nobody's business, nor what follows it.
    expect(await broken(whole.subarray(0, whole.length - 4))).toBe(false);
    expect(await broken(bytes(whole, 'more'))).toBe(false);
  });

  it('stops after many chunks and lets the file pass', async () => {
    const empty = chunk('tEXt');
    const many = bytes(SIGNATURE, header(5, 3), Buffer.alloc(empty.length * (PNG_MAX_CHUNKS + 5), empty));
    expect(await broken(many)).toBe(false);
  }, 20_000);

  it('stops after its time and lets the file pass', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 5_000));
    expect(await broken(bytes(SIGNATURE, header(5, 3), Buffer.alloc(600_000)))).toBe(false);
  });
});
