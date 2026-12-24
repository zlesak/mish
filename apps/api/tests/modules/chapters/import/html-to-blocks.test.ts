import { describe, expect, it } from 'vitest';
import { parseContent } from '@mish/content/schema';
import { HtmlTooComplexError, htmlToBlocks, parsePage } from '../../../../src/modules/chapters/import/html-to-blocks';
import { IMPORT_LIMITS } from '../../../../src/modules/chapters/import/limits';
import { PNG_1PX } from './zip.fixture';

// Port of htmlToEditorJsConverter.test.ts (mishappfrontend …/markdownConvertors, 6 tests) onto the v1 blocks. Same
// inputs; the expectations differ only where M2-11 decided so (see html-to-blocks.ts header): no `time`/`version`
// envelope (the importer builds the document), h6 → level 4, <hr> dropped, images need a source from the archive
// (`resolveImage`) and carry `alt` + caption instead of `caption` + `interlink`, links into the archive keep their text.

const PNG = `data:image/png;base64,${PNG_1PX.toString('base64')}`;
const resolveAll = async () => ({ url: PNG });
const types = (blocks: readonly { type: string }[]) => blocks.map((b) => b.type);

describe('htmlToEditorJs (ported, 6 tests)', () => {
  it('converts headings, paragraphs, lists, images and delimiters into EditorJS blocks', async () => {
    const { blocks } = await htmlToBlocks(
      `
      <h1>Main title</h1>
      <p>Intro <strong>text</strong></p>
      <ul><li>One</li><li>Two</li></ul>
      <p><img src="/img/${'femur.png'}" alt="Femur" /></p>
      <hr />
    `,
      { resolveImage: resolveAll },
    );
    // <hr> (old `delimiter`) has no v1 block.
    expect(types(blocks)).toEqual(['header', 'paragraph', 'list', 'image']);
    expect(blocks[0]?.data).toMatchObject({ text: 'Main title', level: 1 });
    expect(blocks[1]?.data).toMatchObject({ text: 'Intro <b>text</b>' });
    expect(blocks[2]?.data).toMatchObject({
      style: 'unordered',
      items: [
        { content: 'One', items: [] },
        { content: 'Two', items: [] },
      ],
    });
    expect(blocks[3]?.data).toMatchObject({ alt: 'Femur', caption: '', file: { url: PNG } });
  });

  it('turns relative image links into paragraph anchors with target ids', async () => {
    const { blocks, skipped } = await htmlToBlocks(
      '<p><a href="nested/' + 'path/' + 'femur.1001.jpg">Open image</a></p>',
    );
    // v1: the link text stays, and the linked archive image becomes an image block (user decision); with no
    // archive behind the default resolver the image is missing, so only the paragraph remains.
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.type).toBe('paragraph');
    expect(blocks[0]?.data).toEqual({ text: 'Open image' });
    expect(skipped).toEqual([{ code: 'MISSING_IMAGE', source: 'nested/path/femur.1001.jpg' }]);
  });

  it('converts multiple html structures including code, tables, quotes, containers and plain text nodes', async () => {
    const { blocks } = await htmlToBlocks(`
      Intro text
      <h2>Secondary</h2>
      <h6>Minor</h6>
      <blockquote>Quoted</blockquote>
      <pre><code>const answer = 42;</code></pre>
      <table>
        <tr><th>Name</th><th>Value</th></tr>
        <tr><td>Femur</td><td>42</td></tr>
      </table>
      <ol><li>First</li><li>Second</li></ol>
      <section><article><div><p>Nested content</p></div></article></section>
      <custom-tag>Fallback paragraph</custom-tag>
      <empty-tag>   </empty-tag>
    `);
    expect(types(blocks)).toEqual([
      'paragraph',
      'header',
      'header',
      'quote',
      'code',
      'table',
      'list',
      'paragraph',
      'paragraph',
    ]);
    expect(blocks[1]?.data).toMatchObject({ text: 'Secondary', level: 2 });
    // v1 has levels 1–4 (h5/h6 → 4).
    expect(blocks[2]?.data).toMatchObject({ text: 'Minor', level: 4 });
    expect(blocks[3]?.data).toMatchObject({ text: 'Quoted', caption: '', alignment: 'left' });
    expect(blocks[4]?.data).toMatchObject({ code: 'const answer = 42;' });
    expect(blocks[5]?.data).toMatchObject({
      withHeadings: true,
      content: [
        ['Name', 'Value'],
        ['Femur', '42'],
      ],
    });
    expect(blocks[6]?.data).toMatchObject({
      style: 'ordered',
      items: [
        { content: 'First', items: [] },
        { content: 'Second', items: [] },
      ],
    });
    expect(blocks[7]?.data).toMatchObject({ text: 'Nested content' });
    expect(blocks[8]?.data).toMatchObject({ text: 'Fallback paragraph' });
  });

  it('handles image metadata and paragraph image captions from multiple sources', async () => {
    const seen: string[] = [];
    const { blocks } = await htmlToBlocks(
      `
      <p>
        Prefix
        <img src="${PNG}" alt="figure.jpg" />
        <span>Suffix</span>
      </p>
      <img src="/img/${'with-title.png'}" title="title.png" alt="With title" />
      <img src="data:image/png;base64,BBBB" data-filename="named-image.webp" alt="Named image" />
    `,
      { resolveImage: async (src) => (seen.push(src), { url: PNG }) },
    );
    // The third image's data URL is not a PNG (BBBB): v1 refuses it instead of storing it (IMAGE_INVALID).
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.type).toBe('image');
    expect(blocks[0]?.data).toMatchObject({ caption: 'Prefix Suffix', alt: 'figure.jpg', file: { url: PNG } });
    expect(blocks[1]?.data).toMatchObject({ alt: 'With title', caption: '', file: { url: PNG } });
    expect(seen).toEqual(['/img/with-title.png']);
  });

  it('preserves absolute links and normalizes relative image target ids', async () => {
    const { blocks, skipped } = await htmlToBlocks(`
      <p>
        <a href="https://example.com/femur">Absolute</a>
        <a href="nested/${'anatomy-text.png'}">Relative image</a>
      </p>
    `);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.type).toBe('paragraph');
    // The renderer adds target/rel to external links itself; the stored HTML keeps only href (inline whitelist).
    expect(blocks[0]?.data).toEqual({ text: '<a href="https://example.com/femur">Absolute</a> Relative image' });
    expect(skipped).toEqual([{ code: 'MISSING_IMAGE', source: 'nested/anatomy-text.png' }]);
  });

  it('a link without a scheme that leaves the archive for another server keeps only its text (#373)', async () => {
    const seen: string[] = [];
    const { blocks, skipped } = await htmlToBlocks(
      '<p><a href="//evil.example/a">A</a> <a href="/\\evil.example/b.jpg">B</a> <a href="\\\\evil.example">C</a> ' +
        '<a href=" //CDN.example/f.png ">D</a> <a href="\\/evil.example">E</a> <a href="https://ok.example/">F</a></p>',
      { resolveImage: async (src) => (seen.push(src), resolveAll()) },
    );
    expect(blocks).toEqual([
      expect.objectContaining({ type: 'paragraph', data: { text: 'A B C D E <a href="https://ok.example/">F</a>' } }),
    ]);
    // Not a figure of the archive (nothing fetched) and not a link into it (no ARCHIVE_LINK).
    expect(seen).toEqual([]);
    expect(skipped).toEqual([]);
  });

  it('drops empty paragraphs and uses text content for pre blocks without nested code', async () => {
    const { blocks } = await htmlToBlocks(`
      <p>   </p>
      <pre>plain text code</pre>
    `);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ type: 'code', data: { code: 'plain text code' } });
  });
});

