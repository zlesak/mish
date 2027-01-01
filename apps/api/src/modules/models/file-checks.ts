import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { err, ok, type AppError, type Result } from '@mish/service-kit';
import {
  decodeText,
  detectFileType,
  GLB_JSON_START,
  glbHasNothingToDraw,
  glbJsonLength,
  MAX_CSV_BYTES,
  MAX_GLB_JSON_BYTES,
  ObjInspector,
  parseGlbJson,
  refusedGlbCompression,
  type FileFinding,
  type UploadedFileType,
} from '@mish/model-files';
import { pictureIsBroken } from './content-check';

const MB = 1024 * 1024;

/** A scanned upload as the checks of its content read it. */
export interface CheckedFile {
  readonly fileName: string;
  readonly size: number;
  /** The first SNIFF_BYTES. */
  readonly head: Buffer;
  readAll(): Promise<Buffer>;
  readHead(bytes: number): Promise<Buffer>;
  open(): Readable;
  readonly signal: AbortSignal;
  /** The GLB's JSON chunk is over the read limit: the file passes, its extensions unchecked. */
  glbNotChecked(): void;
}

const errorsOf = (findings: readonly FileFinding[]) =>
  findings
    .filter((f) => f.severity === 'error')
    .map((f) => ({ pointer: '/file', code: f.code, ...(f.params === undefined ? {} : { params: f.params }) }));

/** #605: a model the viewer cannot show is refused here, from its JSON chunk alone. */
async function checkGlb({ fileName, size, head, ...file }: CheckedFile): Promise<AppError | null> {
  const length = glbJsonLength(head, size);
  if (length === null) return null;
  if (length > MAX_GLB_JSON_BYTES) {
    file.glbNotChecked();
    return null;
  }
  const end = GLB_JSON_START + length;
  const bytes = end <= head.length ? head : await file.readHead(end);
  const json = parseGlbJson(bytes.subarray(GLB_JSON_START, end));
  const compression = refusedGlbCompression(json);
  if (compression !== null) return { code: 'MODEL_COMPRESSION_UNSUPPORTED', params: { fileName, compression } };
  return glbHasNothingToDraw(json)
    ? { code: 'FILE_TYPE_MISMATCH', params: { fileName }, errors: [{ pointer: '/file', code: 'GLB_NO_GEOMETRY' }] }
    : null;
}

/** Streamed: a 150 MB OBJ is never decoded whole. */
async function checkObj({ fileName, open }: CheckedFile): Promise<AppError | null> {
  const inspector = new ObjInspector();
  const decoder = new StringDecoder('utf8');
  for await (const chunk of open()) inspector.feed(decoder.write(chunk as Buffer));
  inspector.feed(decoder.end());
  const errors = errorsOf(inspector.finish());
  return errors.length === 0 ? null : { code: 'FILE_TYPE_MISMATCH', params: { fileName }, errors };
}

const checkPicture =
  (type: 'png' | 'jpeg') =>
  async ({ fileName, open, signal }: CheckedFile): Promise<AppError | null> =>
    (await pictureIsBroken(type, open, signal))
      ? { code: 'IMAGE_INVALID', params: { fileName }, errors: [{ pointer: '/file', code: 'IMAGE_BROKEN' }] }
      : null;

/** What a file of each type is checked for beyond its first bytes. */
const CONTENT_CHECKS: Partial<Record<UploadedFileType, (file: CheckedFile) => Promise<AppError | null>>> = {
  csv: ({ fileName, size }) =>
    Promise.resolve(
      size > MAX_CSV_BYTES ? { code: 'FILE_TOO_LARGE', params: { fileName, maxMegabytes: MAX_CSV_BYTES / MB } } : null,
    ),
  glb: checkGlb,
  obj: checkObj,
  png: checkPicture('png'),
  jpeg: checkPicture('jpeg'),
};

/** The type of a file by its content (#44), or why it is refused. */
export async function checkContent(file: CheckedFile): Promise<Result<UploadedFileType, AppError>> {
  const { fileName, size } = file;
  const detection = detectFileType(file.head, size);
  // #721: a CSV in another encoding says so, also when only a line past the head tells.
  if (detection.type === 'csv' && size <= MAX_CSV_BYTES && decodeText(await file.readAll()) === null)
    return err({
      code: 'FILE_TYPE_MISMATCH',
      params: { fileName },
      errors: [{ pointer: '/file', code: 'CSV_ENCODING' }],
    });
  const errors = errorsOf(detection.findings);
  if (detection.type === null || errors.length > 0)
    return err({ code: 'FILE_TYPE_MISMATCH', params: { fileName }, errors });
  const refused = (await CONTENT_CHECKS[detection.type]?.(file)) ?? null;
  return refused === null ? ok(detection.type) : err(refused);
}
