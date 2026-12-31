import type { Readable } from 'node:stream';
import busboy from 'busboy';
import type { Request } from 'express';
import { safeFileName } from '@mish/model-files';
import { DATABASE_RETRY_AFTER_S, err, isDatabaseUnavailable, ok, type AppError, type Result } from '@mish/service-kit';
import { onRequestLost } from './request-lost';
import { suspendRequestLimit } from './request-limit';

const MB = 1024 * 1024;
/** Longest value of a text field, in bytes; a longer one counts as not sent. */
const FIELD_BYTES = 128;

export interface SingleFileLimits {
  /** The largest file. The part is cut one byte past it, so a store that counts can tell and refuse at once. */
  readonly maxBytes: number;
  /** The whole upload, from the first byte to the answer for its file. */
  readonly maxDurationS: number;
  /** Text fields read when sent before the file; without them the file is the only part. */
  readonly fieldNames?: ReadonlySet<string>;
}

export interface FilePart {
  /**
   * The file. `onFile` reads it to its end or answers with a failure: it counts the bytes and refuses a file over
   * `maxBytes` itself (a larger one ends one byte past it). The stream fails when the upload is cut. A value taken from
   * a file that turned out larger is discarded and the upload refused all the same.
   */
  readonly stream: Readable;
  /** As the client sent it, or nothing. */
  readonly fileName: string | undefined;
  readonly fields: Readonly<Partial<Record<string, string>>>;
  /** The upload has been answered already (cut, too slow): nothing more should be started. */
  answered(): boolean;
}

export interface Taken<T> {
  readonly value: T;
  /** Removes what was stored, for an upload that was refused or cut meanwhile; it logs its own failure. */
  discard(): Promise<unknown>;
}

export interface Received<T> {
  readonly value: T;
  /** Whether the connection closed before the body was read to its end, also after the file was taken. */
  lost(): boolean;
}

type FileAnswer<T> = Result<Taken<T>, AppError>;

/**
 * The upload deadline in milliseconds, clamped to the timer range: Node fires a timer above 2^31 − 1 ms (~24.8 days)
 * after 1 ms, which would cut every upload at once. The option itself is at most 5 h.
 */
export const uploadDeadlineMs = (seconds: number): number => Math.min(seconds * 1000, 2 ** 31 - 1);

/** The answer when storing the file of an upload failed; `tooLarge` when the store refused its size. */
export function storageFailure(error: unknown, tooLarge: boolean, fileName: string, maxBytes: number): AppError {
  if (tooLarge) return { code: 'FILE_TOO_LARGE', params: { fileName, maxMegabytes: Math.floor(maxBytes / MB) } };
  if (isDatabaseUnavailable(error)) return { code: 'SERVICE_UNAVAILABLE', retryAfterSeconds: DATABASE_RETRY_AFTER_S };
  return { code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'UPLOAD_INTERRUPTED' }] };
}

const invalid = (pointer: string, code: string): Result<never, AppError> =>
  err({ code: 'REQUEST_INVALID', errors: [{ pointer, code }] });

/**
 * Hands the one `file` part of a multipart request to `onFile` as a stream, under `limits`. Refuses a request that is
 * not multipart, a part of another name, a body without the file (`withoutFile` may name what is missing), a malformed
 * or cut body and an upload that takes too long. A second file and anything after the file are ignored.
 *
 * It answers as soon as `onFile` has, or earlier when the upload is cut; a value taken after that is discarded. An
 * answer at once (not a promise) is taken before anything later in the body is judged. What `onFile` throws is thrown.
 * After a refusal the request is no longer read: the caller closes the connection with its answer.
 */
