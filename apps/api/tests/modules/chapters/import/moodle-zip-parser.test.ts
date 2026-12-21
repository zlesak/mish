import { describe, expect, it } from 'vitest';
import { ArchiveRejectedError } from '../../../../src/modules/chapters/import/limits';
import {
  extractBodyContent,
  parseMoodleZip,
  readSubchapterHtml,
  removeHeaderH1,
} from '../../../../src/modules/chapters/import/moodle-zip-parser';
import { bufferSource, ZipArchive } from '../../../../src/modules/chapters/import/zip';
import { buildZip, type FixtureEntry } from './zip.fixture';

// Port of MoodleZipParserTest (mishappfrontend src/test/java/…/common/MoodleZipParserTest.java, 14 tests): same names,
// same archives, same expectations, on the bounded reader. CH-024…028. The HTML of a subchapter is read lazily
// (readSubchapterHtml), so `parse` below reads them all to compare with the old `getHtmlContent()`.

const zip = (files: Record<string, string | Buffer | number[]>): Buffer =>
  buildZip(
    Object.entries(files).map(([name, data]): FixtureEntry => ({
      name,
      data: Array.isArray(data) ? Buffer.from(data) : data,
    })),
  );

async function parse(archive: Buffer) {
  const z = await ZipArchive.open(bufferSource(archive));
  const parsed = await parseMoodleZip(z);
  const html = await Promise.all(parsed.subChapters.map((s) => readSubchapterHtml(z, s)));
  return {
    chapterTitle: parsed.chapterTitle,
    allImages: parsed.allImages,
    subChapters: parsed.subChapters.map((s, i) => ({ ...s, htmlContent: html[i] })),
  };
}

const manifestOf = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<manifest>
  <organizations>
    <organization>
${body}
  </organizations>
  <resources>
