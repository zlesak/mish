// Images of the chapter editor (ADR 0007 R58, V11-6): the browser shrinks and re-encodes the picture before it leaves
// the page (at most 2560 px on the longer side, the EXIF orientation applied, metadata gone), then sends the file to
// `uploadChapterImage` with progress. The server trusts none of it (type, size, antivirus, metadata are checked again,
// FILE-023…025), so this file only keeps the upload small and fast. No Tiptap here: the dialog, the paste handler and
// the pasted-data-URL plugin all use it.
import { isApiError, UploadInterruptedError, uploadFile, type ApiError } from '@mish/api-client';
import { getUploadChapterImageUrl } from '@mish/api-client/chapters';

/** What the server accepts for an upload (chapter.yaml `uploadChapterImage`); GIF and SVG come only by import. */
export const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
/** The longer side after shrinking (R58). */
export const MAX_SIDE = 2560;
/** The server's limit of one upload (FILE-024); a picture still above it after shrinking is refused here. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** JPEG and WebP quality of the re-encoding: photographs stay sharp and well below the limit. */
const QUALITY = 0.85;

export type ImageProblemKind = 'empty' | 'type' | 'tooLarge' | 'unreadable';

/** The picture cannot be uploaded; `kind` picks the text. */
export class ImageProblem extends Error {
  constructor(readonly kind: ImageProblemKind) {
    super(`image refused: ${kind}`);
    this.name = 'ImageProblem';
  }
}

/** A decoded picture the encoder can draw (an `ImageBitmap`, or a stand-in in tests). */
export interface Decoded {
  width: number;
  height: number;
  close: () => void;
}

/** The browser parts of shrinking, replaceable in tests (jsdom has no canvas and no decoder). */
export interface ImageCodec {
  /** Decodes with the EXIF orientation applied (`createImageBitmap(…, { imageOrientation: 'from-image' })`). */
  decode: (blob: Blob) => Promise<Decoded>;
  /** Draws the picture at `width × height` and encodes it; the returned type may differ from the asked one. */
  encode: (picture: Decoded, width: number, height: number, type: string, quality: number) => Promise<Blob>;
}

export const browserCodec: ImageCodec = {
  decode: (blob) => createImageBitmap(blob, { imageOrientation: 'from-image' }),
  encode: async (picture, width, height, type, quality) => {
    const source = picture as unknown as ImageBitmap;
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');
      if (!context) throw new ImageProblem('unreadable');
      context.drawImage(source, 0, 0, width, height);
      return canvas.convertToBlob({ type, quality });
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new ImageProblem('unreadable');
    context.drawImage(source, 0, 0, width, height);
    return new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new ImageProblem('unreadable'))), type, quality),
    );
  },
};

export interface Downsized {
  blob: Blob;
  width: number;
  height: number;
}

const isUploadType = (type: string): type is (typeof UPLOAD_TYPES)[number] =>
  (UPLOAD_TYPES as readonly string[]).includes(type);

/**
 * Shrinks `file` to at most MAX_SIDE on the longer side and re-encodes it in the same family (PNG stays PNG for
 * transparency, JPEG and WebP keep their lossy type). A picture already small enough is still re-encoded, so the
 * orientation is applied and the metadata is gone, unless that would make it bigger: then the original goes (the
 * server strips its metadata anyway, FILE-025). Throws ImageProblem (`empty`, `type`, `tooLarge`, `unreadable`).
 */
export async function downsizeImage(file: Blob, codec: ImageCodec = browserCodec): Promise<Downsized> {
  if (file.size === 0) throw new ImageProblem('empty');
  if (!isUploadType(file.type)) throw new ImageProblem('type');
  let picture: Decoded;
  try {
    picture = await codec.decode(file);
  } catch {
    throw new ImageProblem('unreadable');
  }
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(picture.width, picture.height));
    const width = Math.max(1, Math.round(picture.width * scale));
    const height = Math.max(1, Math.round(picture.height * scale));
    let blob: Blob;
    try {
      blob = await codec.encode(picture, width, height, file.type, QUALITY);
    } catch {
      throw new ImageProblem('unreadable');
    }
    // A browser that cannot write the asked type answers PNG; anything else is not an upload type.
    if (!isUploadType(blob.type)) throw new ImageProblem('unreadable');
    // Same size, not smaller: keep the file the teacher chose (and its lossless pixels).
    if (scale === 1 && blob.size >= file.size && file.size <= MAX_UPLOAD_BYTES) return { blob: file, width, height };
    if (blob.size > MAX_UPLOAD_BYTES) throw new ImageProblem('tooLarge');
    return { blob, width, height };
  } finally {
    picture.close();
  }
}