describe('HTML whitelist while converting (#115): no script, onerror or javascript: left', () => {
  const hostile = `
    <script>alert(1)</script><style>p{}</style><noscript><img src=x onerror=alert(2)></noscript>
    <p onclick="alert(3)">Text <img src="x.png" onerror="alert(4)"> <a href="javascript:alert(5)">klik</a>
      <a href="JaVaScRiPt&colon;alert(6)">b</a> <a href="vbscript:x">c</a> <a href="data:text/html,x">d</a></p>
    <h2 onmouseover="alert(7)">Nadpis<script>alert(8)</script></h2>
    <ul><li onclick="x()">a<iframe src="javascript:alert(9)"></iframe></li></ul>
    <table><tr><td><svg onload="alert(10)"><script>alert(11)</script></svg>x</td></tr></table>
    <blockquote><img src=x onerror=alert(12)>q</blockquote>
    <template><p>t</p></template><math><mi xlink:href="javascript:alert(13)">m</mi></math>
    <object data="javascript:alert(14)"></object><embed src="https://evil.example/x.swf">
    <form action="https://evil.example"><input value="v"></form>
    <p><img src="javascript:alert(15)" alt="a"><img src="https://evil.example/t.png" alt="pixel"></p>
  `;

  it('the stored document has none of them and passes parseContent unchanged', async () => {
    const { blocks, skipped } = await htmlToBlocks(hostile, { resolveImage: resolveAll });
    const json = JSON.stringify(blocks);
    expect(json).not.toMatch(
      /<script|onerror|onclick|onload|onmouseover|javascript:|vbscript:|data:text|<iframe|<svg/i,
    );
    const parsed = parseContent({ blocks });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(JSON.stringify(parsed.content.blocks)).toBe(json);
    // Embedded media become `unconverted` blocks (checkChapter reports them), external images are never fetched.
    expect(types(blocks)).toContain('unconverted');
    expect(skipped.map((s) => s.code)).toEqual(expect.arrayContaining(['UNSUPPORTED_ELEMENT', 'EXTERNAL_IMAGE']));
  });

  it('an H5P iframe, a video and an inline SVG are unconverted blocks with their source', async () => {
    const { blocks } = await htmlToBlocks(
      '<iframe src="https://moodle.example/mod/h5p/embed.php?id=1"></iframe><video><source src="a.mp4"></video><svg><circle/></svg>',
    );
    expect(blocks.map((b) => b.type === 'unconverted' && b.data.text)).toEqual([
      'h5p: https://moodle.example/mod/h5p/embed.php?id=1',
      'video: a.mp4',
      'svg',
    ]);
  });

  it('real Moodle pages start at h3/h4: page levels map by rank under the subchapter (2, 3, 4), no level skipped', async () => {
    // Shape of a real Moodle book page (h1 header removed, then h3/h4/h5): the fixed shift made them all level 4.
    const levels = async (html: string) =>
      (await htmlToBlocks(html, { headingOffset: 1 })).blocks.map((b) => b.type === 'header' && b.data.level);
    expect(await levels('<h3>a</h3><h4>b</h4><h5>c</h5><h4>d</h4>')).toEqual([2, 3, 4, 3]);
    expect(await levels('<h4>a</h4><h5>b</h5>')).toEqual([2, 3]);
    expect(await levels('<h1>a</h1><h3>b</h3>')).toEqual([2, 3]);
    expect(await levels('<h2>a</h2>')).toEqual([2]);
    // Headings inside dropped content do not take a rank.
    expect(await levels('<template><h2>x</h2></template><h3>a</h3><h4>b</h4>')).toEqual([2, 3]);
  });

  it('page headings move one level down under the subchapter heading (headingOffset 1)', async () => {
    const { blocks } = await htmlToBlocks('<h1>a</h1><h2>b</h2><h3>c</h3><h6>d</h6>', { headingOffset: 1 });
    expect(blocks.map((b) => b.type === 'header' && b.data.level)).toEqual([2, 3, 4, 4]);
  });
});

