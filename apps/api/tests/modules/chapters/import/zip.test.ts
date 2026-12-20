import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  ArchiveRejectedError,
  IMPORT_LIMITS,
  type ArchiveRejectReason,
} from '../../../../src/modules/chapters/import/limits';
import { bufferSource, checkEntryName, ZipArchive } from '../../../../src/modules/chapters/import/zip';
import { getEventListeners } from 'node:events';
import { buildZip, emptyDeflate, type FixtureEntry } from './zip.fixture';

// The bounded ZIP reader against hostile archives (#115). Every case is refused with a reason before anything large
// is allocated; the memory measurement of whole imports is in importer.test.ts.

const MiB = 1024 * 1024;

async function reason(promise: Promise<unknown>): Promise<ArchiveRejectReason | 'accepted'> {
  try {
    await promise;
    return 'accepted';
  } catch (e) {
    if (e instanceof ArchiveRejectedError) return e.reason;
    throw e;
  }
}
const open = (zip: Buffer) => ZipArchive.open(bufferSource(zip));
const ok: FixtureEntry = { name: 'imsmanifest.xml', data: '<manifest/>' };

describe('zip slip: names that leave the archive are refused (unsafePath)', () => {
  it.each([
    '../../etc/passwd',
    'a/../../etc/passwd',
    '/etc/passwd',
    'C:/Windows/win.ini',
    'a\\..\\..\\b',
    'a/./b',
    'a//b',
    'nul\u0000.txt',
    `${'d/'.repeat(IMPORT_LIMITS.pathDepth)}f`,
  ])('%j', async (name) => {
    expect(await reason(open(buildZip([ok, { name, data: 'x' }])))).toBe('unsafePath');
  });

  it('a symlink entry is refused, never followed', async () => {
    expect(await reason(open(buildZip([ok, { name: 'link', data: '/etc/passwd', unixMode: 0o120777 }])))).toBe(
      'unsafePath',
    );
  });

  it('a name longer than the cap is refused', async () => {
    expect(await reason(open(buildZip([ok, { name: 'a'.repeat(IMPORT_LIMITS.nameBytes + 1), data: 'x' }])))).toBe(
      'unsafePath',
    );
  });

  it('checkEntryName keeps a normal path', () => {
    expect(checkEntryName('1/obrázek lebky.png')).toBe('1/obrázek lebky.png');
    expect(checkEntryName('dir/')).toBe('dir/');
  });
});

describe('entry count: checked in the end record before any entry is parsed', () => {
  it('10,000 files → tooManyFiles', async () => {
    const entries = Array.from({ length: 10_000 }, (_, i): FixtureEntry => ({ name: `f${i}`, data: '', method: 0 }));
    expect(await reason(open(buildZip(entries)))).toBe('tooManyFiles');
  });
  it('an end record that claims 60,000 entries over a tiny directory → tooManyFiles, nothing parsed', async () => {
    expect(await reason(open(buildZip([ok], { declaredCount: 60_000 })))).toBe('tooManyFiles');
  });
  it(`${IMPORT_LIMITS.entries} files are fine`, async () => {
    const entries = Array.from({ length: IMPORT_LIMITS.entries }, (_, i): FixtureEntry => ({
      name: `f${i}`,
      data: '',
    }));
    expect((await open(buildZip(entries))).entries.size).toBe(IMPORT_LIMITS.entries);
  });
});

