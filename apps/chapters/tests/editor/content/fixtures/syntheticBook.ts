// A synthetic book with the structure of an imported Moodle book (M2-11), made of invented neutral text: 224 blocks,
// every heading level, many paragraphs with bold, links (query strings with `&amp;`, a link inside bold), `<br>` in
// every position (also followed by a space, doubled, first and last), unordered lists up to three levels deep, one
// ordered list, images with alt only and with caption only. No real course content belongs in the repository.
import type { ChapterContent, ContentBlock } from '@mish/content';

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const link = (n: number, text: string) => `<a href="https://example.test/page?id=${n}&amp;view=${n % 5}">${text}</a>`;
const words = (n: number, count: number) =>
  Array.from({ length: count }, (_, i) => `slovo${(n * 7 + i) % 97}`).join(' ');

/** Paragraph k as one of a few shapes, cycling so every shape occurs many times. */
function paragraphText(k: number): string {
  switch (k % 10) {
    case 0:
      return `<b>Pojem ${k}</b> ${link(k, `odkaz ${k}`)}, ${words(k, 8)}.`;
    case 1:
      return `${words(k, 6)}<br>${words(k + 1, 6)}<br><br>${words(k + 2, 4)}<br>`;
    case 2:
      return `<b>Oddíl ${k}: ${link(k, `uvnitř tučného ${k}`)}</b> ${words(k, 5)}<br>`;
    case 3:
      return `${words(k, 5)}<br> ${words(k + 1, 5)}`; // a space after <br>: ProseMirror whitespace collapsing lost it
    case 4:
      return `<br>${words(k, 5)} <b>${words(k, 2)}</b> ${link(k, `a ${k}`)} <b>${words(k + 3, 2)}</b>`;
    case 5:
      return `${words(k, 260)} ${link(k, 'dlouhý odstavec')} ${words(k + 1, 40)}`; // long, ~1.4 kB
    default:
      return `${words(k, 12)}, <b>${words(k + 1, 2)}</b> ${words(k + 2, 3)}.<br><br>`;
  }
}

function listItems(k: number, depth: number): { content: string; items: ReturnType<typeof listItems> }[] {
  const count = 1 + (k % 7);
  return Array.from({ length: count }, (_, i) => ({
    content: `Položka ${k}.${depth}.${i} ${i % 3 === 0 ? `<b>tučně</b> ${link(k + i, 'odkaz')}` : words(k + i, 3)}${i % 4 === 1 ? '<br>' : ''}`,
    items: depth < 3 && k % 11 === 0 && i === 0 ? listItems(k + 1, depth + 1) : [],
  }));
}

export function syntheticBook(): ChapterContent {
  const blocks: ContentBlock[] = [];
  let n = 0;
  const id = () => `book-${++n}`;
  let p = 0;
  let l = 0;
  let img = 0;
  const list = () =>
    blocks.push({
      id: id(),
      type: 'list',
      data: { style: l === 3 ? 'ordered' : 'unordered', items: listItems(l++, 1) },
    });
  const image = () => {
    const k = img++;
    // 9 images carry an alt text only, the other 7 a caption only (empty alt)
    blocks.push({
      id: id(),
      type: 'image',
      data:
        k < 9
          ? { file: { url: PNG }, alt: `Obrázek ${k}`, caption: '' }
          : { file: { url: PNG }, alt: '', caption: `Obr. ${k}: ${words(k, 3)}` },
    });
  };
  // A paragraph, then (interleaved) a list after most of them and an image after every fifth.
  const paragraph = () => {
    blocks.push({ id: id(), type: 'paragraph', data: { text: paragraphText(p++) } });
    if (l < 66 && p % 6 !== 0) list();
    if (p % 5 === 0 && img < 16) image();
  };
  const header = (level: 1 | 2 | 3 | 4, k: number) => {
    blocks.push({
      id: id(),
      type: 'header',
      data: { level, text: k % 3 === 0 ? `<b>Kapitola ${level}.${k}</b> ${words(k, 2)}` : `Kapitola ${level}.${k}` },
    });
    paragraph();
  };

  let h2 = 0;
  let h3 = 0;
  let h4 = 0;
  // 7 chapters: 7 h1 + 15 h2 + 26 h3 + 14 h4 (62 headings), 80 paragraphs, 66 lists, 16 images = 224 blocks
  for (let c = 0; c < 7; c++) {
    header(1, c);
    for (let s = 0; s < (c < 1 ? 3 : 2) && h2 < 15; s++) {
      header(2, h2++);
      for (let t = 0; t < 2 && h3 < 26; t++) {
        const k = h3++;
        header(3, k);
        if (k < 18) paragraph();
        if (h4 < 14 && k % 2 === 0) header(4, h4++);
      }
    }
  }
  while (h4 < 14) header(4, h4++);
  while (p < 80) paragraph();
  while (l < 66) list();
  while (img < 16) image();
  return { blocks };
}
