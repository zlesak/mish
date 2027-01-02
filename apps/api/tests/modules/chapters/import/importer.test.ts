import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { checkChapter } from '@mish/content';
import { parseContent } from '@mish/content/schema';
import { ciMs } from '@mish/service-kit/testing';
import { importMoodleArchive, type NothingImportedError } from '../../../../src/modules/chapters/import/importer';
import {
  ArchiveRejectedError,
  IMPORT_LIMITS,
  type ArchiveRejectReason,
} from '../../../../src/modules/chapters/import/limits';
import { bufferSource } from '../../../../src/modules/chapters/import/zip';
import { bookArchive, buildZip, emptyDeflate, manifest, PNG_1PX, type FixtureEntry } from './zip.fixture';
import { sanitizeSvg } from '@mish/content/schema';
import type { ZipSource } from '../../../../src/modules/chapters/import/zip';

/** The importer without `storeImage` (the pure pipeline) keeps data URLs (V11-5: the service stores files). */
const urlOf = (file: { url: string } | { imageId: string }): string => ('url' in file ? file.url : '');

// The whole import pipeline over an archive in memory: CH-024…028, the #115 samples and the measured memory of
// hostile archives (heap + array buffers sampled every few ms while the import runs).

const MiB = 1024 * 1024;
const run = (zip: Buffer, limits = IMPORT_LIMITS) =>
  importMoodleArchive(bufferSource(zip), { fileName: 'kniha.zip', limits });

async function rejected(promise: Promise<unknown>): Promise<ArchiveRejectReason | 'accepted'> {
  try {
    await promise;
    return 'accepted';
  } catch (e) {
    if (e instanceof ArchiveRejectedError) return e.reason;
    throw e;
  }
}

/** Peak growth of heap + array buffers (bytes) while `work` runs, sampled every 2 ms. */
async function peakGrowth(work: () => Promise<unknown>): Promise<number> {
  const used = () => {
    const m = process.memoryUsage();
    return m.heapUsed + m.arrayBuffers;
  };
  (globalThis as { gc?: () => void }).gc?.();
  const base = used();
  let peak = base;
  const timer = setInterval(() => (peak = Math.max(peak, used())), 2);
  try {
    await work().catch(() => undefined);
  } finally {
    clearInterval(timer);
  }
  return Math.max(peak, used()) - base;
}

const page = (body: string) => `<html><body><h1 id="header">x</h1>${body}</body></html>`;
const oneChapter = (html: string | Buffer, extra: FixtureEntry[] = [], files: string[] = []) =>
  buildZip([
    {
      name: 'imsmanifest.xml',
      data: manifest({ items: [{ ref: 'r1', title: 'Sub' }], resources: [{ id: 'r1', href: 'p.html', files }] }),
    },
    { name: 'p.html', data: html },
    ...extra,
  ]);