describe('zip bombs', () => {
  it('42.zip-style: 64 MiB of zeros in ~64 kB (declared honestly) → tooLarge by the compression ratio', async () => {
    const zeros = Buffer.alloc(64 * MiB);
    const zip = buildZip([ok, { name: '1/index.html', data: zeros }]);
    expect(zip.length).toBeLessThan(MiB);
    expect(await reason(open(zip))).toBe('tooLarge');
  });

  it('a lying entry (declares 1000 B, inflates to 64 MiB) is cut at byte 1001 → tooLarge', async () => {
    const raw = deflateRawSync(Buffer.alloc(64 * MiB));
    const zip = buildZip([{ name: 'imsmanifest.xml', raw, declaredSize: 1000, crc: 0 }]);
    const archive = await open(zip);
    const entry = archive.entries.get('imsmanifest.xml')!;
    expect(await reason(archive.read(entry, IMPORT_LIMITS.manifestBytes))).toBe('tooLarge');
  });

  it('declared sizes summing over the cap (each ratio below 100) → tooLarge', async () => {
    const fake = Buffer.alloc(4 * MiB); // never inflated: refused from the directory alone
    const entries: FixtureEntry[] = [0, 1].map((i) => ({
      name: `big${i}`,
      raw: fake,
      declaredSize: 300 * MiB,
      crc: 0,
    }));
    expect(await reason(open(buildZip([ok, ...entries])))).toBe('tooLarge');
  });

  it('overlapping entries (the "better zip bomb": many entries share one compressed body) → invalidArchive', async () => {
    const zip = buildZip(
      [
        { name: 'a', data: 'x'.repeat(1000) },
        { name: 'b', data: 'x'.repeat(1000) },
      ],
      { offsetOf: () => 0 },
    );
    expect(await reason(open(zip))).toBe('invalidArchive');
  });

  it('the read total over one import is capped', async () => {
    const page = Buffer.alloc(MiB, 'a');
    const entries = Array.from({ length: 3 }, (_, i): FixtureEntry => ({ name: `p${i}`, data: page }));
    const archive = await ZipArchive.open(bufferSource(buildZip(entries)), {
      ...IMPORT_LIMITS,
      readTotalBytes: 2.5 * MiB,
      compressionRatio: 10_000,
    });
    const [a, b, c] = ['p0', 'p1', 'p2'].map((n) => archive.entries.get(n)!);
    await archive.read(a!, MiB);
    await archive.read(b!, MiB);
    expect(await reason(archive.read(c!, MiB))).toBe('tooLarge');
  });
});

describe('headers are not trusted alone', () => {
  it('a local header with another name than the central directory → invalidArchive', async () => {
    const archive = await open(buildZip([{ name: 'imsmanifest.xml', data: 'x', localName: 'imsmanifest.xmX' }]));
    expect(await reason(archive.read(archive.entries.get('imsmanifest.xml')!, 100))).toBe('invalidArchive');
  });
  it('a CRC mismatch → invalidArchive', async () => {
    const archive = await open(buildZip([{ name: 'a', data: 'hello', crc: 1 }]));
    expect(await reason(archive.read(archive.entries.get('a')!, 100))).toBe('invalidArchive');
  });
  it('an entry shorter than declared → invalidArchive', async () => {
    const archive = await open(buildZip([{ name: 'a', data: 'hello', declaredSize: 10, crc: 0 }]));
    expect(await reason(archive.read(archive.entries.get('a')!, 100))).toBe('invalidArchive');
  });
  it('an entry over the caller cap is refused before reading', async () => {
    const archive = await open(buildZip([{ name: 'a', data: 'hello' }]));
    expect(await reason(archive.read(archive.entries.get('a')!, 4))).toBe('tooLarge');
  });
  it('broken deflate data → invalidArchive', async () => {
    const archive = await open(buildZip([{ name: 'a', raw: Buffer.from([0xff, 0xff, 0xff]), declaredSize: 5 }]));
    expect(await reason(archive.read(archive.entries.get('a')!, 100))).toBe('invalidArchive');
  });
});

