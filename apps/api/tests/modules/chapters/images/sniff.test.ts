import jpegJs from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { ciMs, threadCpuMs } from '@mish/service-kit/testing';
import {
  EICAR,
  exifApp1,
  GPS_MARKER,
  jpegSegment,
  makeGif,
  makeJpeg,
  makePng,
  makeWebp,
  pngChunk,
  exifOrientationApp1,
  exifTiff,
} from './images.fixture';
import { prepareImage } from '../../../../src/modules/chapters/images/image-store';
import { MAX_IMAGE_DIMENSION, sniffImage } from '../../../../src/shared/sniff-image';
import { exifOrientation, MalformedImageError, stripMetadata } from '../../../../src/shared/strip-metadata';

// FILE-023…025 without Mongo: type by content, dimensions from the header before decoding, metadata removed.

describe('sniffImage', () => {
  it('FILE-023: the type comes from the magic bytes, not from a name or a declared type', () => {
    expect(sniffImage(makePng(4, 3))).toEqual({ ok: true, type: 'image/png', width: 4, height: 3 });
    expect(sniffImage(makeJpeg(16, 8))).toEqual({ ok: true, type: 'image/jpeg', width: 16, height: 8 });
    expect(sniffImage(makeWebp(5, 7))).toEqual({ ok: true, type: 'image/webp', width: 5, height: 7 });
    // GIF only where the caller allows it (import); an upload refuses it.
    expect(sniffImage(makeGif(2, 3))).toMatchObject({ ok: false, code: 'IMAGE_INVALID' });
    expect(sniffImage(makeGif(2, 3), { allowGif: true })).toEqual({ ok: true, type: 'image/gif', width: 2, height: 3 });
    for (const other of [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      Buffer.from(EICAR),
      Buffer.from('%PDF-1.7'),
      Buffer.from('BM\0\0\0\0'),
      Buffer.alloc(0),
    ])
      expect(sniffImage(other)).toMatchObject({ ok: false, code: 'IMAGE_INVALID' });
  });

  it('FILE-023: a broken header of a known type is IMAGE_INVALID (truncated, wrong first chunk, no frame)', () => {
    expect(sniffImage(makePng().subarray(0, 20))).toMatchObject({ code: 'IMAGE_INVALID' });
    const noIhdr = Buffer.from(makePng());
    noIhdr.write('IDAT', 12, 'latin1');
    expect(sniffImage(noIhdr)).toMatchObject({ code: 'IMAGE_INVALID', reason: 'png-ihdr' });
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toMatchObject({ code: 'IMAGE_INVALID' });
    expect(sniffImage(makePng(4, 3, { declared: [0, 3] }))).toMatchObject({ code: 'IMAGE_INVALID' });
    // A segment length pointing past the end does not loop or read outside the buffer.
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0]))).toMatchObject({ code: 'IMAGE_INVALID' });
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x01]))).toMatchObject({ code: 'IMAGE_INVALID' });
  });

  it('FILE-024: 60000 × 60000 declared in a tiny PNG is refused from the header, without decoding, fast', () => {
    const bomb = makePng(4, 3, { declared: [60000, 60000] });
    // CPU time of this thread, not wall-clock (#497): the wait for a core on a loaded runner does not count.
    const started = threadCpuMs();
    expect(sniffImage(bomb)).toEqual({ ok: false, code: 'IMAGE_TOO_LARGE', width: 60000, height: 60000 });
    expect(sniffImage(makeJpeg(8, 8, { declared: [9000, 10] }))).toMatchObject({ code: 'IMAGE_TOO_LARGE' });
    expect(sniffImage(makeWebp(MAX_IMAGE_DIMENSION + 1, 1))).toMatchObject({ code: 'IMAGE_TOO_LARGE' });
    expect(threadCpuMs() - started).toBeLessThan(ciMs(1000));
  });

  it('FILE-024: exactly 8192 × 8192 is accepted (bound included)', () => {
    expect(sniffImage(makePng(4, 3, { declared: [8192, 8192] }))).toMatchObject({ ok: true, width: 8192 });
  });

  it('a 5 MB JPEG of tiny segments before its frame is walked in linear time', () => {
    const segments = Array.from({ length: 5_000_000 / 4 }, () => jpegSegment(0xfe, Buffer.alloc(0)));
    const hostile = Buffer.concat([Buffer.from([0xff, 0xd8]), ...segments]);
    const started = threadCpuMs(); // CPU time, not wall-clock (#497)
    expect(sniffImage(hostile)).toMatchObject({ ok: false, code: 'IMAGE_INVALID' });
    expect(threadCpuMs() - started).toBeLessThan(ciMs(1000));
  });
});

