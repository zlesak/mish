import { MAX_IMAGE_BYTES, MAX_SVG_BYTES } from '@mish/content';
import { CONTENT_LIMITS } from '@mish/content/schema';

// Limits of the Moodle import (#115, CH-024…028). Every allocation the archive can drive has a cap here, charged
// before the bytes are read, so the memory and CPU of one import are bounded by these numbers and not by anything
// the file declares. The audit table in runs-m2/M2-11.md (and docs/security/threat-model.md T-B7-06) derives the
// bound from them. One import runs at a time per process (operation kind concurrency 1).

const KiB = 1024;
const MiB = 1024 * KiB;

export const IMPORT_LIMITS = Object.freeze({
  /** The uploaded archive (nfr.md: 150 MB, same as a model file); nginx lets 151 MiB through. */
  archiveBytes: 150 * MiB,
  /** Entries in the central directory, checked against the end record before any entry is read (10,000 → refused). */
  entries: 2000,
  /** The whole central directory, read in one piece. 2000 entries with 512 B names fit easily. */
  centralDirectoryBytes: 2 * MiB,
  /** One entry name (bytes); longer = unsafePath. */
  nameBytes: 512,
  /** Path segments of one entry name (depth). */
  pathDepth: 16,
  /** Sum of the declared uncompressed sizes of all entries (what clamd and a careless reader would unpack). */
  declaredTotalBytes: 512 * MiB,
  /** Declared compression ratio of one entry, checked above `ratioFloorBytes` (a 42.zip-style bomb). */
  compressionRatio: 100,
  ratioFloorBytes: 1 * MiB,
  /**
   * Bytes read over the whole import: each read of an entry charges max(declared uncompressed, compressed), so neither
   * a header that declares 0 nor a long stream of empty deflate blocks reads for free (DEVCR-M2-11 F3).
   */
  readTotalBytes: 64 * MiB,
  /** imsmanifest.xml (decompressed). */
  manifestBytes: 512 * KiB,
  /** Elements in the manifest and their nesting depth (saxes, streaming). */
  manifestElements: 50_000,
  manifestDepth: 64,
  /** Items converted into subchapters. */
  subchapters: 500,
  /** One HTML page (decompressed); larger = skipped as HTML_TOO_LARGE. Moodle book pages are tens of kB. */
  htmlBytes: 1 * MiB,
  /** Nodes (elements, text, comments) parse5 may create for one page, and their depth; more = HTML_TOO_COMPLEX. */
  htmlNodes: 20_000,
  htmlDepth: 256,
  /** One raster image (PNG, JPEG, GIF, WebP) and one SVG, decoded: the @mish/content limits. */
  imageBytes: MAX_IMAGE_BYTES,
  svgBytes: MAX_SVG_BYTES,
  /**
   * Bytes (as base64) of the distinct images of one import. Since v1.1 (R58) images are stored as files and the
   * document holds only ids, so this bounds the work and storage of one import, not the document; images past it are
   * skipped (CONTENT_LIMIT). Without `storeImage` (the pure pipeline) it bounds the data URLs as before.
   */
  imagesInDocumentBytes: 12 * MiB,
  /**
   * UTF-8 JSON of the whole new document as stored (images as ids): CONTENT_LIMITS.documentBytes (2 MiB) minus 64 KiB
   * for the chapter envelope, so the save never refuses an import; pages past it are skipped (CONTENT_LIMIT `document`).
   */
  documentBytes: CONTENT_LIMITS.documentBytes - 64 * KiB,
  /** Blocks of the new chapter (CONTENT_LIMITS.blocks); later ones are skipped (CONTENT_LIMIT). */
  blocks: CONTENT_LIMITS.blocks,
});

export type ImportLimits = { readonly [K in keyof typeof IMPORT_LIMITS]: number };

/** Why an archive is refused (`ARCHIVE_REJECTED` `params.reason`, docs/api/README.md table Chyby). */
export type ArchiveRejectReason =
  | 'empty'
  | 'notMoodleExport'
  | 'tooLarge'
  | 'tooManyFiles'
  | 'unsafePath'
  | 'encrypted'
  | 'invalidArchive'
  | 'noContent'
  | 'tooComplex';

/** A refused archive: the operation ends `failed` with ARCHIVE_REJECTED and this reason. Never retried. */
export class ArchiveRejectedError extends Error {
  constructor(
    readonly reason: ArchiveRejectReason,
    detail: string,
  ) {
    super(`archive rejected (${reason}): ${detail}`);
    this.name = 'ArchiveRejectedError';
  }
}
