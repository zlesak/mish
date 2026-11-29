import { Readable } from 'node:stream';
import { createInflateRaw, crc32 } from 'node:zlib';
import { ArchiveRejectedError, IMPORT_LIMITS, type ImportLimits } from './limits';

// A ZIP reader of our own for untrusted archives (#115). It never unpacks to disk and never trusts a header alone:
// - the end record and the central directory are read with fixed caps (64 KiB tail, `centralDirectoryBytes`), the
//   entry count is checked before any entry is parsed, ZIP64 and multi-disk archives are refused;
// - every name is checked (no `..`, no absolute or drive paths, no backslashes, no NUL, depth cap) and symlinks,
//   encrypted entries and unknown compression methods refuse the archive;
// - declared sizes are checked (sum, ratio per entry) and entries may not overlap (the "better zip bomb");
// - an entry is inflated only when the import needs it, into a buffer of its declared size, which must be within the
//   caller's cap. The real decompressed bytes are counted while streaming: one byte more than declared aborts
//   (tooLarge), fewer or a CRC mismatch refuses the archive. The local header must agree with the central directory.
// Memory per read = the declared size (≤ the caller's cap) + zlib's window; CPU = linear in the bytes read.

/** Random access to the stored archive (GridFS in production, a Buffer in tests). */
export interface ZipSource {
  readonly size: number;
  /** Exactly `length` bytes at `offset` (small reads only: headers, the central directory). */
  read(offset: number, length: number): Promise<Buffer>;
  /** A stream of exactly `length` bytes at `offset`. */
  stream(offset: number, length: number): Readable;
}

export const bufferSource = (buffer: Buffer): ZipSource => ({
  size: buffer.length,
  read: async (offset, length) => buffer.subarray(offset, offset + length),
  stream: (offset, length) => Readable.from([buffer.subarray(offset, offset + length)]),
});

export interface ZipEntry {
  /** Normalised path inside the archive (checked: relative, no `..`). */
  readonly name: string;
  readonly method: 0 | 8;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localOffset: number;
  /** The raw name bytes (the local header must repeat them). */
  readonly rawName: Buffer;
  /** Where the next entry (or the central directory) starts: this entry's data must end before it. */
  readonly boundary: number;
}

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CDH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const EOCD_SIZE = 22;
const MAX_COMMENT = 0xffff;

const reject = (reason: ConstructorParameters<typeof ArchiveRejectedError>[0], detail: string): never => {
  throw new ArchiveRejectedError(reason, detail);
};

/** Decodes an entry name: UTF-8 when flagged (or valid), else Latin-1 (CP437 names only in ancient tools). */
function decodeName(raw: Buffer, utf8Flag: boolean): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    if (utf8Flag) return reject('unsafePath', 'name is not UTF-8');
    return raw.toString('latin1');
  }
}

/** A relative path inside the archive, or a refusal (zip slip). Directory entries end with `/`. */
export function checkEntryName(name: string, limits: Pick<ImportLimits, 'pathDepth'> = IMPORT_LIMITS): string {
  // eslint-disable-next-line no-control-regex -- control characters in a name are what it refuses
  if (name === '' || /[\u0000-\u001f\u007f\\]/.test(name)) reject('unsafePath', 'control character or backslash');
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) reject('unsafePath', 'absolute path');
  const segments = name.replace(/\/$/, '').split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) reject('unsafePath', 'dot or empty segment');
  if (segments.length > limits.pathDepth) reject('unsafePath', 'too deep');
  return name;
}

export class ZipArchive {
  /** Bytes read so far over this archive (readTotalBytes): max(declared, compressed) per read. */
  private readBytes = 0;

  private constructor(
    private readonly source: ZipSource,
    private readonly limits: ImportLimits,
    /** File entries by name (directories left out). */
    readonly entries: ReadonlyMap<string, ZipEntry>,
  ) {}