describe('stripMetadata', () => {
  it('FILE-025: a JPEG with GPS in APP1 is stored without APP1; the image data is unchanged', () => {
    const plain = makeJpeg(8, 8);
    const withGps = makeJpeg(8, 8, { insert: [exifApp1(), jpegSegment(0xfe, Buffer.from('comment'))] });
    expect(withGps.includes(GPS_MARKER)).toBe(true);
    const clean = stripMetadata('image/jpeg', withGps);
    expect(clean.includes(GPS_MARKER)).toBe(false);
    expect(clean.indexOf(Buffer.from([0xff, 0xe1]))).toBe(-1);
    expect(clean.equals(plain)).toBe(true);
    expect(Buffer.from(jpegJs.decode(clean).data).equals(Buffer.from(jpegJs.decode(plain).data))).toBe(true);
  });

  it('FILE-025: keeps the ICC profile (APP2) and Adobe (APP14), drops other APPn (XMP in APP1, APP13)', () => {
    const icc = jpegSegment(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01profile', 'latin1'));
    const adobe = jpegSegment(0xee, Buffer.from('Adobe\0d\0\0\0\0\x01', 'latin1'));
    const xmp = jpegSegment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS</x:xmpmeta>', 'latin1'));
    const iptc = jpegSegment(0xed, Buffer.from('Photoshop 3.0\0author', 'latin1'));
    const app2Other = jpegSegment(0xe2, Buffer.from('FPXR\0secret', 'latin1'));
    const clean = stripMetadata('image/jpeg', makeJpeg(8, 8, { insert: [icc, adobe, xmp, iptc, app2Other] }));
    expect(clean.includes(icc)).toBe(true);
    expect(clean.includes(adobe)).toBe(true);
    for (const gone of [xmp, iptc, app2Other]) expect(clean.includes(gone)).toBe(false);
  });

  it('FILE-025: metadata between the scans and anything after EOI (a polyglot payload) is removed', () => {
    const plain = makeJpeg(8, 8);
    const eoi = plain.length - 2;
    const hidden = Buffer.concat([plain.subarray(0, eoi), exifApp1(), plain.subarray(eoi), Buffer.from('<script>')]);
    const clean = stripMetadata('image/jpeg', hidden);
    expect(clean.equals(plain)).toBe(true);
  });

  it('FILE-025: PNG loses tEXt, eXIf and a trailer after IEND; the other chunks are byte for byte the same', () => {
    const plain = makePng(4, 3);
    const tagged = makePng(4, 3, {
      text: GPS_MARKER,
      exif: Buffer.from(GPS_MARKER),
      trailer: Buffer.from('PK\x03\x04'),
    });
    const clean = stripMetadata('image/png', tagged);
    expect(clean.includes(GPS_MARKER)).toBe(false);
    expect(clean.equals(plain)).toBe(true);
  });

  it('FILE-025: WebP loses EXIF and XMP chunks and their VP8X flags; the RIFF size is rewritten', () => {
    const plain = makeWebp(4, 3);
    const clean = stripMetadata('image/webp', makeWebp(4, 3, { exif: Buffer.from(GPS_MARKER), xmp: Buffer.from('x') }));
    expect(clean.includes(GPS_MARKER)).toBe(false);
    expect(clean.equals(plain)).toBe(true);
    expect(clean.readUInt32LE(4)).toBe(clean.length - 8);
    expect(sniffImage(clean)).toMatchObject({ ok: true, width: 4, height: 3 });
  });

  const riffChunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
  };
  const riff = (...chunks: Buffer[]) => {
    const head = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1');
    head.writeUInt32LE(4 + chunks.reduce((n, c) => n + c.length, 0), 4);
    return Buffer.concat([head, ...chunks]);
  };

  it('FILE-025: WebP keeps only the chunks that make the picture, also inside an animation frame', () => {
    const hidden = riffChunk('mETA', Buffer.from(GPS_MARKER));
    const header = Buffer.alloc(16, 1);
    const frame = (...more: Buffer[]) =>
      riffChunk(
        'ANMF',
        Buffer.concat([
          header,
          riffChunk('ALPH', Buffer.from('odd')),
          ...more,
          riffChunk('VP8 ', Buffer.from('pixels')),
          riffChunk('VP8L', Buffer.from('pixel')),
        ]),
      );
    const kept = ['VP8X', 'ICCP', 'ANIM'].map((type) => riffChunk(type, Buffer.alloc(10)));
    const clean = stripMetadata('image/webp', riff(...kept, hidden, frame(hidden), hidden));
    expect(clean.equals(riff(...kept, frame()))).toBe(true);
  });

  it('FILE-025: a last frame chunk without its padding byte is kept', () => {
    const data = Buffer.concat([Buffer.alloc(16), riffChunk('VP8L', Buffer.from('odd')).subarray(0, 11)]);
    const clean = stripMetadata('image/webp', riff(riffChunk('ANMF', data)));
    expect(clean.equals(riff(riffChunk('ANMF', Buffer.concat([data, Buffer.alloc(1)]))))).toBe(true);
  });

  it('a structure that does not parse throws instead of storing a half-cleaned file', () => {
    expect(() => stripMetadata('image/png', makePng().subarray(0, 40))).toThrow(MalformedImageError);
    expect(() => stripMetadata('image/jpeg', makeJpeg().subarray(0, 30))).toThrow(MalformedImageError);
    const badRiff = Buffer.from(makeWebp());
    badRiff.writeUInt32LE(0xffff, 4);
    expect(() => stripMetadata('image/webp', badRiff)).toThrow(MalformedImageError);
  });

  it('NIT-6: JPEG APP0 is kept only as the minimal JFIF header (a JFIF thumbnail or a JFXX segment is dropped)', () => {
    const plain = makeJpeg(8, 8);
    const app0 = plain.indexOf(Buffer.from([0xff, 0xe0]));
    const app0End = app0 + 2 + plain.readUInt16BE(app0 + 2);
    // JFIF with a 1×1 RGB thumbnail and bytes after it, then a JFXX extension segment.
    const jfif = Buffer.from(plain.subarray(app0 + 4, app0 + 4 + 14));
    jfif[12] = 1;
    jfif[13] = 1;
    const fat = jpegSegment(0xe0, Buffer.concat([jfif, Buffer.from(GPS_MARKER, 'latin1')]));
    const jfxx = jpegSegment(
      0xe0,
      Buffer.concat([Buffer.from('JFXX\0\x10', 'latin1'), Buffer.from(GPS_MARKER, 'latin1')]),
    );
    const tagged = Buffer.concat([plain.subarray(0, app0), fat, jfxx, plain.subarray(app0End)]);
    const clean = stripMetadata('image/jpeg', tagged);
    expect(clean.includes(GPS_MARKER)).toBe(false);
    expect(clean.indexOf(Buffer.from('JFXX', 'latin1'))).toBe(-1);
    // One APP0 of 16 bytes (length 16 = 2 + 14), thumbnail 0 × 0; the image decodes as before.
    const kept = clean.indexOf(Buffer.from([0xff, 0xe0]));
    expect(clean.readUInt16BE(kept + 2)).toBe(16);
    expect([clean[kept + 16], clean[kept + 17]]).toEqual([0, 0]);
    expect(Buffer.from(jpegJs.decode(clean).data).equals(Buffer.from(jpegJs.decode(plain).data))).toBe(true);
  });

  it('NIT-6: PNG keeps the critical chunks and known rendering ones; unknown ancillary chunks (C2PA caBX, private) go', () => {
    const phys = pngChunk('pHYs', Buffer.from([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1]));
    const extra = [phys, pngChunk('caBX', Buffer.from(GPS_MARKER)), pngChunk('prVt', Buffer.from(GPS_MARKER))];
    const clean = stripMetadata('image/png', makePng(4, 3, { extra }));
    expect(clean.includes(GPS_MARKER)).toBe(false);
    expect(clean.includes(phys)).toBe(true);
    expect(sniffImage(clean)).toMatchObject({ ok: true, width: 4, height: 3 });
  });

  it('MAJOR-4: JPEG Orientation survives as a minimal Exif block (only 0x0112); GPS and other tags go', () => {
    const tagged = makeJpeg(16, 8, { insert: [exifOrientationApp1(6)] });
    const clean = stripMetadata('image/jpeg', tagged);
    expect(clean.includes(GPS_MARKER)).toBe(false);
    expect(exifOrientation('image/jpeg', clean)).toBe(6);
    // Exactly one APP1 of 32 bytes of data: Exif header, TIFF header, IFD0 with one entry, no next IFD.
    const app1 = clean.indexOf(Buffer.from([0xff, 0xe1]));
    expect(clean.readUInt16BE(app1 + 2)).toBe(2 + 32);
    expect(clean.indexOf(Buffer.from([0xff, 0xe1]), app1 + 2)).toBe(-1);
    expect(Buffer.from(jpegJs.decode(clean).data).equals(Buffer.from(jpegJs.decode(makeJpeg(16, 8)).data))).toBe(true);
    // Orientation 1 (or none) needs nothing: no APP1 at all.
    expect(
      stripMetadata('image/jpeg', makeJpeg(16, 8, { insert: [exifOrientationApp1(1)] })).equals(makeJpeg(16, 8)),
    ).toBe(true);
  });

  it('MAJOR-4: PNG eXIf and WebP EXIF keep only the orientation too (WebP keeps its VP8X EXIF flag)', () => {
    const png = stripMetadata('image/png', makePng(4, 3, { exif: exifTiff(8) }));
    expect(png.includes(GPS_MARKER)).toBe(false);
    expect(exifOrientation('image/png', png)).toBe(8);
    const webp = stripMetadata('image/webp', makeWebp(4, 3, { exif: exifTiff(5) }));
    expect(webp.includes(GPS_MARKER)).toBe(false);
    expect(exifOrientation('image/webp', webp)).toBe(5);
    expect(webp[20]! & 0x08).toBe(0x08);
    expect(webp.readUInt32LE(4)).toBe(webp.length - 8);
  });

  it('MAJOR-4: a broken or hostile TIFF block gives orientation 1 and is dropped, never read out of bounds', () => {
    const broken = exifTiff(6);
    broken.writeUInt32LE(0xfffffff0, 4); // IFD0 offset past the end
    const huge = exifTiff(6);
    huge.writeUInt16LE(0xffff, 8); // 65535 entries claimed
    for (const tiff of [broken, huge, Buffer.from('II*\0', 'latin1'), Buffer.alloc(0)]) {
      const jpeg = makeJpeg(8, 8, {
        insert: [jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]))],
      });
      expect(exifOrientation('image/jpeg', jpeg)).toBe(1);
      expect(stripMetadata('image/jpeg', jpeg).equals(makeJpeg(8, 8))).toBe(true);
    }
    const bad = exifTiff(9); // not an orientation value
    expect(exifOrientation('image/jpeg', makeJpeg(8, 8, { insert: [exifOrientationApp1(9)] }))).toBe(1);
    void bad;
  });

  it('FILE-025 (#234): only JPEG and PNG swap the stored size; WebP keeps its pixel size (Chromium ignores its orientation)', () => {
    const size = (bytes: Buffer) => {
      const prepared = prepareImage(bytes, { policy: 'upload' });
      return prepared.ok ? [prepared.image.width, prepared.image.height] : prepared.problem;
    };
    expect(size(makePng(16, 8, { exif: exifTiff(6) }))).toEqual([8, 16]);
    expect(size(makeJpeg(16, 8, { insert: [exifOrientationApp1(6)] }))).toEqual([8, 16]);
    for (const orientation of [5, 6, 7, 8]) {
      const webp = makeWebp(16, 8, { exif: exifTiff(orientation) });
      expect(size(webp), String(orientation)).toEqual([16, 8]);
      // The orientation itself stays in the file (harmless; a browser that applies it in WebP still shows it upright).
      const prepared = prepareImage(webp, { policy: 'upload' });
      expect(prepared.ok && exifOrientation('image/webp', prepared.image.data)).toBe(orientation);
    }
  });

  it('MAJOR-4: prepareImage stores the display size: width and height swapped for orientations 5–8', () => {
    for (const [orientation, size] of [
      [1, [16, 8]],
      [3, [16, 8]],
      [5, [8, 16]],
      [6, [8, 16]],
      [8, [8, 16]],
    ] as const) {
      const prepared = prepareImage(makeJpeg(16, 8, { insert: [exifOrientationApp1(orientation)] }), {
        policy: 'upload',
      });
      expect(prepared.ok && [prepared.image.width, prepared.image.height], String(orientation)).toEqual(size);
    }
  });
});
