import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, UploadInterruptedError, uploadFile } from '@mish/api-client';
import {
  dataUrlToBlob,
  describeFailure,
  downsizeImage,
  ImageProblem,
  MAX_SIDE,
  MAX_UPLOAD_BYTES,
  STALL_MS,
  uploadChapterImage,
  type Decoded,
  type ImageCodec,
} from '../../../src/editor/content/images';

vi.mock('@mish/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/api-client')>()),
  uploadFile: vi.fn(),
}));

const file = (type: string, bytes = 1000) => new Blob([new Uint8Array(bytes)], { type });

/** A codec without a canvas: decodes to the given size, "encodes" to a blob of `outBytes` of the asked type. */
function codec(width: number, height: number, outBytes = 500, outType?: string) {
  const close = vi.fn();
  const encode = vi.fn(
    async (_p: Decoded, _w: number, _h: number, type: string) =>
      new Blob([new Uint8Array(outBytes)], { type: outType ?? type }),
  );
  const decode = vi.fn(async () => ({ width, height, close }));
  return { codec: { decode, encode } satisfies ImageCodec, encode, decode, close };
}

describe('FILE-024: the browser shrinks a picture before upload (R58)', () => {
  it('a photo wider than 2560 px is scaled to 2560 on the longer side, keeping the ratio', async () => {
    const c = codec(5120, 3840);
    const result = await downsizeImage(file('image/jpeg', 4_000_000), c.codec);
    expect(result).toMatchObject({ width: MAX_SIDE, height: 1920 });
    expect(c.encode).toHaveBeenCalledWith(expect.anything(), MAX_SIDE, 1920, 'image/jpeg', 0.85);
    expect(result.blob).not.toBe(undefined);
    expect(c.close).toHaveBeenCalledOnce();
  });

  it('the height can be the longer side, and a tiny result never reaches zero', async () => {
    expect((await downsizeImage(file('image/png'), codec(1000, 6400, 100).codec)).width).toBe(400);
    expect(await downsizeImage(file('image/png'), codec(10000, 1, 100).codec)).toMatchObject({
      width: MAX_SIDE,
      height: 1,
    });
  });

  it('PNG stays PNG (transparency) and WebP stays WebP', async () => {
    const png = codec(100, 100);
    await downsizeImage(file('image/png', 800), png.codec);
    expect(png.encode.mock.calls[0]![3]).toBe('image/png');
    const webp = codec(100, 100);
    await downsizeImage(file('image/webp', 800), webp.codec);
    expect(webp.encode.mock.calls[0]![3]).toBe('image/webp');
  });

  it('a small picture is re-encoded (orientation applied, metadata gone) unless that makes it bigger', async () => {
    const smaller = await downsizeImage(file('image/jpeg', 2000), codec(800, 600, 900).codec);
    expect(smaller.blob.size).toBe(900);
    const original = file('image/jpeg', 2000);
    const kept = await downsizeImage(original, codec(800, 600, 2500).codec);
    expect(kept.blob).toBe(original);
  });

  it('a browser that wrote a type the server refuses is an unreadable picture, not an upload', async () => {
    await expect(downsizeImage(file('image/webp'), codec(10, 10, 10, 'image/gif').codec)).rejects.toMatchObject({
      kind: 'unreadable',
    });
  });

  it('an empty file is said to be empty, by the browser and by the server alike', async () => {
    const c = codec(10, 10);
    await expect(downsizeImage(file('image/png', 0), c.codec)).rejects.toMatchObject({ kind: 'empty' });
    expect(c.decode).not.toHaveBeenCalled();
    const refused = new ApiError({
      type: 'about:blank',
      title: 'x',
      status: 422,
      code: 'IMAGE_INVALID',
      errors: [{ pointer: '/file', code: 'FILE_EMPTY' }],
    });
    expect(describeFailure(refused)).toEqual({ text: 'empty' });
  });

  it('GIF, SVG and anything else are refused before decoding (they come only by import)', async () => {
    const c = codec(10, 10);
    for (const type of ['image/gif', 'image/svg+xml', 'application/pdf', '']) {
      await expect(downsizeImage(file(type), c.codec)).rejects.toMatchObject({ kind: 'type' });
    }
    expect(c.decode).not.toHaveBeenCalled();
  });

  it('a file the browser cannot decode is unreadable', async () => {
    const bad: ImageCodec = { decode: () => Promise.reject(new Error('InvalidStateError')), encode: vi.fn() };
    await expect(downsizeImage(file('image/png'), bad)).rejects.toMatchObject({ kind: 'unreadable' });
  });

  it('a picture still over 5 MB after shrinking is refused with tooLarge, and the bitmap is released', async () => {
    const c = codec(4000, 3000, MAX_UPLOAD_BYTES + 1);
    await expect(downsizeImage(file('image/png', 9_000_000), c.codec)).rejects.toMatchObject({ kind: 'tooLarge' });
    expect(c.close).toHaveBeenCalledOnce();
  });
});