  static async open(source: ZipSource, limits: ImportLimits = IMPORT_LIMITS): Promise<ZipArchive> {
    const size = source.size;
    if (size > limits.archiveBytes) reject('tooLarge', 'archive over the upload limit');
    if (size < EOCD_SIZE) reject('notMoodleExport', 'not a ZIP archive');
    const tailLength = Math.min(size, EOCD_SIZE + MAX_COMMENT);
    const tailStart = size - tailLength;
    const tail = await source.read(tailStart, tailLength);
    // The end record whose comment runs exactly to the end of the file, searched from the end.
    let at = -1;
    for (let i = tailLength - EOCD_SIZE; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG && tail.readUInt16LE(i + 20) === tailLength - i - EOCD_SIZE) {
        at = i;
        break;
      }
    }
    if (at === -1) reject('notMoodleExport', 'no end of central directory record');
    const eocdOffset = tailStart + at;
    if (at >= 20 && tail.readUInt32LE(at - 20) === ZIP64_LOCATOR_SIG) reject('invalidArchive', 'ZIP64');
    const disk = tail.readUInt16LE(at + 4);
    const cdDisk = tail.readUInt16LE(at + 6);
    const onDisk = tail.readUInt16LE(at + 8);
    const count = tail.readUInt16LE(at + 10);
    const cdSize = tail.readUInt32LE(at + 12);
    const cdOffset = tail.readUInt32LE(at + 16);
    // 0xffff entries is the ZIP64 marker, but to a teacher it means "too many files" (NIT-4).
    if (count === 0xffff) reject('tooManyFiles', 'ZIP64 entry count');
    if (cdSize === 0xffffffff || cdOffset === 0xffffffff) reject('invalidArchive', 'ZIP64');
    if (disk !== 0 || cdDisk !== 0 || onDisk !== count) reject('invalidArchive', 'multi-disk archive');
    // The count is checked before a single entry is parsed (10,000 files → refused without reading them).
    if (count > limits.entries) reject('tooManyFiles', `${count} entries`);
    if (cdSize > limits.centralDirectoryBytes) reject('tooManyFiles', 'central directory too large');
    if (cdOffset + cdSize > eocdOffset) reject('invalidArchive', 'central directory outside the archive');
    const cd = await source.read(cdOffset, cdSize);

