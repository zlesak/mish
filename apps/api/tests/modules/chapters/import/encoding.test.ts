import { describe, expect, it } from 'vitest';
import { importMoodleArchive } from '../../../../src/modules/chapters/import/importer';
import { bufferSource } from '../../../../src/modules/chapters/import/zip';
import { buildZip, manifest } from './zip.fixture';

// #721: pages and the manifest in an encoding other than UTF-8.

/** The letters these tests use, as Windows-1250. */
const CP1250: Record<string, number> = { ž: 0x9e, š: 0x9a, ů: 0xf9, ň: 0xf2, ý: 0xfd, č: 0xe8, í: 0xed, á: 0xe1 };
const cp1250 = (text: string) => Buffer.from([...text].map((c) => CP1250[c] ?? c.charCodeAt(0)));
const SENTENCE = 'žlučník a kůň';

const run = async (page: Buffer, manifestXml?: Buffer) => {
  const xml =
    manifestXml ??
    Buffer.from(
      manifest({ items: [{ ref: 'r1', title: 'Sub' }], resources: [{ id: 'r1', href: 'p.html', files: [] }] }),
    );
  const zip = buildZip([
    { name: 'imsmanifest.xml', data: xml },
    { name: 'p.html', data: page },
  ]);
  const { name, content, summary } = await importMoodleArchive(bufferSource(zip), {});
  const texts = content.blocks.flatMap((b) => (b.type === 'paragraph' ? [b.data.text] : []));
  return { name, texts, skipped: summary.skipped };
};
const page = (meta: string) => `<html><head>${meta}</head><body><p>${SENTENCE}</p></body></html>`;

describe('import: the encoding of a page', () => {
  it.each([
    ['<meta charset="windows-1250">'],
    ['<META CHARSET=Windows-1250>'],
    ['<meta http-equiv="Content-Type" content="text/html; charset=windows-1250">'],
  ])('the declared one is respected: %s', async (meta) => {
    const { texts, skipped } = await run(cp1250(page(meta)));
    expect(texts).toEqual([SENTENCE]);
    expect(skipped).toEqual([]);
  });

  it('UTF-8 bytes are read as UTF-8 whatever the page declares', async () => {
    const { texts, skipped } = await run(Buffer.from(page('<meta charset="windows-1250">')));
    expect(texts).toEqual([SENTENCE]);
    expect(skipped).toEqual([]);
  });

  it('UTF-16 with a byte order mark is read', async () => {
    const { texts, skipped } = await run(Buffer.from(`\uFEFF${page('')}`, 'utf16le'));
    expect(texts).toEqual([SENTENCE]);
    expect(skipped).toEqual([]);
  });

  it.each([
    ['no declaration', ''],
    ['an unknown one', '<meta charset="x-nothing">'],
    ['a wrong one (UTF-8)', '<meta charset="utf-8">'],
  ])('%s: the page comes in with a warning that names it', async (_, meta) => {
    const { skipped } = await run(cp1250(page(meta)));
    expect(skipped).toMatchObject([{ code: 'PAGE_ENCODING', source: 'p.html' }]);
  });

  it.each(['windows-1250', 'windows-1252', 'utf-8'])(
    'a page that is UTF-8 but for one byte stays UTF-8 and is reported (declares %s)',
    async (charset) => {
      const [before, after] = page(`<meta charset="${charset}">`).split('</p>');
      const { texts, skipped } = await run(
        Buffer.concat([Buffer.from(before!), Buffer.from([0xff]), Buffer.from(`</p>${after!}`)]),
      );
      expect(texts).toEqual([`${SENTENCE}\uFFFD`]);
      expect(skipped).toMatchObject([{ code: 'PAGE_ENCODING', source: 'p.html' }]);
    },
  );

  it('a page two items use is reported once', async () => {
    const xml = manifest({
      items: [
        { ref: 'r1', title: 'A' },
        { ref: 'r1', title: 'B' },
      ],
      resources: [{ id: 'r1', href: 'p.html', files: [] }],
    });
    const { skipped } = await run(cp1250(page('')), Buffer.from(xml));
    expect(skipped).toMatchObject([{ code: 'PAGE_ENCODING', source: 'p.html' }]);
  });

  it('the manifest follows its XML declaration', async () => {
    const xml = manifest({
      title: 'žlučník',
      items: [{ ref: 'r1', title: 'Sub' }],
      resources: [{ id: 'r1', href: 'p.html', files: [] }],
    }).replace('UTF-8', 'windows-1250');
    const { name, skipped } = await run(Buffer.from(page('')), cp1250(xml));
    expect(name).toBe('žlučník');
    expect(skipped).toEqual([]);
  });
});
