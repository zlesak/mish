import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { type ChapterContent, type ContentBlock, checkImageDataUrl } from '@mish/content';
import { checkSvgDataUrl, parseContent, sanitizeSvg } from '@mish/content/schema';
import { HtmlTooComplexError, htmlToBlocks, type ImageResolution, type SkippedItem } from './html-to-blocks';
import { ArchiveRejectedError, IMPORT_LIMITS, type ImportLimits } from './limits';
import { parseMoodleZip, readSubchapterHtml, resolveArchivePath, type ParsedSubChapter } from './moodle-zip-parser';
import { ZipArchive, type ZipEntry, type ZipSource } from './zip';

// The Moodle import as a pure pipeline over a stored archive (no database, no HTTP): bounded ZIP → manifest → one page
// at a time → v1 blocks → parseContent. The result is the new chapter's name, its sanitized content and the summary
// (common.yaml MoodleImportSummary without chapterId, which the service adds). Each subchapter becomes a level-1
// heading (CH-015) followed by its page; page headings move one level down (decision on M2-11).

export interface ImportSummary {
  readonly subchapters: number;
  readonly images: number;
  readonly skipped: readonly SkippedItem[];
}

export interface ImportedChapter {
  readonly name: string;
  readonly content: ChapterContent;
  readonly summary: ImportSummary;
}

/**
 * Stores one image of the import as a chapter image file (ADR 0007 R58, V11-5) and returns its id, or why it is not
 * stored. The service passes it (the job's database, the chapter owner as uploader); without it the importer keeps
 * data URLs (the pure pipeline of the unit tests). `svg`: the bytes are the whitelisted SVG.
 */
export type StoreImportImage = (
  bytes: Buffer,
  mime: string,
) => Promise<{ readonly imageId: string } | { readonly skip: SkippedItem }>;

/** Placeholder `file.url` of a stored image while the pages are converted; replaced by `file.imageId` at the end. */
const STORED = 'mish-image:';

/**
 * #978: no page of the book could be taken over (each was left out, or nothing but its name would come), so there is
 * nothing to write – neither a new chapter nor a change of an existing one. A page empty in the book gives its name as
 * a subchapter, which counts for something only where `emptyPagesCount`.
 */
export class NothingImportedError extends Error {
  constructor(readonly skipped: readonly SkippedItem[]) {
    super('no page of the book could be taken over');
    this.name = 'NothingImportedError';
  }
}

/**
 * Pages tried that did not fit the document. Past them the rest is listed unread, so a huge book ends with what it has
 * instead of running into the read limit or the conversion deadline.
 */
const MAX_PAGES_OVER_DOCUMENT = 10;

/** At most this many `skipped` items reach the summary (the result stays small); the rest is counted. */
export const MAX_SKIPPED_ITEMS = 200;

