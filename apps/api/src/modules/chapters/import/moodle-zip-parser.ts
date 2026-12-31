import { decodeDocument } from './encoding';
import { ArchiveRejectedError, IMPORT_LIMITS, type ImportLimits } from './limits';
import { parseManifest } from './manifest';
import type { ZipArchive, ZipEntry } from './zip';

// Port of the old MoodleZipParser (mishappfrontend …/common/MoodleZipParser.java, CH-024…028) onto the bounded ZIP
// reader. Differences, all for #115: nothing is read into memory up front (the old parser unpacked every entry into a
// map); an HTML page is read only when its subchapter is converted (`readSubchapterHtml`), images stay entries until
// the converter needs one; paths from the manifest are resolved inside the archive only (`..` that leaves the root
// finds nothing); `<body` and the header `<h1>` are found case-insensitively.

export interface ParsedSubChapter {
  readonly title: string;
  /** CH-028: index of the item in the manifest (from 0, skipped items keep their index). */
  readonly order: number;
  /** Archive path of the HTML page. */
  readonly htmlPath: string;
  readonly html: ZipEntry;
  /** Images of the resource by file name (CH-025, CH-027), as the old parser keyed them. */
  readonly images: ReadonlyMap<string, ZipEntry>;
}

export interface ParsedChapter {
  readonly chapterTitle: string | null;
  readonly subChapters: readonly ParsedSubChapter[];
  readonly allImages: ReadonlyMap<string, ZipEntry>;
  /** Items that became nothing (CH-028), for the import summary. */
  readonly skipped: readonly { code: string; source: string; params?: { title: string } }[];
}

export const MANIFEST = 'imsmanifest.xml';
const IMAGE_EXTENSIONS = /\.(?:png|jpe?g|gif|bmp|svg)$/i;
// eslint-disable-next-line no-control-regex -- control characters (and backslashes) make a path invalid
const UNSAFE_CHAR = /[\u0000-\u001f\\]/;

/** CH-027: images are recognised by extension (png, jpg, jpeg, gif, bmp, svg). */
export const isImageFile = (name: string): boolean => IMAGE_EXTENSIONS.test(name);

/**
 * An href from the manifest or a page resolved against a base directory inside the archive: percent-decoded, `.` and
 * `..` applied; `null` when it leaves the archive root or is not a plain relative path.
 */
