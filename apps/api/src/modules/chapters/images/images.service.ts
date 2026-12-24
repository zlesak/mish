import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import busboy from 'busboy';
import type { Request } from 'express';
import { ObjectId, type ClientSession, type Db, type MongoClient } from 'mongodb';
import type { ChapterContent, ImageBlock } from '@mish/content';
import { CONTENT_LIMITS, MAX_IMAGE_DIMENSION, storedDocumentBytes } from '@mish/content/schema';
import {
  err,
  IDEMPOTENCY_KEY,
  isDuplicateKey,
  KIT_AUDIT,
  KIT_LOGGER,
  KIT_MATRIX,
  KIT_MONGO,
  ok,
  virusScanStep,
  VirusScanUnavailableError,
  type AppError,
  type AuditLog,
  type Logger,
  type PermissionMatrix,
  type Principal,
  type Result,
  type VirusScanner,
} from '@mish/service-kit';
import { onRequestLost, RequestLostError } from '../../../shared/request-lost';
import { filterNeedsGroups, pendingFilterFor, readableChapterFilter, readFilter } from '../access';
import { GroupDirectory } from '../ports';
import { CHAPTERS_COLLECTION, type ChapterDocument } from '../chapter';
import { chaptersHoldingInHistory, HISTORY_HOLDERS_BATCH } from '../versions/versions';
import {
  MAX_UNUSED_IMAGES_PER_UPLOADER,
  MAX_UPLOAD_BYTES,
  type ChapterImageDocument,
  type ChapterImageView,
  type ImageOrigin,
} from './image';
import {
  imagesBucket,
  imagesCollection,
  linkImages,
  prepareImage,
  problemOf,
  storeImage,
  storeImageWithinQuota,
  unusedImagesOf,
  type ImagePolicy,
} from './image-store';

/**
 * The longest a request waits for the scan of a picture: the answer is then our own 503, not the 504 of the gateway
 * (nginx gives up after 60 s, #723). The scan of an import runs in a job and keeps the scanner's time.
 */
const REQUEST_SCAN_TIMEOUT_MS = 45_000;

/** clamd client of chapter images: the import's (one clamd, one client in this module); tests override this token. */
export const IMAGE_VIRUS_SCANNER = Symbol('mish.chapters.images.virus-scanner');

/** Who saves a chapter: the request's principal, or only the owner's sub for a job (the Moodle import). */
export interface ImageActor {
  readonly sub: string;
  readonly principal?: Principal;
}

/** A chapter document whose image blocks all carry `imageId`, and those ids (each once). */
export interface ResolvedImages {
  readonly content: ChapterContent;
  readonly imageIds: string[];
}

const toView = (doc: ChapterImageDocument): ChapterImageView => ({
  imageId: doc._id,
  contentType: doc.contentType,
  width: doc.width ?? 1,
  height: doc.height ?? 1,
  bytes: doc.bytes,
});

/** As the document budget of `parseContent` reports it (`document-too-large` on the content). */
const STORED_DOCUMENT_TOO_LARGE: AppError = {
  code: 'CONTENT_INVALID',
  errors: [{ pointer: '/content', code: 'CONTENT_INVALID', params: { reason: 'document-too-large' } }],
};
/**
 * The document as it will be stored: every image block resolved to an id with the largest dimensions it can get
 * (width and height come from the stored image once resolved), so the size check needs no image read.
 */
const projected = (content: ChapterContent): ChapterContent => ({
  ...content,
  blocks: content.blocks.map((b) =>
    b.type === 'image' ? { ...b, data: { ...b.data, width: MAX_IMAGE_DIMENSION, height: MAX_IMAGE_DIMENSION } } : b,
  ),
});

/** FILE-029 (#234): the uploader has MAX_UNUSED_IMAGES_PER_UPLOADER unused images already. */
const IMAGE_QUOTA_EXCEEDED: AppError = {
  code: 'IMAGE_QUOTA_EXCEEDED',
  params: { maxImages: MAX_UNUSED_IMAGES_PER_UPLOADER },
};

/** A data URL in an image block (CH-033): refused, never converted; the editor uploads and saves the id. */
const dataUrlRefused = (pointers: readonly string[]): AppError => ({
  code: 'CONTENT_INVALID',
  errors: pointers.map((pointer) => ({ pointer, code: 'CONTENT_INVALID', params: { reason: 'image-data-url' } })),
});