const MIME: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};
const MB = 1024 * 1024;
const extension = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;
const dirname = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
/** At most 200 units, as a chapter's name may have, without half of a character at the end. */
const cut = (name: string) => name.slice(0, 200).replace(/[\ud800-\udbff]$/, '');
const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function importMoodleArchive(
  source: ZipSource,
  options: {
    fileName?: string;
    signal?: AbortSignal;
    limits?: ImportLimits;
    storeImage?: StoreImportImage;
    /** False where the import replaces a content: names alone must not take its place. Default true. */
    emptyPagesCount?: boolean;
  } = {},
): Promise<ImportedChapter> {
  const limits = options.limits ?? IMPORT_LIMITS;
  const signal = options.signal;
  const archive = await ZipArchive.open(source, limits);
  const parsed = await parseMoodleZip(archive, { signal, limits });
  if (parsed.subChapters.length === 0) throw new ArchiveRejectedError('noContent', 'no subchapter with a page');

  const blocks: ContentBlock[] = [];
  const skipped: SkippedItem[] = parsed.skipped.map((s) => ({ ...s }));
  let counter = 0;
  const nextId = () => `moodle-${(++counter).toString(36)}`;
  let imageBudget = limits.imagesInDocumentBytes;
  let images = 0;
  let subchapters = 0;
  /** The pages whose heading stays: with their content, or empty in the book (nothing left out). */
  const takenOver: {
    readonly headingId: string;
    readonly blocks: readonly ContentBlock[];
    readonly page: { readonly source: string; readonly params?: { readonly title: string } };
  }[] = [];
  /** UTF-8 JSON bytes of the blocks so far (headings counted roughly by their text). */
  let documentBytes = 0;
  let overDocument = 0;
  /** Pages already reported as PAGE_ENCODING: several items may use one. */
  const unsurePages = new Set<string>();
  /** Data URLs already built in this import, by archive entry (an image used twice is read once). */
  const built = new Map<string, string>();
  /** Images refused after reading, by archive entry: a repeat is the same skip without another read (F4). */
  const refused = new Map<string, SkippedItem>();

  const resolverFor =
    (sub: ParsedSubChapter) =>
    async (src: string): Promise<ImageResolution> => {
      signal?.throwIfAborted();
      const path = resolveArchivePath(dirname(sub.htmlPath), src);
      // As the old upload component did, an image of the resource also matches by its file name.
      const name = path?.slice(path.lastIndexOf('/') + 1) ?? '';
      const entry: ZipEntry | undefined =
        (path === null ? undefined : archive.entries.get(path)) ?? sub.images.get(name);
      const source_ = entry?.name ?? src.slice(0, 200);
      if (entry === undefined) return { skip: { code: 'MISSING_IMAGE', source: source_ } };
      const ext = extension(entry.name);
      const mime = Object.hasOwn(MIME, ext) ? MIME[ext] : undefined;
      // BMP (and anything else) is not converted (decision D3): the teacher adds it in the editor as PNG.
      if (mime === undefined)
        return { skip: { code: 'IMAGE_UNSUPPORTED_TYPE', source: source_, params: { type: ext } } };
      const cap = mime === 'image/svg+xml' ? limits.svgBytes : limits.imageBytes;
      if (entry.uncompressedSize > cap)
        return { skip: { code: 'IMAGE_TOO_LARGE', source: source_, params: { maxMegabytes: cap / MB } } };
      const known = refused.get(entry.name);
      if (known) return { skip: known };
      const refuse = (skip: SkippedItem): ImageResolution => (refused.set(entry.name, skip), { skip });
      const cached = built.get(entry.name);
      // The document budget is charged per use (each use is a copy in the stored JSON), checked before reading.
      const cost = cached?.length ?? base64Length(entry.uncompressedSize) + 40;
      if (cost > imageBudget) return { skip: { code: 'CONTENT_LIMIT', source: source_, params: { reason: 'images' } } };
      let url = cached;
      if (url === undefined) {
        const bytes = await archive.read(entry, cap, signal);
        if (mime === 'image/svg+xml') {
          let text: string;
          try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          } catch {
            return refuse({ code: 'SVG_REJECTED', source: source_ });
          }
          // CH-027, #115: only the whitelisted SVG is stored, and shown only through <img>.
          const clean = sanitizeSvg(text);
          if (clean === null || Buffer.byteLength(clean) > limits.svgBytes)
            return refuse({ code: 'SVG_REJECTED', source: source_ });
          if (clean !== text) skipped.push({ code: 'SVG_SANITIZED', source: source_ });
          url = `data:image/svg+xml;base64,${Buffer.from(clean, 'utf8').toString('base64')}`;
        } else {
          url = `data:${mime};base64,${bytes.toString('base64')}`;
        }
        // The server's full check: for SVG the whitelist's canonical form as well (F7).
        const problem = checkImageDataUrl(url) ?? (mime === 'image/svg+xml' ? checkSvgDataUrl(url) : null);
        if (problem !== null) return refuse({ code: 'IMAGE_INVALID', source: source_, params: { problem } });
        if (options.storeImage) {
          // R58: a file instead of a data URL; the document then carries only its id (charged once, by its bytes).
          const stored = await options.storeImage(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'), mime);
          if ('skip' in stored) return refuse({ ...stored.skip, source: source_ });
          url = `${STORED}${stored.imageId}`;
        }
        built.set(entry.name, url);
      }
      imageBudget -= url.length;
      return { url };
    };

  for (const sub of parsed.subChapters) {
    signal?.throwIfAborted();
    if (blocks.length >= limits.blocks) {
      skipped.push({ code: 'CONTENT_LIMIT', source: sub.htmlPath, params: { reason: 'blocks' } });
      break;
    }
    if (overDocument >= MAX_PAGES_OVER_DOCUMENT) {
      skipped.push({ code: 'CONTENT_LIMIT', source: sub.htmlPath, params: { reason: 'document' } });
      continue;
    }
    const body = await readSubchapterHtml(archive, sub, {
      signal,
      limits,
      onUnsureEncoding: () => {
        if (unsurePages.has(sub.htmlPath)) return;
        unsurePages.add(sub.htmlPath);
        skipped.push({ code: 'PAGE_ENCODING', source: sub.htmlPath });
      },
    });
    if (body === null) {
      skipped.push({ code: 'HTML_TOO_LARGE', source: sub.htmlPath, params: { maxMegabytes: limits.htmlBytes / MB } });
      continue;
    }
    const title = sub.title.trim() || (sub.htmlPath.split('/').pop() ?? '').replace(/\.[^.]+$/, '') || '—';
    const heading = escapeText(title.slice(0, 500));
    const headingId = nextId();
    blocks.push({ id: headingId, type: 'header', data: { text: heading, level: 1 } });
    const headingBytes = Buffer.byteLength(heading) + 80;
    documentBytes += headingBytes;
    subchapters++;
    const named = sub.title.trim() ? { title: sub.title.trim().slice(0, 500) } : undefined;
    const thisPage = { source: sub.htmlPath, ...(named ? { params: named } : {}) };
    /** A page left out leaves no trace of itself in the content. */
    const leaveOut = () => {
      blocks.pop(); // its subchapter heading
      subchapters--;
      documentBytes -= headingBytes;
    };
    try {
      const page = await htmlToBlocks(body, {
        headingOffset: 1,
        resolveImage: resolverFor(sub),
        nextId,
        blocksLeft: () => limits.blocks - blocks.length,
        source: sub.htmlPath,
        limits,
      });
      // The whole document stays within what a save accepts (CONTENT_LIMITS.documentBytes minus room for the
      // envelope): a page that would push it over is left out (CONTENT_LIMIT), never a document the save refuses.
      const pageBytes = Buffer.byteLength(JSON.stringify(page.blocks));
      if (documentBytes + pageBytes > limits.documentBytes) {
        skipped.push({ code: 'CONTENT_LIMIT', source: sub.htmlPath, params: { reason: 'document' } });
        leaveOut();
        overDocument++;
      } else {
        // Only the heading would come, because what the page has is left out: the list then names the page.
        if (page.blocks.length === 0 && page.skipped.length > 0) {
          skipped.push(...page.skipped.map((s) => (named ? { ...s, params: { ...s.params, ...named } } : s)));
          leaveOut();
        } else {
          skipped.push(...page.skipped);
          documentBytes += pageBytes;
          blocks.push(...page.blocks);
          images += page.images;
          takenOver.push({ headingId, blocks: page.blocks, page: thisPage });
        }
      }
    } catch (e) {
      if (!(e instanceof HtmlTooComplexError)) throw e;
      leaveOut();
      skipped.push({ code: 'HTML_TOO_COMPLEX', source: sub.htmlPath });
    }
    // One page at a time; let other requests run between pages.
    await yieldToLoop();
  }
  const pageOf = new Map(takenOver.flatMap((p) => p.blocks.map((b) => [b.id, p.page] as const)));
  const stored = options.storeImage
    ? await storedImages(blocks, options.storeImage, (id, skip) => {
        const page = pageOf.get(id);
        skipped.push({ ...page, ...skip, params: { ...skip.params, ...page?.params } });
      })
    : blocks;
  // Asked after the pictures are stored: one that cannot be leaves its page without it.
  const kept = new Set(stored.map((b) => b.id));
  const lost = new Set(
    takenOver.filter((p) => p.blocks.length > 0 && !p.blocks.some((b) => kept.has(b.id))).map((p) => p.headingId),
  );
  subchapters -= lost.size;
  const counted = takenOver.filter(
    (p) => !lost.has(p.headingId) && (options.emptyPagesCount !== false || p.blocks.length > 0),
  );
  const titled = withTitles(skipped, parsed.subChapters);
  if (counted.length === 0) throw new NothingImportedError(summarize(titled));

  const content = parseContent({ blocks: stored.filter((b) => !lost.has(b.id)) });
  // The converter only emits what the schema accepts; a refusal here is a bug, never stored.
  if (!content.ok) throw new ArchiveRejectedError('invalidArchive', `content: ${JSON.stringify(content.errors[0])}`);
  const name =
    cut(parsed.chapterTitle?.trim() || parsed.subChapters[0]?.title.trim() || '') ||
    cut((options.fileName ?? '').replace(/\.zip$/i, '').trim()) ||
    'Import z Moodle';
  return { name, content: content.content, summary: { subchapters, images, skipped: summarize(titled) } };
}