describe('caps of one page (memory and CPU bounded)', () => {
  it(`more than ${IMPORT_LIMITS.htmlNodes} nodes → HtmlTooComplexError`, () => {
    expect(() => parsePage('<b>x</b>'.repeat(IMPORT_LIMITS.htmlNodes))).toThrow(HtmlTooComplexError);
    expect(() => parsePage('<b>x</b>'.repeat(IMPORT_LIMITS.htmlNodes / 2 - 10))).not.toThrow();
  });
  it(`deeper than ${IMPORT_LIMITS.htmlDepth} → HtmlTooComplexError`, () => {
    expect(() => parsePage('<div>'.repeat(IMPORT_LIMITS.htmlDepth + 5))).toThrow(HtmlTooComplexError);
    expect(() => parsePage('<div>'.repeat(IMPORT_LIMITS.htmlDepth - 5))).not.toThrow();
  });
  it('long inline text is cut to the schema limit (TEXT_TRUNCATED), never refused by the save', async () => {
    const { blocks, skipped } = await htmlToBlocks(`<p>${'a&amp;'.repeat(10_000)}</p>`);
    expect(parseContent({ blocks }).ok).toBe(true);
    expect(skipped.map((s) => s.code)).toContain('TEXT_TRUNCATED');
  });
  it('lists are capped (items and depth) and stay valid', async () => {
    const deep = `${'<ul><li>x'.repeat(30)}${'</li></ul>'.repeat(30)}`;
    const many = `<ol>${'<li>i</li>'.repeat(600)}</ol>`;
    const { blocks } = await htmlToBlocks(deep + many);
    expect(parseContent({ blocks }).ok).toBe(true);
  });
});