/** chapter.yaml `ChapterImage`. */
export interface StoredImage {
  imageId: string;
  contentType: string;
  width: number;
  height: number;
  bytes: number;
}

export interface UploadOptions {
  /** 0–100 of the request body. */
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  /** One key per picture, kept for every repeat (a re-login retry never stores it twice). */
  idempotencyKey?: string;
}

/**
 * An upload whose body makes no progress for this long is given up (a stalled connection must not spin for ever). It
 * stops when the body is fully sent, so the server's antivirus scan is not timed.
 */
export const STALL_MS = 90_000;

/**
 * `uploadChapterImage` with progress (multipart through XMLHttpRequest, same session rules as every request). The
 * request is aborted when no progress arrives for `stallMs`, and the failure is "interrupted" (error text and retry).
 */
export function uploadChapterImage(
  blob: Blob,
  { onProgress, signal, idempotencyKey, stallMs = STALL_MS }: UploadOptions & { stallMs?: number } = {},
) {
  const controller = new AbortController();
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, stallMs);
  };
  const forward = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', forward, { once: true });
  arm();
  return uploadFile<StoredImage>({
    url: getUploadChapterImageUrl(),
    file: blob,
    fileName: 'image',
    headers: { 'Idempotency-Key': idempotencyKey ?? crypto.randomUUID() },
    onProgress: (sent: number, total: number) => {
      // The whole body is sent: what follows is the server's work (the antivirus scan, up to its own limits), which
      // sends no progress. The timer only watches the sending (#234).
      if (total > 0 && sent >= total) clearTimeout(timer);
      else arm();
      onProgress?.(total > 0 ? Math.round((sent / total) * 100) : 0);
    },
    signal: controller.signal,
  })
    .catch((error: unknown) => {
      throw stalled ? new UploadInterruptedError() : error;
    })
    .finally(() => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forward);
    });
}

/** What the editor shows for a stored picture while it works with it: the id and the shrunk file it sent. */
export interface UploadedImage extends StoredImage {
  /** The file that was uploaded (the editor shows it through a `blob:` URL, no download needed). */
  blob: Blob;
}

/** Shrinks and uploads one picture: what the dialog, a pasted file and a pasted data URL all do. */
export async function storeImage(file: Blob, options: UploadOptions = {}, codec?: ImageCodec): Promise<UploadedImage> {
  const { blob } = await downsizeImage(file, codec);
  return { ...(await uploadChapterImage(blob, options)), blob };
}

/** How a refused upload is told to the teacher: a text key of `editor.image.error.*`, or the API's own problem. */
export type ImageFailure =
  | { text: 'empty' | 'type' | 'tooLarge' | 'unreadable' | 'interrupted' | 'payload' }
  | { text: 'problem'; error: ApiError };

export function describeFailure(error: unknown): ImageFailure {
  if (error instanceof ImageProblem) return { text: error.kind };
  if (error instanceof UploadInterruptedError) return { text: 'interrupted' };
  // The server read a file without content (IMAGE_INVALID with the reason FILE_EMPTY): said like the browser's check.
  if (isApiError(error) && error.errors?.some((e) => e.code === 'FILE_EMPTY')) return { text: 'empty' };
  // 413 comes from nginx or the app before any image check: the same "over 5 MB" the client checks first.
  if (isApiError(error)) return error.status === 413 ? { text: 'payload' } : { text: 'problem', error };
  return { text: 'interrupted' };
}

/** A data URL (`data:image/png;base64,…`) as a Blob, or null when it is not one. */
export function dataUrlToBlob(url: string): Blob | null {
  const match = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(url);
  if (!match) return null;
  try {
    const binary = atob(match[2]!);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: match[1]! });
  } catch {
    return null;
  }
}
