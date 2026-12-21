import { crc32, deflateRawSync } from 'node:zlib';

// Test-only ZIP writer (in tests/, so never part of the build, which compiles src/ only). It writes what a normal tool
// writes, and every field can be overridden so the tests can craft hostile archives: lying sizes, symlinks,
// encrypted flags, overlapping entries, absolute and `..` names, many entries.

export interface FixtureEntry {
  readonly name: string;
  readonly data?: Buffer | string;
  /** 0 = stored, 8 = deflate (default). */
  readonly method?: number;
  /** Overrides of the written fields (both headers unless `localName` is given). */
  readonly declaredSize?: number;
  readonly declaredCompressedSize?: number;
  readonly crc?: number;
  readonly flags?: number;
  /** Unix mode in the external attributes (e.g. 0o120777 for a symlink). */
  readonly unixMode?: number;
  readonly localName?: string;
  /** Pre-compressed data (written as is; `data` is then only used for the CRC unless `crc` is set). */
  readonly raw?: Buffer;
}

export interface FixtureOptions {
  /** Entry count written in the end record (default: the real count). */
  readonly declaredCount?: number;
  /** Local header offset of entry i in the central directory (to make entries overlap). */
  readonly offsetOf?: (i: number, real: number) => number;
  readonly zip64Locator?: boolean;
}

export function buildZip(entries: readonly FixtureEntry[], options: FixtureOptions = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  entries.forEach((e, i) => {
    const data = typeof e.data === 'string' ? Buffer.from(e.data, 'utf8') : (e.data ?? Buffer.alloc(0));
    const method = e.method ?? (e.name.endsWith('/') ? 0 : 8);
    const body = e.raw ?? (method === 8 ? deflateRawSync(data, { level: 9 }) : data);
    const crc = e.crc ?? crc32(data) >>> 0;
    const name = Buffer.from(e.name, 'utf8');
    const localName = Buffer.from(e.localName ?? e.name, 'utf8');
    const flags = (e.flags ?? 0) | 0x800;
    const size = e.declaredSize ?? data.length;
    const csize = e.declaredCompressedSize ?? body.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(csize, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(localName.length, 26);
    locals.push(local, localName, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(csize, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((e.unixMode ?? (e.name.endsWith('/') ? 0o40755 : 0o100644)) << 16) >>> 0, 38);
    central.writeUInt32LE(options.offsetOf ? options.offsetOf(i, offset) : offset, 42);
    centrals.push(central, name);
    offset += 30 + localName.length + body.length;
  });
  const cd = Buffer.concat(centrals);
  const parts = [...locals, cd];
  if (options.zip64Locator) {
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    parts.push(locator);
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  const count = options.declaredCount ?? entries.length;
  eocd.writeUInt16LE(Math.min(count, 0xffff), 8);
  eocd.writeUInt16LE(Math.min(count, 0xffff), 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  parts.push(eocd);
  return Buffer.concat(parts);
}

/** A manifest in the shape of the old tests (one organization, items, resources with files). */
export function manifest(options: {
  title?: string | null;
  items: readonly { id?: string; ref?: string; title: string; children?: string }[];
  resources: readonly { id: string; href: string; base?: string; files?: readonly string[] }[];
}): string {
  const items = options.items
    .map(
      (it, i) =>
        `<item identifier="${it.id ?? `i${i + 1}`}"${it.ref ? ` identifierref="${it.ref}"` : ''}><title>${it.title}</title>${it.children ?? ''}</item>`,
    )
    .join('\n');
  const resources = options.resources
    .map(
      (r) =>
        `<resource identifier="${r.id}" href="${r.href}"${r.base === undefined ? '' : ` xml:base="${r.base}"`}>` +
        (r.files ?? []).map((f) => `<file href="${f}"/>`).join('') +
        '</resource>',
    )
    .join('\n');
  const title = options.title === null ? '' : `<title>${options.title ?? 'Chapter'}</title>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<manifest><organizations><organization>${title}
${items}
</organization></organizations><resources>
${resources}
</resources></manifest>`;
}

/**
 * A raw deflate stream of about `bytes` bytes that decodes to nothing: empty stored blocks (5 B each) and a final empty
 * fixed block (DEVCR-M2-11 `emptyDeflate`, the shape of reread-*.zip).
 */
export function emptyDeflate(bytes: number): Buffer {
  const block = Buffer.from([0x00, 0x00, 0x00, 0xff, 0xff]);
  const count = Math.max(0, Math.floor((bytes - 2) / block.length));
  return Buffer.concat([Buffer.alloc(count * block.length).fill(block), Buffer.from([0x03, 0x00])]);
}

/** 1×1 PNG, GIF and a small SVG (low-entropy test values). */
export const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
export const GIF_1PX = Buffer.from('R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=', 'base64');
export const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

/** A small Moodle book: two chapters, an image, an SVG with a script, a video, an H5P iframe and a link to an image. */
export function bookArchive(): Buffer {
  const m = manifest({
    title: 'Kosti lebky',
    items: [
      { ref: 'r1', title: 'Mozkovna' },
      { ref: 'r2', title: 'Obličejová část' },
    ],
    resources: [
      { id: 'r1', href: 'index.html', base: '1', files: ['1/lebka.png', '1/schema.svg'] },
      { id: 'r2', href: 'index.html', base: '2', files: ['2/celist.gif'] },
    ],
  });
  const page1 = `<html><head><title>x</title><script>alert(1)</script></head><body>
<h1 id="header">Mozkovna</h1>
<p>Mozkovna chrání <strong>mozek</strong>.<script>alert(2)</script></p>
<h2>Kosti</h2>
<ul><li>Čelní</li><li>Temenní<ul><li>pár</li></ul></li></ul>
<p><img src="lebka.png" alt="Lebka zepředu" onerror="alert(3)"> Obr. 1</p>
<p><img src="schema.svg" alt="Schéma"></p>
<p><a href="lebka.png">Otevřít obrázek</a> a <a href="javascript:alert(4)">klik</a> a <a href="https://example.org/x">web</a></p>
<video src="video.mp4"></video>
</body></html>`;
  const page2 = `<html><body><h1 id="header">Obličejová část</h1>
<p>Dolní čelist.</p><p><img src="celist.gif" alt="Čelist"></p>
<iframe src="https://moodle.example/mod/h5p/embed.php?id=1"></iframe>
<table><tr><th>Kost</th><th>Počet</th></tr><tr><td>Čelist</td><td>1</td></tr></table>
</body></html>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="alert(5)"><script>alert(6)</script><a xlink:href="javascript:alert(7)"><rect width="10" height="10"/></a><use href="https://evil.example/x.svg#a"/><circle r="4"/></svg>`;
  return buildZip([
    { name: 'imsmanifest.xml', data: m },
    { name: '1/index.html', data: page1 },
    { name: '1/lebka.png', data: PNG_1PX },
    { name: '1/schema.svg', data: svg },
    { name: '2/index.html', data: page2 },
    { name: '2/celist.gif', data: GIF_1PX },
  ]);
}