describe('other refusals', () => {
  it.each<[string, Buffer, ArchiveRejectReason]>([
    ['not a ZIP', Buffer.from('<html>not a zip</html>'.repeat(5)), 'notMoodleExport'],
    ['empty file', Buffer.alloc(0), 'notMoodleExport'],
    ['encrypted entry (traditional)', buildZip([ok, { name: 'a', data: 'x', flags: 1 }]), 'encrypted'],
    ['encrypted entry (strong)', buildZip([ok, { name: 'a', data: 'x', flags: 0x40 }]), 'encrypted'],
    ['AES method 99', buildZip([ok, { name: 'a', data: 'x', method: 99, raw: Buffer.from('x') }]), 'encrypted'],
    ['unknown compression method', buildZip([ok, { name: 'a', raw: Buffer.from('x'), method: 12 }]), 'invalidArchive'],
    ['ZIP64 locator', buildZip([ok], { zip64Locator: true }), 'invalidArchive'],
    ['duplicate names', buildZip([ok, { name: 'a', data: '1' }, { name: 'a', data: '2' }]), 'invalidArchive'],
  ])('%s → %s', async (_n, zip, expected) => {
    expect(await reason(open(zip))).toBe(expected);
  });

  it('an archive over 150 MiB is refused from its size', async () => {
    const source = { ...bufferSource(Buffer.alloc(0)), size: IMPORT_LIMITS.archiveBytes + 1 };
    expect(await reason(ZipArchive.open(source))).toBe('tooLarge');
  });
});

describe('a normal archive reads back', () => {
  it('stored and deflated entries, UTF-8 names', async () => {
    const archive = await open(
      buildZip([
        { name: 'imsmanifest.xml', data: '<manifest/>' },
        { name: '1/obrázek.png', data: Buffer.from([1, 2, 3]), method: 0 },
        { name: 'dir/' },
      ]),
    );
    expect([...archive.entries.keys()]).toEqual(['imsmanifest.xml', '1/obrázek.png']);
    expect((await archive.read(archive.entries.get('1/obrázek.png')!, 10)).toString('hex')).toBe('010203');
    expect((await archive.read(archive.entries.get('imsmanifest.xml')!, 100)).toString()).toBe('<manifest/>');
  });
});

describe('review fixes (DEVCR-M2-11)', () => {
  it('F3 / MAJOR-2: compressed bytes are charged too (declares 0, streams 2 MiB of empty blocks) → tooLarge', async () => {
    const zip = buildZip([{ name: 'p.html', raw: emptyDeflate(2 * MiB), declaredSize: 0, crc: 0 }]);
    const archive = await ZipArchive.open(bufferSource(zip), { ...IMPORT_LIMITS, readTotalBytes: MiB });
    expect(await reason(archive.read(archive.entries.get('p.html')!, MiB))).toBe('tooLarge');
  });

  it('F3: under the read budget the same empty stream reads as 0 bytes, and each read is charged again', async () => {
    const zip = buildZip([{ name: 'p.html', raw: emptyDeflate(400 * 1024), declaredSize: 0, crc: 0 }]);
    const archive = await ZipArchive.open(bufferSource(zip), { ...IMPORT_LIMITS, readTotalBytes: MiB });
    const entry = archive.entries.get('p.html')!;
    expect((await archive.read(entry, MiB)).length).toBe(0);
    expect((await archive.read(entry, MiB)).length).toBe(0);
    expect(await reason(archive.read(entry, MiB))).toBe('tooLarge');
  });

  it('NIT-3: a failed read leaves no abort listener on the operation signal', async () => {
    // Failures inside the stream: broken deflate data, and inflating past the declared size.
    const broken = await open(buildZip([{ name: 'a', raw: Buffer.from([0xff, 0xff, 0xff]), declaredSize: 5 }]));
    const lying = await open(
      buildZip([{ name: 'b', raw: deflateRawSync(Buffer.alloc(MiB)), declaredSize: 10, crc: 0 }]),
    );
    const controller = new AbortController();
    expect(await reason(broken.read(broken.entries.get('a')!, 100, controller.signal))).toBe('invalidArchive');
    expect(await reason(lying.read(lying.entries.get('b')!, 100, controller.signal))).toBe('tooLarge');
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it('NIT-4: an end record count of 0xffff says tooManyFiles', async () => {
    expect(await reason(open(buildZip([ok], { declaredCount: 0xffff })))).toBe('tooManyFiles');
  });
});