`;

describe('MoodleZipParser (ported, 14 tests)', () => {
  it('parseZip_shouldParseManifestSubchapterHtmlAndImages', async () => {
    const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest>
  <organizations>
    <organization>
      <title>Chapter A</title>
      <item identifier="i1" identifierref="r1">
        <title>Subchapter A1</title>
      </item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="r1" href="index.html" xml:base="folder">
      <file href="folder/image.png"/>
    </resource>
  </resources>
</manifest>`;
    const html = '<html><body><h1 id="header">Header</h1><p>Body text</p></body></html>\n';
    const parsed = await parse(
      zip({ 'imsmanifest.xml': manifest, 'folder/index.html': html, 'folder/image.png': [1, 2, 3, 4] }),
    );
    expect(parsed.chapterTitle).toBe('Chapter A');
    expect(parsed.subChapters).toHaveLength(1);
    expect(parsed.subChapters[0]!.title).toBe('Subchapter A1');
    expect(parsed.subChapters[0]!.htmlContent).toBe('<p>Body text</p>');
    expect(parsed.subChapters[0]!.images.size).toBe(1);
    expect(parsed.allImages.size).toBe(1);
  });

  it('parseZip_shouldThrowWhenManifestMissing', async () => {
    const error = await parse(zip({ 'folder/index.html': '<html/>' })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ArchiveRejectedError);
    expect((error as ArchiveRejectedError).reason).toBe('notMoodleExport');
    expect((error as Error).message).toContain('imsmanifest.xml not found in ZIP');
  });

  it('parseZip_shouldHandleMultipleSubchapters', async () => {
    const manifest = `${manifestOf(`      <title>Multi Chapter</title>
      <item identifier="i1" identifierref="r1"><title>Sub 1</title></item>
      <item identifier="i2" identifierref="r2"><title>Sub 2</title></item>
    </organization>`)}    <resource identifier="r1" href="index.html" xml:base="sub1"/>
    <resource identifier="r2" href="index.html" xml:base="sub2"/>
  </resources>
</manifest>`;
    const parsed = await parse(
      zip({
        'imsmanifest.xml': manifest,
        'sub1/index.html': '<html><body><p>Content 1</p></body></html>',
        'sub2/index.html': '<html><body><p>Content 2</p></body></html>',
      }),
    );
    expect(parsed.chapterTitle).toBe('Multi Chapter');
    expect(parsed.subChapters.map((s) => s.title)).toEqual(['Sub 1', 'Sub 2']);
  });

  it('parseZip_shouldSkipSubchapterWithMissingHtmlFile', async () => {
    const manifest = `${manifestOf(`      <title>Chapter</title>
      <item identifier="i1" identifierref="r1"><title>Present</title></item>
      <item identifier="i2" identifierref="r2"><title>Missing</title></item>
    </organization>`)}    <resource identifier="r1" href="index.html" xml:base="sub1"/>
    <resource identifier="r2" href="index.html" xml:base="missing"/>
  </resources>
</manifest>`;
    const parsed = await parse(
      zip({ 'imsmanifest.xml': manifest, 'sub1/index.html': '<html><body><p>Only this one</p></body></html>' }),
    );
    expect(parsed.subChapters).toHaveLength(1);
    expect(parsed.subChapters[0]!.title).toBe('Present');
  });

  it('parseZip_shouldRemoveH1HeaderFromBodyContent', async () => {
    const manifest = `${manifestOf(`      <title>Chapter</title>
      <item identifier="i1" identifierref="r1"><title>Sub</title></item>
    </organization>`)}    <resource identifier="r1" href="index.html" xml:base="sub1"/>
  </resources>
</manifest>`;
    const html = '<html><body><h1 id="header">Should Be Removed</h1><p>Keep this</p></body></html>';
    const parsed = await parse(zip({ 'imsmanifest.xml': manifest, 'sub1/index.html': html }));
    const content = parsed.subChapters[0]!.htmlContent!;
    expect(content).not.toContain('Should Be Removed');
    expect(content).toContain('<p>Keep this</p>');
  });

  it('parseZip_shouldReturnRawHtmlWhenNoBodyTag', async () => {
    const manifest = `${manifestOf(`      <title>Chapter</title>
      <item identifier="i1" identifierref="r1"><title>Sub</title></item>
    </organization>`)}    <resource identifier="r1" href="index.html" xml:base="folder"/>
  </resources>
</manifest>`;
    const rawHtml = '<p>No body tag here</p>';
    const parsed = await parse(zip({ 'imsmanifest.xml': manifest, 'folder/index.html': rawHtml }));
    expect(parsed.subChapters[0]!.htmlContent).toBe(rawHtml);
  });

  it('parseZip_shouldRecognizeAllImageExtensions', async () => {
    const manifest = `${manifestOf(`      <title>Chapter</title>
      <item identifier="i1" identifierref="r1"><title>Sub</title></item>
    </organization>`)}    <resource identifier="r1" href="index.html" xml:base="folder">
      <file href="folder/a.jpg"/>
      <file href="folder/b.jpeg"/>
      <file href="folder/c.gif"/>
      <file href="folder/d.bmp"/>
      <file href="folder/e.svg"/>
    </resource>
  </resources>
</manifest>`;
    const parsed = await parse(
      zip({
        'imsmanifest.xml': manifest,
        'folder/index.html': '<html><body><p>x</p></body></html>',
        'folder/a.jpg': [1],
        'folder/b.jpeg': [2],
        'folder/c.gif': [3],
        'folder/d.bmp': [4],
        'folder/e.svg': [5],
      }),
    );
    expect(parsed.allImages.size).toBe(5);
  });

  it('parseZip_shouldHandleXmlBaseWithoutTrailingSlash', async () => {
    const manifest = `${manifestOf(`      <title>Chapter</title>
      <item identifier="i1" identifierref="r1"><title>Sub</title></item>
    </organization>`)}    <resource identifier="r1" href="page.html" xml:base="noslash"/>
  </resources>
</manifest>`;
    const parsed = await parse(
      zip({ 'imsmanifest.xml': manifest, 'noslash/page.html': '<html><body><p>found</p></body></html>' }),
    );
    expect(parsed.subChapters).toHaveLength(1);
    expect(parsed.subChapters[0]!.htmlContent).toBe('<p>found</p>');
  });

  it('parseZip_shouldHandleEmptyXmlBase', async () => {
    const manifest = `${manifestOf(`      <title>Chapter</title>
      <item identifier="i1" identifierref="r1"><title>Sub</title></item>
    </organization>`)}    <resource identifier="r1" href="root.html"/>
  </resources>
</manifest>`;
    const parsed = await parse(
      zip({ 'imsmanifest.xml': manifest, 'root.html': '<html><body><p>root content</p></body></html>' }),
    );
    expect(parsed.subChapters).toHaveLength(1);
    expect(parsed.subChapters[0]!.htmlContent).toBe('<p>root content</p>');
  });

  it('parseZip_shouldSkipItemsWithoutIdentifierRef', async () => {
    const manifest = `${manifestOf(`      <title>Chapter</title>
      <item identifier="container">
        <title>Container (no ref)</title>
        <item identifier="i1" identifierref="r1"><title>Real Sub</title></item>
      </item>
    </organization>`)}    <resource identifier="r1" href="page.html" xml:base="folder"/>
  </resources>
</manifest>`;
    const parsed = await parse(
      zip({ 'imsmanifest.xml': manifest, 'folder/page.html': '<html><body><p>content</p></body></html>' }),
    );
    expect(parsed.subChapters).toHaveLength(1);
    expect(parsed.subChapters[0]!.title).toBe('Real Sub');
  });

  it('parseZip_shouldSetSubchapterOrderFromLoopIndex', async () => {
    const manifest = `${manifestOf(`      <title>Chapter</title>
      <item identifier="i1" identifierref="r1"><title>First</title></item>
      <item identifier="i2" identifierref="r2"><title>Second</title></item>
    </organization>`)}    <resource identifier="r1" href="a.html" xml:base="s1"/>
    <resource identifier="r2" href="b.html" xml:base="s2"/>
  </resources>
</manifest>`;
    const parsed = await parse(
      zip({
        'imsmanifest.xml': manifest,
        's1/a.html': '<html><body><p>a</p></body></html>',
        's2/b.html': '<html><body><p>b</p></body></html>',
      }),
    );
    expect(parsed.subChapters[0]!.order).toBe(0);
    expect(parsed.subChapters[1]!.order).toBe(1);
  });

  it('parseZip_shouldHandleOrganizationWithoutTitle', async () => {
    const manifest = `${manifestOf(`      <item identifier="i1" identifierref="r1"><title>Sub</title></item>
    </organization>`)}    <resource identifier="r1" href="page.html" xml:base="folder"/>
  </resources>
</manifest>`;
    const parsed = await parse(
      zip({ 'imsmanifest.xml': manifest, 'folder/page.html': '<html><body><p>content</p></body></html>' }),
    );
    expect(parsed.chapterTitle).toBe('Sub');
    expect(parsed.subChapters).toHaveLength(1);
  });

  it('parseZip_shouldHandleMultipleImagesForSameSubchapter', async () => {
    const manifest = `${manifestOf(`      <title>Chapter</title>
      <item identifier="i1" identifierref="r1"><title>Sub</title></item>
    </organization>`)}    <resource identifier="r1" href="index.html" xml:base="folder">
      <file href="folder/img1.png"/>
      <file href="folder/img2.png"/>
    </resource>
  </resources>
</manifest>`;
    const parsed = await parse(
      zip({
        'imsmanifest.xml': manifest,
        'folder/index.html': '<html><body><p>text</p></body></html>',
        'folder/img1.png': [10],
        'folder/img2.png': [20],
      }),
    );
    expect(parsed.subChapters[0]!.images.size).toBe(2);
    expect(parsed.allImages.size).toBe(2);
  });

  it('parseZip_shouldIgnoreDirectoryEntriesInZip', async () => {
    const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest>
  <organizations>
    <organization>
      <title>Dir Test</title>
    </organization>
  </organizations>
  <resources/>
</manifest>`;
    const parsed = await parse(buildZip([{ name: 'some-dir/' }, { name: 'imsmanifest.xml', data: manifest }]));
    expect(parsed.chapterTitle).toBe('Dir Test');
    expect(parsed.subChapters).toEqual([]);
  });
});

describe('body extraction (CH-025/026), beyond the port', () => {
  it('finds <BODY> and the header h1 case-insensitively and keeps indexes right after non-ASCII text', () => {
    expect(extractBodyContent('<HTML><BODY class="x"><H1 ID="header">T</H1>\n<p>İstanbul</p></BODY></HTML>')).toBe(
      '<p>İstanbul</p>',
    );
    // A text whose lower-case form is longer (İ → i̇) before the h1 must not shift the cut.
    expect(removeHeaderH1('İİİ<h1 id="header">x</h1> <p>a</p>')).toBe('İİİ<p>a</p>');
    expect(removeHeaderH1("<h1>keep</h1><h1 id='header'>drop</h1><p>b</p>")).toBe('<h1>keep</h1><p>b</p>');
  });

  it('skips past each non-header <h1> tag (one pass) and finds a late header', () => {
    const body = `${'<h1 class="a">t</h1>'.repeat(50_000)}<h1 id="header">x</h1><p>z</p>`;
    expect(removeHeaderH1(body)).toBe(`${'<h1 class="a">t</h1>'.repeat(50_000)}<p>z</p>`);
  });
});

describe('review fixes (DEVCR-M2-11)', () => {
  it('F5 / MAJOR-3: items sharing a resource share one image map, keyed by the resolved entry (a.png#k.png → a.png)', async () => {
    const files = ['p.html', ...Array.from({ length: 7999 }, (_, k) => `a.png#${k}.png`)];
    const items = Array.from(
      { length: 500 },
      (_, k) => `<item identifier="i${k}" identifierref="r"><title>t</title></item>`,
    );
    const manifest = `<manifest><organizations><organization><title>F</title>${items.join('')}</organization></organizations><resources><resource identifier="r" href="p.html">${files.map((f) => `<file href="${f}"/>`).join('')}</resource></resources></manifest>`;
    const z = await ZipArchive.open(
      bufferSource(
        zip({
          'imsmanifest.xml': manifest,
          'p.html': '<p>x</p>',
          'a.png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        }),
      ),
    );
    const parsed = await parseMoodleZip(z);
    expect(parsed.subChapters).toHaveLength(500);
    expect(new Set(parsed.subChapters.map((s) => s.images)).size).toBe(1);
    expect(parsed.subChapters[0]!.images.size).toBe(1);
    expect([...parsed.subChapters[0]!.images.keys()]).toEqual(['a.png']);
    expect(parsed.allImages.size).toBe(1);
  });
});