describe('a Moodle book becomes a draft chapter', () => {
  it('subchapters as level-1 headings, page headings one level down, images as data URLs, a summary', async () => {
    const { name, content, summary } = await run(bookArchive());
    expect(name).toBe('Kosti lebky');
    const headers = content.blocks.flatMap((b) => (b.type === 'header' ? [[b.data.level, b.data.text]] : []));
    expect(headers).toEqual([
      [1, 'Mozkovna'],
      // The page's only heading level (h2) ranks first under the subchapter → 2 (levels map by rank per page).
      [2, 'Kosti'],
      [1, 'Obličejová část'],
    ]);
    expect(summary.subchapters).toBe(2);
    // The link "Otevřít obrázek" to lebka.png becomes an image block after its paragraph (user decision, round 4).
    expect(summary.images).toBe(4);
    const images = content.blocks.flatMap((b) => (b.type === 'image' ? [b.data] : []));
    expect(images.map((i) => urlOf(i.file).slice(0, 22))).toEqual([
      'data:image/png;base64,',
      'data:image/svg+xml;bas',
      'data:image/png;base64,',
      'data:image/gif;base64,',
    ]);
    expect(images.map((i) => [i.alt, i.caption])).toEqual([
      ['Lebka zepředu', 'Obr. 1'],
      ['Schéma', ''],
      ['Otevřít obrázek', ''],
      ['Čelist', ''],
    ]);
    const codes = summary.skipped.map((s) => s.code);
    expect(codes).toEqual(expect.arrayContaining(['SVG_SANITIZED', 'UNSUPPORTED_ELEMENT']));
    expect(codes).not.toContain('ARCHIVE_LINK');
    expect(summary.skipped).toContainEqual(
      expect.objectContaining({ code: 'UNSUPPORTED_ELEMENT', params: expect.objectContaining({ element: 'h5p' }) }),
    );
    // The import stores exactly what a save would store, and the check reports the unconverted blocks.
    const reparsed = parseContent(content);
    expect(reparsed.ok && JSON.stringify(reparsed.content)).toBe(JSON.stringify(content));
    const findings = checkChapter(content, { title: name, areas: {}, subchapterModels: {} });
    expect(findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(findings.map((f) => f.code)).toContain('MOODLE_BLOCK_UNCONVERTED');
  });

  it('#115: no script, onerror or javascript: anywhere in the chapter; the SVG is whitelisted', async () => {
    const { content } = await run(bookArchive());
    const json = JSON.stringify(content);
    expect(json).not.toMatch(/<script|onerror|onload|onclick|javascript:/i);
    const svg = content.blocks.flatMap((b) =>
      b.type === 'image' && urlOf(b.data.file).startsWith('data:image/svg+xml')
        ? [Buffer.from(urlOf(b.data.file).split(',')[1]!, 'base64').toString('utf8')]
        : [],
    );
    expect(svg).toHaveLength(1);
    expect(svg[0]).not.toMatch(/script|onload|xlink|javascript|evil\.example/i);
    expect(svg[0]).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  });

  it('an extension named like a property of every object is not an image type', async () => {
    const zip = oneChapter(
      page('<p><img src="a.constructor" alt="a"></p><p>t</p>'),
      [{ name: 'a.constructor', data: PNG_1PX }],
      ['a.constructor'],
    );
    const { summary } = await run(zip);
    expect(summary.skipped.map((s) => s.code)).toContain('IMAGE_UNSUPPORTED_TYPE');
    expect(summary.skipped.map((s) => s.code)).not.toContain('IMAGE_INVALID');
  });

  it('BMP is not converted (IMAGE_UNSUPPORTED_TYPE), an external image is never fetched (EXTERNAL_IMAGE)', async () => {
    const zip = oneChapter(
      page('<p><img src="a.bmp" alt="a"></p><p><img src="https://evil.example/t.png" alt="b"></p><p>t</p>'),
      [{ name: 'a.bmp', data: Buffer.from('BM\0\0\0\0') }],
      ['a.bmp'],
    );
    const { summary } = await run(zip);
    expect(summary.skipped.map((s) => s.code)).toEqual(
      expect.arrayContaining(['IMAGE_UNSUPPORTED_TYPE', 'EXTERNAL_IMAGE']),
    );
    expect(summary.images).toBe(0);
  });

  it('an image whose bytes do not match its extension is refused (IMAGE_INVALID)', async () => {
    const zip = oneChapter(page('<p>Text.</p><p><img src="a.png" alt="a"></p>'), [
      { name: 'a.png', data: '<script>x</script>' },
    ]);
    const { summary } = await run(zip);
    expect(summary.skipped).toContainEqual(expect.objectContaining({ code: 'IMAGE_INVALID' }));
  });

  it('images past the document budget are skipped (CONTENT_LIMIT), the chapter stays saveable', async () => {
    const png = Buffer.concat([PNG_1PX, Buffer.alloc(600 * 1024)]);
    const extra = [0, 1, 2].map((i): FixtureEntry => ({ name: `i${i}.png`, data: png }));
    const zip = oneChapter(
      page('<p><img src="i0.png" alt="0"></p><p><img src="i1.png" alt="1"></p><p><img src="i2.png" alt="2"></p>'),
      extra,
    );
    const { summary, content } = await run(zip, { ...IMPORT_LIMITS, imagesInDocumentBytes: 1.8 * MiB });
    expect(summary.images).toBe(2);
    expect(summary.skipped).toContainEqual(
      expect.objectContaining({ code: 'CONTENT_LIMIT', params: { reason: 'images' } }),
    );
    expect(parseContent(content).ok).toBe(true);
  });

  it('pages past the document budget are left out (CONTENT_LIMIT document), the chapter stays saveable', async () => {
    const text = `<p>${'slovo '.repeat(3000)}</p>`.repeat(4); // ~72 kB of blocks per page
    const items = Array.from({ length: 5 }, (_, i) => ({ ref: `r${i}`, title: `S${i}` }));
    const zip = buildZip([
      {
        name: 'imsmanifest.xml',
        data: manifest({ items, resources: items.map((it, i) => ({ id: it.ref, href: `p${i}.html` })) }),
      },
      ...items.map((_, i): FixtureEntry => ({ name: `p${i}.html`, data: page(text), method: 0 })),
    ]);
    const { summary, content } = await run(zip, { ...IMPORT_LIMITS, documentBytes: 200 * 1024 });
    expect(summary.subchapters).toBe(2);
    expect(summary.skipped).toContainEqual(
      expect.objectContaining({ code: 'CONTENT_LIMIT', params: expect.objectContaining({ reason: 'document' }) }),
    );
    expect(Buffer.byteLength(JSON.stringify(content))).toBeLessThan(200 * 1024 + 1024);
    expect(content.blocks.filter((b) => b.type === 'header' && b.data.level === 1)).toHaveLength(2);
    // Every page left out is named, not only the first.
    expect(summary.skipped.map((s) => s.source)).toEqual(['p2.html', 'p3.html', 'p4.html']);
  });

  const pages = (...bodies: string[]) => {
    const items = bodies.map((_, i) => ({ ref: `r${i}`, title: `S${i}` }));
    return buildZip([
      {
        name: 'imsmanifest.xml',
        data: manifest({ items, resources: items.map((it, i) => ({ id: it.ref, href: `p${i}.html` })) }),
      },
      ...bodies.map((body, i): FixtureEntry => ({ name: `p${i}.html`, data: page(body), method: 0 })),
    ]);
  };
  const long = `<p>${'slovo '.repeat(3000)}</p>`;

  it('a page after one that does not fit the document is still taken over', async () => {
    const zip = pages(long, '<p>krátká</p>');
    const { summary, content } = await run(zip, { ...IMPORT_LIMITS, documentBytes: 4 * 1024 });
    expect(summary.subchapters).toBe(1);
    expect(summary.skipped.map((s) => s.source)).toEqual(['p0.html']);
    expect(content.blocks.map((b) => b.type)).toEqual(['header', 'paragraph']);
  });

  it('the headings of pages left out do not count against the limit', async () => {
    const zip = pages(long, long, long, long, long, '<p>krátká</p>');
    const { summary, content } = await run(zip, { ...IMPORT_LIMITS, documentBytes: 400 });
    expect(summary.subchapters).toBe(1);
    expect(content.blocks.map((b) => b.type)).toEqual(['header', 'paragraph']);
  });

  it('nine pages that did not fit, then a short one: it is taken over', async () => {
    const zip = pages(...Array.from({ length: 9 }, () => long), '<p>krátká</p>');
    const { summary } = await run(zip, { ...IMPORT_LIMITS, documentBytes: 4 * 1024 });
    expect(summary.subchapters).toBe(1);
    expect(summary.skipped).toHaveLength(9);
  });

  it('ten pages that did not fit, then two short ones: both are listed', async () => {
    const zip = pages('<p>první</p>', ...Array.from({ length: 10 }, () => long), '<p>a</p>', '<p>b</p>');
    const { summary } = await run(zip, { ...IMPORT_LIMITS, documentBytes: 4 * 1024 });
    expect(summary.subchapters).toBe(1);
    expect(summary.skipped.map((s) => s.source)).toEqual(Array.from({ length: 12 }, (_, i) => `p${i + 1}.html`));
  });

  it.each([
    ['a page too complex to convert', '<br>'.repeat(30_000), 'HTML_TOO_COMPLEX'],
    ['a page of which only the heading would come', '<img src="gone.png" alt="">', 'MISSING_IMAGE'],
  ])('%s among others leaves no heading, is not counted and is listed with its title', async (_, body, code) => {
    const { summary, content } = await run(pages(body, '<p>ok</p>'));
    expect(summary.subchapters).toBe(1);
    expect(content.blocks.map((b) => b.type)).toEqual(['header', 'paragraph']);
    expect(summary.skipped).toEqual([
      expect.objectContaining({ code, params: expect.objectContaining({ title: 'S0' }) }),
    ]);
  });

  it('a page whose only picture cannot be stored leaves no heading either', async () => {
    const zip = pages(`<p><img src="data:image/png;base64,${PNG_1PX.toString('base64')}" alt=""></p>`, '<p>ok</p>');
    const storeImage = async () => ({ skip: { code: 'IMAGE_INVALID' } });
    const { summary, content } = await importMoodleArchive(bufferSource(zip), { storeImage });
    expect(summary.skipped).toEqual([{ code: 'IMAGE_INVALID', source: 'p0.html', params: { title: 'S0' } }]);
    expect(summary.subchapters).toBe(1);
    expect(content.blocks.map((b) => b.type)).toEqual(['header', 'paragraph']);
  });

  it('after ten pages that did not fit, the rest is listed without being tried', async () => {
    const zip = pages('<p>první</p>', ...Array.from({ length: 10 }, () => long), '<p>krátká</p>');
    const { summary } = await run(zip, { ...IMPORT_LIMITS, documentBytes: 4 * 1024 });
    expect(summary.subchapters).toBe(1);
    expect(summary.skipped.map((s) => s.source)).toEqual(Array.from({ length: 11 }, (_, i) => `p${i + 1}.html`));
  });

  it('the only page is over the document limit: nothing is taken over', async () => {
    await expect(run(pages(long), { ...IMPORT_LIMITS, documentBytes: 4 * 1024 })).rejects.toMatchObject({
      name: 'NothingImportedError',
      skipped: [{ code: 'CONTENT_LIMIT', source: 'p0.html', params: { reason: 'document' } }],
    });
  });

  it('the only content is an inline picture that cannot be stored: nothing is taken over', async () => {
    const zip = pages(`<p><img src="data:image/png;base64,${PNG_1PX.toString('base64')}" alt=""></p>`);
    const storeImage = async () => ({ skip: { code: 'IMAGE_INVALID' } });
    await expect(importMoodleArchive(bufferSource(zip), { storeImage })).rejects.toMatchObject({
      name: 'NothingImportedError',
      skipped: [{ code: 'IMAGE_INVALID' }],
    });
  });

  it('CH-024: no manifest → notMoodleExport; CH-028: nothing to convert → noContent', async () => {
    expect(await rejected(run(buildZip([{ name: 'a.html', data: '<p>x</p>' }])))).toBe('notMoodleExport');
    const empty = buildZip([{ name: 'imsmanifest.xml', data: manifest({ items: [], resources: [] }) }]);
    expect(await rejected(run(empty))).toBe('noContent');
  });

  it('a DOCTYPE (billion laughs) in the manifest is refused without expanding it', async () => {
    const lol = `<?xml version="1.0"?><!DOCTYPE m [<!ENTITY a "aaaaaaaaaa">${Array.from({ length: 8 }, (_, i) => `<!ENTITY a${i + 1} "${`&a${i === 0 ? '' : i};`.repeat(10)}">`).join('')}]><manifest><organizations><organization><title>&a8;</title></organization></organizations></manifest>`;
    const zip = buildZip([{ name: 'imsmanifest.xml', data: lol }]);
    expect(await rejected(run(zip))).toBe('notMoodleExport');
  });

  it('any DOCTYPE refuses the manifest, even one that defines nothing (no DTD processing at all)', async () => {
    const ok = manifest({ items: [{ ref: 'r1', title: 'Sub' }], resources: [{ id: 'r1', href: 'p.html' }] });
    const withDoctype = ok.replace('<manifest>', '<!DOCTYPE manifest SYSTEM "http://evil.example/x.dtd"><manifest>');
    const zip = buildZip([
      { name: 'imsmanifest.xml', data: withDoctype },
      { name: 'p.html', data: page('<p>x</p>') },
    ]);
    expect(await rejected(run(zip))).toBe('notMoodleExport');
    // The same archive without the DOCTYPE imports (the refusal is the DOCTYPE, nothing else).
    expect(
      (
        await run(
          buildZip([
            { name: 'imsmanifest.xml', data: ok },
            { name: 'p.html', data: page('<p>x</p>') },
          ]),
        )
      ).summary.subchapters,
    ).toBe(1);
  });
});

describe('hostile archives: refused, with memory measured', () => {
  it('42.zip-style bomb as the page (64 MiB of zeros in ~64 kB) → tooLarge, heap + buffers grow < 16 MiB', async () => {
    const zip = oneChapter(Buffer.alloc(64 * MiB));
    expect(zip.length).toBeLessThan(MiB);
    let reason: string | undefined;
    const growth = await peakGrowth(async () => (reason = await rejected(run(zip))));
    expect(reason).toBe('tooLarge');
    expect(growth).toBeLessThan(16 * MiB);
    console.info(`[M2-11 measure] 42.zip-style page bomb: peak growth ${(growth / MiB).toFixed(1)} MiB`);
  });

  it('a lying manifest (declares 1 kB, inflates to 256 MiB) → tooLarge, cut at the declared size', async () => {
    const raw = deflateRawSync(Buffer.alloc(256 * MiB, ' '));
    const zip = buildZip([{ name: 'imsmanifest.xml', raw, declaredSize: 1000, crc: 0 }]);
    let reason: string | undefined;
    const growth = await peakGrowth(async () => (reason = await rejected(run(zip))));
    expect(reason).toBe('tooLarge');
    expect(growth).toBeLessThan(16 * MiB);
    console.info(`[M2-11 measure] lying manifest bomb: peak growth ${(growth / MiB).toFixed(1)} MiB`);
  });

  it('a nested bomb (a ZIP inside the ZIP) is never opened: the import converts the book and ignores it', async () => {
    const inner = buildZip([{ name: 'zeros', raw: deflateRawSync(Buffer.alloc(64 * MiB)), declaredSize: 64 * MiB }]);
    const zip = oneChapter(page('<p>text</p>'), [{ name: 'inner.zip', data: inner, method: 0 }]);
    const growth = await peakGrowth(() => run(zip));
    expect((await run(zip)).summary.subchapters).toBe(1);
    expect(growth).toBeLessThan(16 * MiB);
  });

  // About 64 MiB of pages go through parse5 one character at a time: coverage instrumentation makes that about ten
  // times slower, past the usual limit of a test in the nightly run (coverage.yml). Only this test gets a longer one.
  it('many pages at the page cap stop at the read total (tooLarge), one page in memory at a time', async () => {
    const big = page(`<p>${'a'.repeat(IMPORT_LIMITS.htmlBytes - 100)}</p>`);
    const items = Array.from({ length: 80 }, (_, i) => ({ ref: `r${i}`, title: `S${i}` }));
    const resources = items.map((it, i) => ({ id: it.ref, href: `p${i}.html` }));
    const zip = buildZip([
      { name: 'imsmanifest.xml', data: manifest({ items, resources }) },
      ...items.map((_, i): FixtureEntry => ({ name: `p${i}.html`, data: big })),
    ]);
    let reason: string | undefined;
    const growth = await peakGrowth(async () => (reason = await rejected(run(zip))));
    expect(reason).toBe('tooLarge');
    console.info(`[M2-11 measure] 80 × 1 MiB pages: peak growth ${(growth / MiB).toFixed(1)} MiB`);
    // Pages are converted one by one (the text of earlier ones stays as blocks: ≤ the document budget).
    expect(growth).toBeLessThan(96 * MiB);
  }, 60_000);

  it('worst page for parse5 (1 MiB of attributes on one tag) stays bounded; measured', async () => {
    const attrs = Array.from({ length: 200_000 }, (_, i) => `a${i.toString(36)}`).join(' ');
    const html = `<p ${attrs.slice(0, IMPORT_LIMITS.htmlBytes - 50)}>x</p>`;
    const zip = oneChapter(html);
    const growth = await peakGrowth(() => run(zip));
    console.info(`[M2-11 measure] 1 MiB attribute page: peak growth ${(growth / MiB).toFixed(1)} MiB`);
    expect(growth).toBeLessThan(128 * MiB);
  });

  it('worst page for the node cap (1 MiB of tiny elements) → HTML_TOO_COMPLEX, measured', async () => {
    const zip = oneChapter(page('<i>x</i>'.repeat(120_000)));
    let codes: string[] = [];
    // The only page of the book: nothing is taken over, the reason travels with the error (#978).
    const growth = await peakGrowth(() =>
      run(zip).catch((e: NothingImportedError) => (codes = e.skipped.map((s) => s.code))),
    );
    expect(codes).toContain('HTML_TOO_COMPLEX');
    console.info(`[M2-11 measure] 1 MiB of elements: peak growth ${(growth / MiB).toFixed(1)} MiB`);
    expect(growth).toBeLessThan(64 * MiB);
  });

  it('a page over the page cap is skipped (HTML_TOO_LARGE) without being read', async () => {
    const zip = buildZip([
      {
        name: 'imsmanifest.xml',
        data: manifest({
          items: [
            { ref: 'r1', title: 'Big' },
            { ref: 'r2', title: 'Small' },
          ],
          resources: [
            { id: 'r1', href: 'big.html' },
            { id: 'r2', href: 'small.html' },
          ],
        }),
      },
      // Stored (not deflated), so the ratio check does not apply: only the page cap does.
      { name: 'big.html', data: Buffer.alloc(IMPORT_LIMITS.htmlBytes + 1, 'a'), method: 0 },
      { name: 'small.html', data: page('<p>ok</p>') },
    ]);
    const { summary } = await run(zip);
    expect(summary.subchapters).toBe(1);
    expect(summary.skipped).toContainEqual(expect.objectContaining({ code: 'HTML_TOO_LARGE', source: 'big.html' }));
  });
});

/** A Buffer source that counts source operations (each is a GridFS round trip in production). */
function countingSource(zip: Buffer): { source: ZipSource; ops: () => number } {
  const inner = bufferSource(zip);
  let ops = 0;
  return {
    source: {
      size: inner.size,
      read: (o, l) => (ops++, inner.read(o, l)),
      stream: (o, l) => (ops++, inner.stream(o, l)),
    },
    ops: () => ops,
  };
}

describe("F8: the reviewer's hostile generators, scaled down (DEVCR-M2-11 m2-11-hostile)", () => {
  it('reread-page: 500 items on one page whose stream is empty deflate blocks → tooLarge (F3), not 50 GB', async () => {
    const items = Array.from({ length: 500 }, (_, k) => ({ id: `i${k}`, ref: 'r', title: 't' }));
    const zip = buildZip([
      {
        name: 'imsmanifest.xml',
        data: manifest({ items, resources: [{ id: 'r', href: 'p.html', files: ['p.html'] }] }),
      },
      { name: 'p.html', raw: emptyDeflate(4 * MiB), declaredSize: 0, crc: 0 },
    ]);
    const counted = countingSource(zip);
    const reason = await rejected(
      importMoodleArchive(counted.source, { limits: { ...IMPORT_LIMITS, readTotalBytes: 32 * MiB } }),
    );
    expect(reason).toBe('tooLarge');
    // 32 MiB / 4 MiB per read: at most 8 reads of the page before the budget refuses.
    expect(counted.ops()).toBeLessThan(40);
  });

  it('reread-img: a refused image (1 B, 2 MiB of empty deflate) behind 2000 <img> is read once (F4) → ok', async () => {
    const zip = oneChapter(page(`<p>a</p>${'<p><img src="x.png"></p>'.repeat(2000)}`), [
      {
        name: 'x.png',
        raw: Buffer.concat([emptyDeflate(2 * MiB).subarray(0, -2), Buffer.from([0x4b, 0x04, 0x00])]),
        declaredSize: 1,
        crc: 0xe8b7be43,
      },
    ]);
    const counted = countingSource(zip);
    const { summary } = await importMoodleArchive(counted.source, {});
    expect(summary.skipped.filter((s) => s.code === 'IMAGE_INVALID').length).toBeGreaterThan(0);
    expect(counted.ops()).toBeLessThanOrEqual(3 * (3 + 1) + 2);
  });

  it('reread-img-stored: 20 items × 2000 <img> of a stored 1-byte non-image → source ops ≤ 3 × (entries + pages) + 2', async () => {
    const items = Array.from({ length: 20 }, (_, k) => ({ id: `i${k}`, ref: 'r', title: `t${k}` }));
    const zip = buildZip([
      {
        name: 'imsmanifest.xml',
        data: manifest({ items, resources: [{ id: 'r', href: 'p.html', files: ['p.html', 'x.png'] }] }),
      },
      { name: 'p.html', data: `<p>t</p>${'<p><img src="x.png"></p>'.repeat(2000)}` },
      { name: 'x.png', data: 'a', method: 0 },
    ]);
    const counted = countingSource(zip);
    const { summary } = await importMoodleArchive(counted.source, {});
    expect(summary.subchapters).toBe(20);
    expect(counted.ops()).toBeLessThanOrEqual(3 * (3 + 20) + 2);
  });

  it('fanout: 500 items × 8000 file refs of one resource import with one shared map (F5)', async () => {
    const files = ['p.html', ...Array.from({ length: 7999 }, (_, k) => `a.png#${k}.png`)];
    const items = Array.from({ length: 500 }, (_, k) => ({ id: `i${k}`, ref: 'r', title: 't' }));
    const zip = buildZip([
      { name: 'imsmanifest.xml', data: manifest({ items, resources: [{ id: 'r', href: 'p.html', files }] }) },
      { name: 'p.html', data: page('<p>x</p>') },
      { name: 'a.png', data: PNG_1PX },
    ]);
    const { summary } = await run(zip);
    expect(summary.subchapters).toBe(500);
  });

  it('svg-url and svg-use: the import keeps the SVG linear and without <use> (F1, F2)', async () => {
    const urls = `<svg xmlns="http://www.w3.org/2000/svg"><g fill="${'url(#a)'.repeat(60_000)}"/></svg>`;
    let uses = '<g id="l0"><path d="M0 0h1v1z"/></g>';
    for (let l = 1; l <= 7; l++)
      uses += `<g id="l${l}">${Array.from({ length: 10 }, (_, k) => `<use href="#l${l - 1}" x="${k}"/>`).join('')}</g>`;
    const bomb = `<svg xmlns="http://www.w3.org/2000/svg"><defs>${uses}</defs><use href="#l7"/></svg>`;
    const zip = oneChapter(page('<p><img src="u.svg" alt="u"></p><p><img src="b.svg" alt="b"></p>'), [
      { name: 'u.svg', data: urls, method: 0 },
      { name: 'b.svg', data: bomb },
    ]);
    const start = performance.now();
    const { content, summary } = await run(zip);
    expect(performance.now() - start).toBeLessThan(ciMs(5000));
    expect(summary.images).toBe(2);
    const svgs = content.blocks.flatMap((b) =>
      b.type === 'image' ? [Buffer.from(urlOf(b.data.file).split(',')[1]!, 'base64').toString('utf8')] : [],
    );
    expect(svgs.every((s) => !s.includes('<use'))).toBe(true);
    expect(svgs.every((s) => sanitizeSvg(s) === s)).toBe(true);
  });
});

describe('linked archive images (user decision, M2-11 round 4)', () => {
  it('a JPG linked three times on two pages is read once, each link adds an image block; ../ outside the root is missing', async () => {
    const items = [
      { ref: 'r1', title: 'A' },
      { ref: 'r2', title: 'B' },
    ];
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 3)]);
    const zip = buildZip([
      {
        name: 'imsmanifest.xml',
        data: manifest({
          items,
          resources: [
            { id: 'r1', href: '1/p.html' },
            { id: 'r2', href: '2/p.html' },
          ],
        }),
      },
      { name: '1/p.html', data: page('<p><a href="fig%20text.jpg">Obr. 1</a> a <a href="fig text.jpg">znovu</a></p>') },
      { name: '1/fig text.jpg', data: jpg },
      {
        name: '2/p.html',
        data: page('<p><a href="../1/fig text.jpg">Obr. 1</a></p><p><a href="../../x.jpg">pryč</a></p>'),
      },
    ]);
    const counted = countingSource(zip);
    const { content, summary } = await importMoodleArchive(counted.source, {});
    const imgs = content.blocks.flatMap((b) => (b.type === 'image' ? [b.data.alt] : []));
    expect(imgs).toEqual(['Obr. 1', 'znovu', 'Obr. 1']);
    expect(summary.images).toBe(3);
    expect(summary.skipped).toContainEqual(expect.objectContaining({ code: 'MISSING_IMAGE' }));
    // manifest + 2 pages + the JPG once: 3 operations each, + tail and directory.
    expect(counted.ops()).toBeLessThanOrEqual(3 * 4 + 2);
    expect(parseContent(content).ok).toBe(true);
  });
});
