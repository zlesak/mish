import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { pictureIsBroken } from '../../../src/modules/models/content-check';

// #721: the limits and failures of the picture check, without a database.

const chunk = (type: string, content: Buffer) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(content.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, content, Buffer.alloc(4)]);
};
/** A PNG of 2 × 3 grey pixels whose data unpacks to `raw` bytes (9 in a sound one). */
const png = (raw: number) =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.from([0, 0, 0, 2, 0, 0, 0, 3, 8, 0, 0, 0, 0])),
    chunk('IDAT', deflateSync(Buffer.alloc(raw))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
const never = new AbortController().signal;
const whole = (file: Buffer) => () => Readable.from([file]);

describe('pictureIsBroken', () => {
  it('judges a PNG by what its data unpacks to', async () => {
    expect(await pictureIsBroken('png', whole(png(9)), never)).toBe(false);
    expect(await pictureIsBroken('png', whole(png(5)), never)).toBe(true);
  });

  it('a picture whose unpacking takes over the time limit passes', async () => {
    expect(await pictureIsBroken('png', whole(png(5)), never, 0)).toBe(false);
  });

  it('time spent waiting for the file does not count into the limit', async () => {
    const file = png(5);
    const slow = () =>
      Readable.from(
        (async function* () {
          for (const part of [file.subarray(0, 45), file.subarray(45)]) {
            await delay(150);
            yield part;
          }
        })(),
      );
    expect(await pictureIsBroken('png', slow, never, 100)).toBe(true);
  });

  it('the abort ends a read that delivers nothing, and closes the stream', async () => {
    const job = new AbortController();
    const reason = new Error('over the limit');
    const stream = new Readable({ read() {} });
    const check = pictureIsBroken('png', () => stream, job.signal);
    setTimeout(() => job.abort(reason), 20);
    await expect(check).rejects.toBe(reason);
    expect(stream.destroyed).toBe(true);
  }, 2_000);

  it('closes the stream it needs no more of', async () => {
    const stream = new Readable({ read() {} });
    stream.push(Buffer.from('not a picture'));
    expect(await pictureIsBroken('jpeg', () => stream, never)).toBe(true);
    expect(stream.destroyed).toBe(true);
  }, 2_000);

  it.each([6, 'ECONNRESET'])('a read that fails (code %s) is rethrown as it is', async (code) => {
    const failure = Object.assign(new Error('read failed'), { code });
    let reads = 0;
    const open = () =>
      ++reads === 1
        ? Readable.from([png(9)])
        : Readable.from(
            (async function* () {
              yield png(9).subarray(0, 40);
              throw failure;
            })(),
          );
    await expect(pictureIsBroken('png', open, never)).rejects.toBe(failure);
  });

  it.each(['png', 'jpeg'] as const)('a %s is not read on once the job is aborted', async (type) => {
    const aborted = AbortSignal.abort(new Error('lease lost'));
    await expect(pictureIsBroken(type, whole(png(9)), aborted)).rejects.toThrow('lease lost');
  });

  it('a JPEG is not read on once it is judged', async () => {
    let given = 0;
    const open = () =>
      Readable.from(
        (async function* () {
          for (; given < 1000; given++) yield Buffer.from([1, 2, 3, 4]);
        })(),
      );
    expect(await pictureIsBroken('jpeg', open, never)).toBe(true);
    expect(given).toBeLessThan(100);
  });
});