const imageNotFound = (pointers: readonly string[]): AppError => ({
  code: 'CONTENT_INVALID',
  errors: pointers.map((pointer) => ({ pointer, code: 'IMAGE_NOT_FOUND' })),
});

/**
 * Chapter images (#51, ADR 0007 R58): upload, access (FILE-026), and the images of a chapter save (CH-033, FILE-027).
 * Authorization of the routes is the matrix's (`chapter.upload-image`, `chapter.read-image[-hidden]` with the loader's
 * condition `image-chapter-access`); the access definition of an image is `canRead` here, built from the chapters'
 * own read filter (`readFilter` of access.ts, the definition of getChapter/listChapters), so it cannot drift from it.
 */
@Injectable()
export class ImagesService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    @Inject(IMAGE_VIRUS_SCANNER) private readonly scanner: VirusScanner,
    private readonly groups: GroupDirectory,
  ) {}

  private get db(): Db {
    return this.mongo.db();
  }

  get(id: string): Promise<ChapterImageDocument | null> {
    return imagesCollection(this.db).findOne({ _id: id });
  }

  openDownload(id: string): Readable {
    return imagesBucket(this.db).openDownloadStream(new ObjectId(id));
  }

  /**
   * FILE-026: the caller may read the image when a chapter using it is readable for them (the chapters' read filter
   * from the matrix, D7, R35, groups from V11-7 included), or they uploaded it and no chapter uses it yet.
   * `alsoChapter`: a chapter the caller is saving right now (its own images stay usable in it).
   */
  async canRead(image: ChapterImageDocument, principal: ImageActor, alsoChapter?: string): Promise<boolean> {
    if (image.chapterIds.length === 0) return image.uploaderId === principal.sub;
    if (alsoChapter !== undefined && image.chapterIds.includes(alsoChapter)) return true;
    if (principal.principal === undefined) return false;
    // Groups (V11-7, CRS-016): membership read for this request only when the filter depends on it (S6).
    const pending = readableChapterFilter(this.matrix, principal.principal);
    const groupIds = filterNeedsGroups(pending) ? await this.groups.groupIdsOf(principal.sub) : [];
    const access = readFilter(pending, principal.principal, groupIds, new Date());
    if (access === null) return false;
    const found = await this.db
      .collection<ChapterDocument>(CHAPTERS_COLLECTION)
      .countDocuments({ $and: [access, { _id: { $in: image.chapterIds } }] }, { limit: 1 });
    return found > 0;
  }

  /**
   * getChapterImage (matrix condition `image-chapter-access`): `canRead`, or (#347, CH-044) a live version of
   * a chapter whose history the caller may read (`chapter.read-history`: the owner, the admin;
   * `chapter.read-history-collaborator`: a co-author, ADR 0010 R106) holds the image, so the history preview shows it. Nobody gains content: that caller can read the version itself. The chapter save keeps
   * `canRead` (CH-033); a restore has its own bypass for its version's images.
   */
  async canDownload(image: ChapterImageDocument, principal: Principal): Promise<boolean> {
    if (await this.canRead(image, { sub: principal.sub, principal })) return true;
    // Who may read any history at all first: a student (no cell) costs no versions query.
    const pending = pendingFilterFor(this.matrix, 'getChapterVersion', principal);
    const groupIds = filterNeedsGroups(pending) ? await this.groups.groupIdsOf(principal.sub) : [];
    const history = readFilter(pending, principal, groupIds, new Date());
    if (history === null) return false;
    const chapters = this.db.collection<ChapterDocument>(CHAPTERS_COLLECTION);
    const batch = new Set<string>();
    const permitted = async (): Promise<boolean> => {
      const ids = [...batch];
      batch.clear();
      return (await chapters.findOne({ $and: [history, { _id: { $in: ids } }] }, { projection: { _id: 1 } })) !== null;
    };
    // Stops at the first batch with a chapter whose history the caller may read (the cursor is closed on return).
    for await (const { chapterId } of chaptersHoldingInHistory(this.db, image._id)) {
      batch.add(chapterId);
      if (batch.size >= HISTORY_HOLDERS_BATCH && (await permitted())) return true;
    }
    return batch.size > 0 && (await permitted());
  }

  // ------------------------------------------------------------------------------------------------------- upload

  /** A field so that a test can shorten it. */
  requestScanTimeoutMs = REQUEST_SCAN_TIMEOUT_MS;

  /** uploadChapterImage: one `file` part, read into memory up to 5 MB (+1 byte to tell a larger body). */
  async upload(
    request: Request,
    uploaderId: string,
    key: string | undefined,
  ): Promise<Result<{ image: ChapterImageView; replay: boolean }, AppError>> {
    if (key !== undefined && !IDEMPOTENCY_KEY.test(key))
      return err({ code: 'REQUEST_INVALID', errors: [{ parameter: 'Idempotency-Key', code: 'PATTERN' }] });
    if (!/^multipart\/form-data/i.test(request.headers['content-type'] ?? ''))
      return err({ code: 'REQUEST_INVALID', errors: [{ pointer: '', code: 'MULTIPART_REQUIRED' }] });
    // The part is read before the whole body: the connection may still close while the picture is being stored.
    let lost = false;
    onRequestLost(request, () => (lost = true));
    const body = await readFilePart(request, MAX_UPLOAD_BYTES);
    if (!body.ok) return body;
    if (key !== undefined) {
      const earlier = await imagesCollection(this.db).findOne({ uploaderId, key });
      if (earlier !== null) return this.replay(earlier, body.value);
    }
    try {
      const stored = await this.ingest(body.value, {
        uploaderId,
        policy: 'upload',
        origin: 'upload',
        key,
        lost: () => lost,
        signal: AbortSignal.timeout(this.requestScanTimeoutMs),
      });
      return stored.ok ? ok({ image: toView(stored.value), replay: false }) : stored;
    } catch (e) {
      if (e instanceof RequestLostError)
        return err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'UPLOAD_INTERRUPTED' }] });
      // Two concurrent uploads with one key: the unique index lets one in; the other answers like a repeat.
      if (!isDuplicateKey(e) || key === undefined) throw e;
      const first = await imagesCollection(this.db).findOne({ uploaderId, key });
      if (first === null) throw e;
      return this.replay(first, body.value);
    }
  }

  /** A repeat with the same key: the same image for the same content (after its own metadata strip), else mismatch. */
  private replay(
    earlier: ChapterImageDocument,
    bytes: Buffer,
  ): Result<{ image: ChapterImageView; replay: boolean }, AppError> {
    const again = prepareImage(bytes, { policy: 'upload' });
    if (!again.ok || again.image.data.length !== earlier.bytes) return err({ code: 'IDEMPOTENCY_KEY_MISMATCH' });
    const sha = createHash('sha256').update(again.image.data).digest('hex');
    if (sha !== earlier.sha256) return err({ code: 'IDEMPOTENCY_KEY_MISMATCH' });
    return ok({ image: toView(earlier), replay: true });
  }

  /**
   * One image: checks (FILE-023/024), antivirus on the original bytes (D3; clamd down → 503, nothing stored), metadata
   * removed (FILE-025), stored. A duplicate idempotency key (a concurrent repeat) throws the driver's error.
   */
  async ingest(
    bytes: Buffer,
    options: {
      uploaderId: string;
      policy: ImagePolicy;
      origin: ImageOrigin;
      svg?: boolean;
      key?: string | undefined;
      db?: Db;
      signal?: AbortSignal;
      /** Asked before the record of the user's own upload is written (storeImageWithinQuota). */
      lost?: () => boolean;
    },
  ): Promise<Result<ChapterImageDocument, AppError>> {
    // FILE-029: the quota of the user's own uploads (the import is a job with its own bounds).
    // Checked first, so a refused image costs no decoding and no scan; then again atomically when the record is written.
    const quota = options.origin === 'upload';
    const db = options.db ?? this.db;
    if (quota && (await unusedImagesOf(db, options.uploaderId)) >= MAX_UNUSED_IMAGES_PER_UPLOADER)
      return err(IMAGE_QUOTA_EXCEEDED);
    const prepared = prepareImage(bytes, { policy: options.policy, svg: options.svg ?? false });
    if (!prepared.ok) return err(problemOf(prepared.problem));
    let scan: Awaited<ReturnType<typeof virusScanStep>>;
    try {
      scan = await virusScanStep(this.scanner, bytes, options.signal);
    } catch (e) {
      // clamd down: nothing is stored, the client retries (chapter.yaml uploadChapterImage 503).
      if (e instanceof VirusScanUnavailableError) return err({ code: 'SERVICE_UNAVAILABLE', retryAfterSeconds: 30 });
      throw e;
    }
    if (!scan.clean) {
      const malware = scan.verdict.verdict === 'infected';
      this.audit.record({
        action: 'virus-scan',
        outcome: 'failure',
        userId: options.uploaderId,
        entity: { type: 'chapter-image', id: 'rejected' },
        reason: malware ? 'MALWARE_DETECTED' : 'FILE_TOO_LARGE',
        file: { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length },
        ...(scan.verdict.verdict === 'infected' ? { signature: scan.verdict.signature } : {}),
      });
      this.logger.warn(
        { 'event.dataset': 'mish.chapters', 'event.action': 'image-rejected' },
        malware ? 'chapter image infected: not stored' : 'chapter image over the scan limit: not stored',
      );
      return err(malware ? { code: 'MALWARE_DETECTED' } : problemOf({ code: 'FILE_TOO_LARGE' }));
    }
    const meta = {
      uploaderId: options.uploaderId,
      origin: options.origin,
      ...(options.key === undefined ? {} : { key: options.key }),
    };
    if (!quota) return ok(await storeImage(db, prepared.image, meta));
    const doc = await storeImageWithinQuota(
      this.mongo,
      db,
      prepared.image,
      meta,
      MAX_UNUSED_IMAGES_PER_UPLOADER,
      options.lost,
    );
    return doc === null ? err(IMAGE_QUOTA_EXCEEDED) : ok(doc);
  }

  // ------------------------------------------------------------------------------------------- the chapter save

  /**
   * The images of a chapter save, before its transaction (CH-033):
   * - a data URL is refused (`422 CONTENT_INVALID`, `params.reason` `image-data-url`, pointer on the block's `file/url`):
   *   an image is uploaded first (`uploadChapterImage`, all the upload's checks) and the block carries its id;
   * - every `imageId` must exist and be readable for the saver (FILE-026: their own unused image, or one already used
   *   in a chapter they may read), else `422 CONTENT_INVALID` `IMAGE_NOT_FOUND` with the block's pointer – a foreign
   *   unused image is as unknown as a missing one;
   * - `width`/`height` come from the stored image, whatever the client sent.
   */
  async resolveContent(
    content: ChapterContent,
    actor: ImageActor,
    chapterId?: string,
    /** PV-13 (CH-045): images the chapter's own history holds; a restore of that version may use them again. */
    alsoImages: ReadonlySet<string> = new Set(),
  ): Promise<Result<ResolvedImages, AppError>> {
    const imageBlocks = content.blocks
      .map((block, index) => ({ block, index }))
      .filter((b): b is { block: ImageBlock; index: number } => b.block.type === 'image');
    if (imageBlocks.length === 0) return ok({ content, imageIds: [] });

    // Before anything else: nothing is scanned or stored for a document that carries a data URL.
    const withDataUrl = imageBlocks
      .filter(({ block }) => 'url' in block.data.file)
      .map(({ index }) => `/content/blocks/${index}/data/file/url`);
    if (withDataUrl.length > 0) return err(dataUrlRefused(withDataUrl.slice(0, 20)));

    // MAJOR-1 (DEVCR-V11-5): each image block gains its size once resolved, so a request of 2 MiB is not necessarily a
    // document of 2 MiB. Checked first on the document as it will be stored (the largest dimensions), so a document
    // that could never be stored costs no query; then again exactly, below.
    if (storedDocumentBytes(projected(content)) > CONTENT_LIMITS.documentBytes) return err(STORED_DOCUMENT_TOO_LARGE);

    const ids = [
      ...new Set(imageBlocks.flatMap(({ block }) => ('imageId' in block.data.file ? [block.data.file.imageId] : []))),
    ];
    const found = new Map(
      (ids.length === 0
        ? []
        : await imagesCollection(this.db)
            .find({ _id: { $in: ids } })
            .toArray()
      ).map((d) => [d._id, d]),
    );
    const readable = new Map<string, ChapterImageDocument>();
    for (const id of ids) {
      const doc = found.get(id);
      if (doc !== undefined && (alsoImages.has(id) || (await this.canRead(doc, actor, chapterId))))
        readable.set(id, doc);
    }
    const missing = imageBlocks
      .filter(({ block }) => 'imageId' in block.data.file && !readable.has(block.data.file.imageId))
      .map(({ index }) => `/content/blocks/${index}/data/file/imageId`);
    if (missing.length > 0) return err(imageNotFound(missing.slice(0, 20)));

    const blocks = content.blocks.map((block) => {
      if (block.type !== 'image') return block;
      const doc = readable.get((block.data.file as { imageId: string }).imageId)!;
      const { width: _w, height: _h, ...data } = block.data;
      return {
        ...block,
        data: {
          ...data,
          file: { imageId: doc._id },
          ...(doc.width !== null && doc.height !== null ? { width: doc.width, height: doc.height } : {}),
        },
      } satisfies ImageBlock;
    });
    const imageIds = [...readable.keys()];
    const resolved = { ...content, blocks };
    if (storedDocumentBytes(resolved) > CONTENT_LIMITS.documentBytes) return err(STORED_DOCUMENT_TOO_LARGE);
    return ok({ content: resolved, imageIds });
  }

  /** In the save's transaction: the chapter now uses exactly `imageIds` (FILE-027); a vanished image aborts it. */
  async link(db: Db, session: ClientSession, chapterId: string, imageIds: readonly string[]): Promise<AppError | null> {
    return (await linkImages(db, session, chapterId, imageIds)) ? null : imageNotFound(['/content']);
  }

  /** In deleteChapter's transaction: the chapter uses no image any more. */
  async unlinkAll(session: ClientSession, chapterId: string): Promise<void> {
    await linkImages(this.db, session, chapterId, []);
  }
}

