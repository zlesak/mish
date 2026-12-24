import { describe, expect, it } from 'vitest';
import { prepareImage } from '../../../../src/modules/chapters/images/image-store';
import { jpegSegment, makeJpeg, makePng, pngChunk } from './images.fixture';

// #721: a picture without its picture data is not stored.

const png = makePng(4, 3);
const withoutData = Buffer.concat([png.subarray(0, 33), pngChunk('IEND', Buffer.alloc(0))]);
const jpeg = makeJpeg(16, 8);
const frame = jpegSegment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0]));
const withoutScan = Buffer.concat([Buffer.from([0xff, 0xd8]), frame, Buffer.from([0xff, 0xd9])]);

describe('prepareImage: a damaged picture', () => {
  it('sound pictures pass', () => {
    for (const bytes of [png, jpeg]) expect(prepareImage(bytes, { policy: 'upload' }).ok).toBe(true);
  });

  it.each([
    ['a PNG cut in half', png.subarray(0, png.length / 2)],
    ['a PNG of its header only', png.subarray(0, 33)],
    ['a PNG without picture data', withoutData],
    ['a JPEG cut in half', jpeg.subarray(0, jpeg.length / 2)],
    ['a JPEG header followed by garbage', Buffer.concat([jpeg.subarray(0, 4), Buffer.alloc(60, 3)])],
    ['a JPEG without a scan', withoutScan],
  ])('%s is IMAGE_INVALID', (_, bytes) => {
    expect(prepareImage(bytes, { policy: 'upload' })).toMatchObject({
      ok: false,
      problem: { code: 'IMAGE_INVALID' },
    });
  });
});