export async function receiveSingleFile<T>(
  request: Request,
  limits: SingleFileLimits,
  onFile: (part: FilePart) => FileAnswer<T> | Promise<FileAnswer<T>>,
  withoutFile: (fields: FilePart['fields']) => AppError = () => ({
    code: 'REQUEST_INVALID',
    errors: [{ pointer: '/file', code: 'REQUIRED' }],
  }),
): Promise<Result<Received<T>, AppError>> {
  if (!/^multipart\/form-data/i.test(request.headers['content-type'] ?? '')) return invalid('', 'MULTIPART_REQUIRED');

  // The file can be taken before the whole body is read: the connection may still close until the caller records it.
  let lost = false;
  const received = await new Promise<Result<Received<T>, AppError>>((resolve, reject) => {
    const fieldCount = limits.fieldNames?.size ?? 0;
    let bb: busboy.Busboy;
    try {
      bb = busboy({
        headers: request.headers,
        // Browsers send the file name in UTF-8; busboy reads it as Latin-1 unless told.
        defParamCharset: 'utf8',
        limits: {
          files: 1,
          fields: fieldCount,
          parts: fieldCount + 1,
          fieldSize: FIELD_BYTES,
          fileSize: limits.maxBytes + 1,
        },
      });
    } catch {
      return resolve(invalid('', 'MULTIPART_INVALID'));
    }
    let answered = false;
    let fileSeen = false;
    // No inherited names: a field that was not sent is absent, whatever it is called.
    const fields = Object.create(null) as Partial<Record<string, string>>;
    // The file part being read. A cut upload must END it with an error: busboy does not end its file stream when the
    // request closes early, so whoever reads it would wait forever and what it stored would stay.
    let current: Readable | undefined;
    // From here the upload's own deadline holds instead of the limit of every request.
    const restoreRequestLimit = suspendRequestLimit(request);
    /** True for the first answer only. */
    const claim = (): boolean => {
      clearTimeout(deadline);
      if (answered) return false;
      answered = true;
      restoreRequestLimit();
      return true;
    };
    const settle = (result: Result<Received<T>, AppError>) => {
      if (claim()) resolve(result);
    };
    const cut = (code: string) => {
      current?.destroy(new Error(`upload aborted: ${code}`));
      settle(invalid('/file', code));
    };
    // An upload may not take longer than this (the cleanups' in-flight thresholds depend on it).
    // The request stays open: the refusal still has to reach the client, which closes the connection with it.
    const deadline = setTimeout(() => cut('UPLOAD_TOO_SLOW'), uploadDeadlineMs(limits.maxDurationS));
    deadline.unref();

    bb.on('field', (name, value, info) => {
      if (!limits.fieldNames?.has(name) || info.valueTruncated || answered || fileSeen) return;
      fields[name] ??= value;
    });
    bb.on('file', (field, stream, info) => {
      // First: a body that ends early fails this stream on every path below, also the ones that only drain it.
      stream.on('error', () => undefined);
      if (field !== 'file' || answered) {
        stream.resume();
        return settle(invalid('/file', 'REQUIRED'));
      }
      fileSeen = true;
      current = stream;
      const take = (answer: FileAnswer<T>) => {
        stream.resume();
        if (!answer.ok) return settle(answer);
        const { value, discard } = answer.value;
        // busboy sets it when the part reaches its `fileSize`, one byte past `maxBytes`.
        const tooLarge = (stream as Readable & { truncated?: boolean }).truncated === true;
        if (!answered && !tooLarge) return settle(ok({ value, lost: () => lost }));
        // eslint-disable-next-line mish/no-dropped-rejection -- `discard` logs its own failure, see Taken
        void discard().catch(() => undefined);
        if (tooLarge) settle(err(storageFailure(undefined, true, safeFileName(info.filename), limits.maxBytes)));
      };
      const failed = (error: unknown) => {
        stream.resume();
        if (claim()) reject(error as Error);
      };
      try {
        const answer = onFile({ stream, fileName: info.filename, fields, answered: () => answered });
        if (answer instanceof Promise) answer.then(take, failed).catch(failed);
        else take(answer);
      } catch (error) {
        failed(error);
      }
    });
    bb.on('filesLimit', () => undefined);
    bb.on('fieldsLimit', () => undefined);
    bb.on('partsLimit', () => undefined);
    bb.on('error', () => cut('MULTIPART_INVALID'));
    bb.on('close', () => {
      if (fileSeen) return;
      try {
        settle(err(withoutFile(fields)));
      } catch (error) {
        if (claim()) reject(error as Error);
      }
    });
    onRequestLost(request, () => {
      lost = true;
      cut('UPLOAD_INTERRUPTED');
    });
    request.pipe(bb);
  });
  // Stop reading a body we refused (the rest of a too-large file).
  if (!received.ok) request.unpipe();
  return received;
}
