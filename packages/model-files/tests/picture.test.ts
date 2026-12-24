import { describe, expect, it } from 'vitest';
import { jpegBroken, PngInspector, PNG_MAX_CHUNKS } from '../src/index.js';

const bytes = (...parts: (number[] | Uint8Array)[]) => new Uint8Array(parts.flatMap((p) => [...p]));
const segment = (marker: number, data: number[]) => [0xff, marker, 0, data.length + 2, ...data];
const SOI = [0xff, 0xd8];
const APP0 = segment(0xe0, [0, 0]);
const SOF = segment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
const SOS = segment(0xda, [1, 1, 0, 0, 0x3f, 0]);
const DATA = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xff];
const EOI = [0xff, 0xd9];

/** In one piece and byte by byte: a marker may be cut anywhere. */
const both = (picture: Uint8Array) => {
  const whole = jpegBroken([picture]);
  expect(jpegBroken([...picture].map((b) => Uint8Array.of(b)))).toBe(whole);
  return whole;
};

describe('jpegBroken (#721)', () => {
  it.each([
    ['a baseline picture', bytes(SOI, APP0, SOF, SOS, DATA, EOI)],
    ['several scans and tables between them', bytes(SOI, SOF, SOS, DATA, segment(0xc4, [1, 2]), SOS, DATA, EOI)],
    ['bytes after the end', bytes(SOI, SOF, SOS, DATA, EOI, [1, 2, 3])],
    ['a few stray bytes between segments, which decoders skip', bytes(SOI, APP0, [0, 0], SOF, SOS, DATA, EOI)],
    ['fill bytes before a marker', bytes(SOI, [0xff, 0xff], SOF, SOS, DATA, [0xff], EOI)],
    ['an end marker inside a segment before the frame', bytes(SOI, segment(0xe1, EOI), SOF, SOS, DATA, EOI)],
  ])('takes %s', (_, picture) => {
    expect(both(picture)).toBe(false);
  });

  it.each([
    ['only a header', bytes(SOI, APP0)],
    ['a header followed by garbage', bytes(SOI, [0xff, 0xe0], new Array<number>(60).fill(3))],
    ['a header followed by zeros', bytes(SOI, APP0, new Array<number>(200).fill(0))],
    ['no scan', bytes(SOI, SOF, EOI)],
    ['no frame', bytes(SOI, SOS, DATA, EOI)],
    ['a file cut in the scan', bytes(SOI, SOF, SOS, DATA)],
    ['a file cut inside a segment', bytes(SOI, SOF, SOS.slice(0, 5))],
    ['a length below two', bytes(SOI, [0xff, 0xe0, 0, 1], SOF, SOS, DATA, EOI)],
    ['not a JPEG', bytes([1, 2, 3, 4])],
  ])('refuses %s', (_, picture) => {
    expect(both(picture)).toBe(true);
  });
});

const repeated = (part: Uint8Array, times: number) => {
  const out = new Uint8Array(part.length * times);
  for (let i = 0; i < times; i++) out.set(part, i * part.length);
  return out;
};

describe('JpegInspector: what counts as stray bytes (#721)', () => {
  const long = (byte: number) => new Array<number>(70_000).fill(byte);

  it('the data after a restart marker belongs to the scan, however long it is', () => {
    expect(jpegBroken([bytes(SOI, SOF, SOS, [0x12, 0xff, 0xd0], long(0x34), EOI)])).toBe(false);
    expect(jpegBroken([bytes(SOI, SOF, SOS, [0x12, 0xff, 0xd7], long(0x34), EOI)])).toBe(false);
  });

  it('takes 64 KiB of stray bytes between segments and refuses more', () => {
    const stray = (count: number) => bytes(SOI, new Array<number>(count).fill(0), SOF, SOS, DATA, EOI);
    expect(jpegBroken([stray(64 * 1024)])).toBe(false);
    expect(jpegBroken([stray(64 * 1024 + 1)])).toBe(true);
  });
});

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const chunk = (type: string, data: number[] = []) => {
  const out = new Uint8Array(12 + data.length);
  new DataView(out.buffer).setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  return out;
};
/** 2 × 3, 8-bit grey: 3 rows of 1 + 2 bytes. */
const IHDR = chunk('IHDR', [0, 0, 0, 2, 0, 0, 0, 3, 8, 0, 0, 0, 0]);
const png = (...parts: Uint8Array[]) => bytes(SIGNATURE, ...parts);

const inspect = (picture: Uint8Array, step = picture.length) => {
  const inspector = new PngInspector();
  const data: number[] = [];
  for (let at = 0; at < picture.length; at += step)
    inspector.feed(picture.subarray(at, at + step), (piece, offset) => {
      expect([...piece]).toEqual([...picture.subarray(offset, offset + piece.length)]);
      data.push(...piece);
    });
  return { result: inspector.result(), data };
};

describe('PngInspector (#721)', () => {
  const sound = png(IHDR, chunk('IDAT', [1, 2]), chunk('IDAT', [3]), chunk('IEND'));

  it.each([sound.length, 1, 7])('hands over the picture data and says how long it unpacks to (step %i)', (step) => {
    expect(inspect(sound, step)).toEqual({ result: { length: 9 }, data: [1, 2, 3] });
  });

  it.each([
    ['only the signature', png()],
    ['only the header', png(IHDR)],
    ['no picture data', png(IHDR, chunk('IEND'))],
    ['a file cut in half', sound.subarray(0, sound.length / 2)],
    ['a file without its end', png(IHDR, chunk('IDAT', [1]))],
  ])('refuses %s', (_, picture) => {
    expect(inspect(picture).result).toBe('broken');
  });

  it.each([
    ['an Apple picture', png(chunk('CgBI', [0, 0, 0, 0]), IHDR, chunk('IDAT', [1]), chunk('IEND'))],
    [
      'an unknown colour type',
      png(chunk('IHDR', [0, 0, 0, 2, 0, 0, 0, 3, 8, 9, 0, 0, 0]), chunk('IDAT', [1]), chunk('IEND')),
    ],
    ['more chunks than are walked', png(IHDR, repeated(chunk('teST'), PNG_MAX_CHUNKS))],
  ])('leaves %s unjudged', (_, picture) => {
    expect(inspect(picture).result).toBe('unchecked');
  });
});