export function resolveArchivePath(base: string, href: string): string | null {
  let decoded = href.split(/[?#]/, 1)[0] ?? '';
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    return null;
  }
  if (decoded === '' || /^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.startsWith('/') || UNSAFE_CHAR.test(decoded))
    return null;
  const parts: string[] = [];
  for (const segment of `${base}/${decoded}`.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(segment);
  }
  return parts.join('/');
}

/** The old xml:base + href join (`base/` + href, or href alone). */
function htmlPathOf(base: string, href: string): string {
  if (base === '') return href;
  return base.endsWith('/') ? base + href : `${base}/${href}`;
}

export async function parseMoodleZip(
  archive: ZipArchive,
  options: { signal?: AbortSignal; limits?: ImportLimits } = {},
): Promise<ParsedChapter> {
  const limits = options.limits ?? IMPORT_LIMITS;
  const manifestEntry = archive.entries.get(MANIFEST);
  // CH-024: the manifest is required.
  if (manifestEntry === undefined)
    throw new ArchiveRejectedError('notMoodleExport', 'imsmanifest.xml not found in ZIP');
  if (manifestEntry.uncompressedSize > limits.manifestBytes) throw new ArchiveRejectedError('tooLarge', 'manifest');
  const { text: xml, sure } = decodeDocument(await archive.read(manifestEntry, limits.manifestBytes, options.signal));
  const manifest = parseManifest(xml, limits);

  const find = (path: string | null): ZipEntry | undefined => (path === null ? undefined : archive.entries.get(path));
  const subChapters: ParsedSubChapter[] = [];
  const allImages = new Map<string, ZipEntry>();
  const skipped: { code: string; source: string; params?: { title: string } }[] = sure
    ? []
    : [{ code: 'PAGE_ENCODING', source: MANIFEST }];
  // One image map per resource, shared by every item that points at it, keyed by the archive entry it resolves to
  // (DEVCR-M2-11 MAJOR-3: 500 items × 8000 hrefs of one resource were 4 M map entries). At most one key per entry.
  const byResource = new Map<string, ReadonlyMap<string, ZipEntry>>();
  const imagesOf = (id: string, resource: { base: string; files: readonly string[] }) => {
    const known = byResource.get(id);
    if (known) return known;
    const images = new Map<string, ZipEntry>();
    for (const href of resource.files) {
      // The old parser looked the href up as an archive path; a href relative to xml:base is accepted too.
      const entry = find(resolveArchivePath('', href)) ?? find(resolveArchivePath(resource.base, href));
      if (entry === undefined || !isImageFile(entry.name)) continue;
      // Keyed by the entry's file name, as the old parser keyed by the href's file name (CH-025).
      const name = entry.name.slice(entry.name.lastIndexOf('/') + 1);
      images.set(name, entry);
      allImages.set(name, entry);
    }
    byResource.set(id, images);
    return images;
  };
  const named = (title: string) => {
    const name = title.trim().slice(0, 500);
    return name ? { params: { title: name } } : {};
  };
  for (const item of manifest.items) {
    // CH-028: an item without identifierref is a container, not a subchapter.
    if (item.identifierRef === '') continue;
    const resource = manifest.resources.get(item.identifierRef);
    const source = resource ? htmlPathOf(resource.base, resource.href) : item.identifierRef;
    const html = resource ? find(resolveArchivePath('', source)) : undefined;
    if (html === undefined) {
      // CH-028: a subchapter whose HTML is missing is not taken over.
      skipped.push({ code: 'MISSING_HTML', source, ...named(item.title) });
      continue;
    }
    if (subChapters.length >= limits.subchapters) {
      skipped.push({ code: 'SUBCHAPTER_LIMIT', source, ...named(item.title) });
      continue;
    }
    const images = imagesOf(item.identifierRef, resource!);
    subChapters.push({ title: item.title, order: item.order, htmlPath: html.name, html, images });
  }
  // The old parser fell back to the first <title> under the organization; with no title at all, the first subchapter.
  return { chapterTitle: manifest.title, subChapters, allImages, skipped };
}

/** The page of a subchapter as the old parser stored it: `<body>` content without the header `<h1>` (CH-025/026). */
export async function readSubchapterHtml(
  archive: ZipArchive,
  sub: ParsedSubChapter,
  options: { signal?: AbortSignal; limits?: ImportLimits; onUnsureEncoding?: () => void } = {},
): Promise<string | null> {
  const limits = options.limits ?? IMPORT_LIMITS;
  if (sub.html.uncompressedSize > limits.htmlBytes) return null;
  const bytes = await archive.read(sub.html, limits.htmlBytes, options.signal);
  const { text, sure } = decodeDocument(bytes);
  if (!sure) options.onUnsureEncoding?.();
  return extractBodyContent(text);
}

/** CH-025/026: the inside of `<body>` without the first `<h1 id="header">`; no `<body>` = the whole HTML. */
export function extractBodyContent(html: string): string {
  const start = /<body/i.exec(html);
  if (start === null) return html;
  const open = html.indexOf('>', start.index);
  if (open === -1) return html;
  const closeRe = /<\/body>/gi;
  closeRe.lastIndex = open + 1;
  const close = closeRe.exec(html);
  return removeHeaderH1(html.slice(open + 1, close === null ? html.length : close.index).trim());
}

/**
 * Removes the first `<h1>` with id="header" and the whitespace after it. Index scanning, no ambiguous regex (ReDoS),
 * and no lower-cased copy (lower-casing can change the length of the text, so indexes would drift).
 */
export function removeHeaderH1(body: string): string {
  const h1 = /<h1/gi;
  let from = 0;
  for (;;) {
    h1.lastIndex = from;
    const match = h1.exec(body);
    if (match === null) return body;
    const tagEnd = body.indexOf('>', match.index);
    if (tagEnd === -1) return body;
    const attributes = body.slice(match.index, tagEnd).toLowerCase();
    if (attributes.includes('id="header"') || attributes.includes("id='header'")) {
      const end = /<\/h1>/gi;
      end.lastIndex = tagEnd;
      const close = end.exec(body);
      if (close === null) return body;
      let after = close.index + close[0].length;
      while (after < body.length && /\s/.test(body[after]!)) after++;
      return body.slice(0, match.index) + body.slice(after);
    }
    from = tagEnd + 1;
  }
}