describe('NIT-5: an image inside a list item or a table cell is reported, not silently lost', () => {
  it('IMAGE_IN_INLINE', async () => {
    const { skipped } = await htmlToBlocks(
      '<ul><li>a <img src="x.png" alt="x"></li></ul><table><tr><td><img src="y.png"></td></tr></table>',
      { resolveImage: resolveAll },
    );
    expect(skipped.filter((s) => s.code === 'IMAGE_IN_INLINE')).toHaveLength(2);
  });
});

describe('a refused image in a paragraph is reported once, by why it was refused', () => {
  it.each([
    '<p><img src="https://example.org/x.png">text</p>',
    '<p><span><img src="https://example.org/x.png"></span>text</p>',
  ])('%s', async (html) => {
    const { blocks, skipped } = await htmlToBlocks(html);
    expect(skipped.map((s) => s.code)).toEqual(['EXTERNAL_IMAGE']);
    expect(blocks.map((b) => b.type)).toEqual(['paragraph']);
  });
});

describe('an image without a source in a paragraph is still reported', () => {
  it.each(['<p><img alt="x"></p>', '<p><img src="" data-src="a.png"></p>', '<p>t<img srcset="a.png 2x"></p>'])(
    '%s',
    async (html) => {
      const { skipped } = await htmlToBlocks(html);
      expect(skipped.map((s) => s.code)).toEqual(['IMAGE_IN_INLINE']);
    },
  );
});

describe('a link to an image inside the archive becomes an image block (user decision, M2-11 round 4)', () => {
  const resolve = async (src: string) =>
    src.includes('missing') ? { skip: { code: 'MISSING_IMAGE', source: src } } : { url: PNG };
  it('the link text stays as text; an image block with alt = link text follows its paragraph', async () => {
    const seen: string[] = [];
    const { blocks, skipped, images } = await htmlToBlocks(
      '<p>Viz <a href="Obr_21text.jpg" target="_blank">Obr. 1</a> a <a href="b.GIF"> </a>.</p><p>dál</p>',
      { resolveImage: async (src) => (seen.push(src), resolve(src)) },
    );
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'image', 'image', 'paragraph']);
    expect(blocks[0]?.data).toEqual({ text: 'Viz Obr. 1 a .' });
    expect(blocks[1]?.data).toMatchObject({ alt: 'Obr. 1', caption: '', file: { url: PNG } });
    // Empty link text → the file name as alt.
    expect(blocks[2]?.data).toMatchObject({ alt: 'b.GIF' });
    expect(seen).toEqual(['Obr_21text.jpg', 'b.GIF']);
    expect(images).toBe(2);
    expect(skipped).toEqual([]);
  });
  it('in a list item or a table cell, the image follows the list or the table', async () => {
    const { blocks } = await htmlToBlocks(
      '<ul><li><a href="x.png">X</a></li></ul><table><tr><td><a href="y.jpeg">Y</a></td></tr></table>',
      {
        resolveImage: resolve,
      },
    );
    expect(blocks.map((b) => b.type)).toEqual(['list', 'image', 'table', 'image']);
  });
  it('only JPG, PNG and GIF inside the archive: other files and web addresses stay links/text; zip-slip paths are not followed', async () => {
    const seen: string[] = [];
    const { blocks, skipped } = await htmlToBlocks(
      '<p><a href="doc.pdf">PDF</a> <a href="https://example.org/a.jpg">web</a> <a href="pic.svg">svg</a> <a href="missing.jpg">m</a></p>',
      { resolveImage: async (src) => (seen.push(src), resolve(src)) },
    );
    expect(blocks.map((b) => b.type)).toEqual(['paragraph']);
    expect(seen).toEqual(['missing.jpg']);
    expect(skipped).toEqual(
      expect.arrayContaining([
        { code: 'ARCHIVE_LINK', params: { count: 2 } },
        expect.objectContaining({ code: 'MISSING_IMAGE' }),
      ]),
    );
  });
});