    interface Raw {
      name: string;
      directory: boolean;
      method: number;
      crc32: number;
      compressedSize: number;
      uncompressedSize: number;
      localOffset: number;
      rawName: Buffer;
    }
    const raws: Raw[] = [];
    const names = new Set<string>();
    let declaredTotal = 0;
    let p = 0;
    for (let k = 0; k < count; k++) {
      if (p + 46 > cdSize || cd.readUInt32LE(p) !== CDH_SIG) reject('invalidArchive', 'broken central directory');
      const madeBy = cd.readUInt16LE(p + 4);
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const compressedSize = cd.readUInt32LE(p + 20);
      const uncompressedSize = cd.readUInt32LE(p + 24);
      const nameLength = cd.readUInt16LE(p + 28);
      const extraLength = cd.readUInt16LE(p + 30);
      const commentLength = cd.readUInt16LE(p + 32);
      const startDisk = cd.readUInt16LE(p + 34);
      const external = cd.readUInt32LE(p + 38);
      const localOffset = cd.readUInt32LE(p + 42);
      const next = p + 46 + nameLength + extraLength + commentLength;
      if (next > cdSize) reject('invalidArchive', 'broken central directory');
      if (nameLength > limits.nameBytes) reject('unsafePath', 'name too long');
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff)
        reject('invalidArchive', 'ZIP64');
      if (startDisk !== 0) reject('invalidArchive', 'multi-disk archive');
      // Traditional (bit 0) or strong (bit 6) encryption, or the AES method: refused, never guessed.
      if ((flags & 0x41) !== 0 || method === 99) reject('encrypted', 'encrypted entry');
      const rawName = cd.subarray(p + 46, p + 46 + nameLength);
      const name = checkEntryName(decodeName(rawName, (flags & 0x800) !== 0), limits);
      // Symlinks (Unix mode in the high half of the external attributes) are never followed: refused.
      const host = madeBy >> 8;
      if ((host === 3 || host === 19) && ((external >>> 16) & 0o170000) === 0o120000) reject('unsafePath', 'symlink');
      if (names.has(name)) reject('invalidArchive', 'duplicate name');
      names.add(name);
      const directory = name.endsWith('/');
      if (!directory) {
        if (method !== 0 && method !== 8) reject('invalidArchive', `compression method ${method}`);
        if (method === 0 && compressedSize !== uncompressedSize) reject('invalidArchive', 'stored size mismatch');
        // A 42.zip-style entry: far more out than in.
        if (
          uncompressedSize > limits.ratioFloorBytes &&
          uncompressedSize > limits.compressionRatio * Math.max(compressedSize, 1)
        )
          reject('tooLarge', 'compression ratio');
        declaredTotal += uncompressedSize;
        if (declaredTotal > limits.declaredTotalBytes) reject('tooLarge', 'declared uncompressed size');
      }
      raws.push({
        name,
        directory,
        method,
        crc32: crc,
        compressedSize,
        uncompressedSize,
        localOffset,
        rawName: Buffer.from(rawName),
      });
      p = next;
    }
    if (p !== cdSize) reject('invalidArchive', 'central directory size mismatch');

    // Entries may not overlap (each one's data ends before the next local header): no entry can reuse another's bytes.
    const byOffset = raws.filter((r) => !r.directory).sort((a, b) => a.localOffset - b.localOffset);
    const entries = new Map<string, ZipEntry>();
    byOffset.forEach((r, i) => {
      const boundary = byOffset[i + 1]?.localOffset ?? cdOffset;
      if (r.localOffset + 30 + r.rawName.length + r.compressedSize > boundary) reject('invalidArchive', 'overlap');
      entries.set(r.name, {
        name: r.name,
        method: r.method as 0 | 8,
        crc32: r.crc32,
        compressedSize: r.compressedSize,
        uncompressedSize: r.uncompressedSize,
        localOffset: r.localOffset,
        rawName: r.rawName,
        boundary,
      });
    });
    return new ZipArchive(source, limits, entries);
  }

  /**
   * The decompressed bytes of an entry whose declared size is at most `cap` (the caller skips larger ones before
   * calling). The buffer has the declared size; the stream is cut at one byte more (tooLarge).
   */
  async read(entry: ZipEntry, cap: number, signal?: AbortSignal): Promise<Buffer> {
    const size = entry.uncompressedSize;
    if (size > cap) reject('tooLarge', `entry ${entry.name} over its cap`);
    // Charged before any byte is read, with the larger of what is streamed and what comes out (F3).
    const cost = Math.max(size, entry.compressedSize);
    if (this.readBytes + cost > this.limits.readTotalBytes) reject('tooLarge', 'read total');
    this.readBytes += cost;
    const local = await this.source.read(entry.localOffset, 30);
    if (local.length < 30 || local.readUInt32LE(0) !== LFH_SIG) reject('invalidArchive', 'local header');
    const flags = local.readUInt16LE(6);
    const method = local.readUInt16LE(8);
    const nameLength = local.readUInt16LE(26);
    const extraLength = local.readUInt16LE(28);
    if (method !== entry.method || (flags & 0x41) !== 0 || nameLength !== entry.rawName.length)
      reject('invalidArchive', 'local header disagrees with the central directory');
    const localName = await this.source.read(entry.localOffset + 30, nameLength);
    if (!localName.equals(entry.rawName)) reject('invalidArchive', 'local name disagrees with the central directory');
    const start = entry.localOffset + 30 + nameLength + extraLength;
    if (start + entry.compressedSize > entry.boundary) reject('invalidArchive', 'entry data overlaps');

    const out = Buffer.allocUnsafe(size);
    let written = 0;
    const input = this.source.stream(start, entry.compressedSize);
    const stream: Readable = entry.method === 8 ? input.pipe(createInflateRaw({ chunkSize: 64 * 1024 })) : input;
    try {
      await new Promise<void>((resolve, reject_) => {
        const fail = (e: unknown) => {
          signal?.removeEventListener('abort', onAbort);
          input.destroy();
          stream.destroy();
          reject_(e);
        };
        const onAbort = () => fail(signal?.reason ?? new Error('aborted'));
        if (signal?.aborted) return onAbort();
        signal?.addEventListener('abort', onAbort, { once: true });
        input.on('error', fail);
        stream.on('error', (e) => fail(new ArchiveRejectedError('invalidArchive', `inflate: ${(e as Error).message}`)));
        stream.on('data', (chunk: Buffer) => {
          // Real bytes, not the header: one byte past the declared size stops the stream (a lying bomb).
          if (written + chunk.length > size)
            return fail(new ArchiveRejectedError('tooLarge', `entry ${entry.name} inflates past its declared size`));
          chunk.copy(out, written);
          written += chunk.length;
        });
        stream.on('end', () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        });
      });
    } finally {
      signal?.throwIfAborted();
    }
    if (written !== size) reject('invalidArchive', `entry ${entry.name} shorter than declared`);
    if (crc32(out) >>> 0 !== entry.crc32 >>> 0) reject('invalidArchive', `entry ${entry.name} CRC mismatch`);
    return out;
  }
}