/** Reads the single `file` part of a multipart body into memory, at most `max` bytes (else 413 FILE_TOO_LARGE). */
function readFilePart(request: Request, max: number): Promise<Result<Buffer, AppError>> {
  return new Promise((resolve) => {
    let bb: busboy.Busboy;
    try {
      bb = busboy({ headers: request.headers, limits: { files: 1, fields: 0, parts: 1, fileSize: max + 1 } });
    } catch {
      return resolve(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '', code: 'MULTIPART_INVALID' }] }));
    }
    let done = false;
    let fileSeen = false;
    const settle = (r: Result<Buffer, AppError>) => {
      if (done) return;
      done = true;
      resolve(r);
    };
    bb.on('file', (field, stream) => {
      // First: a body that ends early fails this stream on every path below, also the ones that only drain it.
      stream.on('error', () => undefined);
      if (field !== 'file' || done) {
        stream.resume();
        return settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'REQUIRED' }] }));
      }
      fileSeen = true;
      const parts: Buffer[] = [];
      let size = 0;
      const tooLarge = err(problemOf({ code: 'FILE_TOO_LARGE' }));
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size <= max) return void parts.push(chunk);
        // Over the limit: busboy cuts the part at max + 1 bytes and discards the rest of the body as it arrives; the
        // answer (413) comes when the body ends, so the client sees it instead of a reset while still sending.
        parts.length = 0;
      });
      stream.on('end', () => {
        if (size > max) return settle(tooLarge);
        if (size === 0)
          return settle(err({ code: 'IMAGE_INVALID', errors: [{ pointer: '/file', code: 'FILE_EMPTY' }] }));
        settle(ok(Buffer.concat(parts)));
      });
      stream.on('error', () =>
        settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'UPLOAD_INTERRUPTED' }] })),
      );
    });
    bb.on('error', () =>
      settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '', code: 'MULTIPART_INVALID' }] })),
    );
    bb.on('close', () => {
      if (!fileSeen) settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'REQUIRED' }] }));
    });
    // Far over the limit (nginx allows 6 MiB; this bounds a client that reaches the app directly): answer now and stop
    // reading; the controller closes the connection with the answer.
    let received = 0;
    request.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received <= 2 * max || done) return;
      settle(err(problemOf({ code: 'FILE_TOO_LARGE' })));
      request.unpipe(bb);
      request.pause();
    });
    onRequestLost(request, () =>
      settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'UPLOAD_INTERRUPTED' }] })),
    );
    request.pipe(bb);
  });
}