describe("upload failures are told in the teacher's words", () => {
  const problem = (status: number, code: string) => new ApiError({ type: '/problems/x', title: code, status, code });

  it("maps the client checks, an interrupted request, a 413 and the API's own problems", () => {
    expect(describeFailure(new ImageProblem('tooLarge'))).toEqual({ text: 'tooLarge' });
    expect(describeFailure(new UploadInterruptedError())).toEqual({ text: 'interrupted' });
    expect(describeFailure(problem(413, 'FILE_TOO_LARGE'))).toEqual({ text: 'payload' });
    for (const code of ['IMAGE_INVALID', 'IMAGE_TOO_LARGE', 'MALWARE_DETECTED', 'SERVICE_UNAVAILABLE']) {
      const failure = describeFailure(problem(code === 'SERVICE_UNAVAILABLE' ? 503 : 422, code));
      expect(failure).toMatchObject({ text: 'problem', error: { code } });
    }
  });
});

describe('dataUrlToBlob', () => {
  it('decodes a base64 image data URL and refuses anything else', async () => {
    const blob = dataUrlToBlob('data:image/png;base64,iVBORw0KGgo=');
    expect(blob?.type).toBe('image/png');
    expect(blob?.size).toBe(8);
    expect(dataUrlToBlob('data:text/html;base64,PGI+')).toBeNull();
    expect(dataUrlToBlob('https://example.org/a.png')).toBeNull();
    expect(dataUrlToBlob('data:image/png;base64,@@@')).toBeNull();
  });
});

describe('a stalled upload gives up (DEVCR-V11-6 NIT)', () => {
  afterEach(() => vi.useRealTimers());
  /** An upload that never answers and rejects when its signal aborts, like the XHR does. */
  const hang = (
    onRequest: (request: { onProgress?: (sent: number, total: number) => void }) => void = () => undefined,
  ) =>
    vi.mocked(uploadFile).mockImplementation(
      (request) =>
        new Promise((_resolve, reject) => {
          onRequest(request);
          request.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );

  it('no progress for STALL_MS → UploadInterruptedError (error text and retry), the request aborted', async () => {
    vi.useFakeTimers();
    hang();
    const result = uploadChapterImage(file('image/png')).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(STALL_MS - 1);
    expect(vi.mocked(uploadFile).mock.calls[0]![0].signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await result).toBeInstanceOf(UploadInterruptedError);
  });

  it('#234: once the whole body is sent the timer is off – the server may scan for viruses for as long as it needs', async () => {
    vi.useFakeTimers();
    let report!: (sent: number, total: number) => void;
    hang((request) => (report = request.onProgress!));
    uploadChapterImage(file('image/png')).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(STALL_MS - 1000);
    report(100, 100);
    await vi.advanceTimersByTimeAsync(STALL_MS * 10);
    expect(vi.mocked(uploadFile).mock.calls[0]![0].signal?.aborted).toBe(false);
  });

  it('#234: an unknown total (0) or a partial body keeps the timer running', async () => {
    vi.useFakeTimers();
    let report!: (sent: number, total: number) => void;
    hang((request) => (report = request.onProgress!));
    const result = uploadChapterImage(file('image/png')).catch((error: unknown) => error);
    report(50, 0);
    await vi.advanceTimersByTimeAsync(STALL_MS - 1000);
    report(50, 100);
    await vi.advanceTimersByTimeAsync(STALL_MS + 1);
    expect(await result).toBeInstanceOf(UploadInterruptedError);
  });

  it("progress keeps it alive; the caller's own abort stays an AbortError", async () => {
    vi.useFakeTimers();
    let report!: (sent: number, total: number) => void;
    hang((request) => (report = request.onProgress!));
    const own = new AbortController();
    const result = uploadChapterImage(file('image/png'), { signal: own.signal }).catch((error: unknown) => error);
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(STALL_MS - 1000);
      report(i, 10);
    }
    expect(vi.mocked(uploadFile).mock.calls[0]![0].signal?.aborted).toBe(false);
    own.abort();
    expect(await result).toMatchObject({ name: 'AbortError' });
  });
});