/** What concerns a page is named by the page's title in the book, where it has one. */
function withTitles(items: readonly SkippedItem[], pages: readonly ParsedSubChapter[]): SkippedItem[] {
  const titles = new Map<string, string>();
  for (const page of pages) {
    const title = page.title.trim().slice(0, 500);
    if (title && !titles.has(page.htmlPath)) titles.set(page.htmlPath, title);
  }
  return items.map((item) => {
    const title = item.source === undefined ? undefined : titles.get(item.source);
    return title === undefined ? item : { ...item, params: { ...item.params, title } };
  });
}

/**
 * R58: image blocks by id. The archive's images already are files (placeholder URL); a data URL written inline in a
 * page's HTML becomes one here. An inline image that cannot be stored is left out and reported, like an archive image.
 */
async function storedImages(
  blocks: readonly ContentBlock[],
  store: StoreImportImage,
  report: (blockId: string, skip: SkippedItem) => void,
): Promise<ContentBlock[]> {
  const inline = new Map<string, string | null>();
  const out: ContentBlock[] = [];
  for (const block of blocks) {
    if (block.type !== 'image' || !('url' in block.data.file)) {
      out.push(block);
      continue;
    }
    const url = block.data.file.url;
    let imageId: string | null;
    if (url.startsWith(STORED)) imageId = url.slice(STORED.length);
    else {
      if (!inline.has(url)) {
        const mime = /^data:([^;,]+)/.exec(url)?.[1] ?? '';
        const stored = await store(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'), mime);
        if ('skip' in stored) report(block.id, stored.skip);
        inline.set(url, 'imageId' in stored ? stored.imageId : null);
      }
      imageId = inline.get(url)!;
    }
    if (imageId !== null) out.push({ ...block, data: { ...block.data, file: { imageId } } });
  }
  return out;
}

/** The list is cut at MAX_SKIPPED_ITEMS with a count of the rest (pages already count their archive links). */
function summarize(items: readonly SkippedItem[]): SkippedItem[] {
  if (items.length <= MAX_SKIPPED_ITEMS) return [...items];
  return [
    ...items.slice(0, MAX_SKIPPED_ITEMS),
    { code: 'MORE_SKIPPED', params: { count: items.length - MAX_SKIPPED_ITEMS } },
  ];
}
