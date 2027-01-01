// Chapter content (block JSON of @mish/content, R33) <-> the HTML Tiptap reads and writes (`setContent` / `getHTML`).
// The stored format stays the block JSON; only the editing surface is Tiptap (SPIKE-editor.md). Every block carries its
// id in `data-bid` (subchapters and their models are keyed by heading ids, #50), and every inline field goes back
// through `sanitizeInline`, the one whitelist of the server (the page then runs `parseContent` on the whole document).
import {
  sanitizeInline,
  type ChapterContent,
  type ContentBlock,
  type ListItem,
  type ListCounterType,
  tidyCredit,
  type WorkCredit,
} from '@mish/content';

export const escapeText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (text: string) => escapeText(text).replace(/"/g, '&quot;');
const attrs = (pairs: Record<string, string | undefined>) =>
  Object.entries(pairs)
    .filter((pair): pair is [string, string] => pair[1] !== undefined)
    .map(([name, value]) => ` ${name}="${escapeAttr(value)}"`)
    .join('');
const json = (value: unknown) => (value === undefined ? undefined : JSON.stringify(value));

const BLOCK_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

/** A new block id in the alphabet of Editor.js ids (10 characters, `^[A-Za-z0-9_-]{1,64}$` of the schema). */
export function newBlockId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => ID_ALPHABET[b & 63]).join('');
}

function itemsHtml(items: readonly ListItem[], tag: 'ul' | 'ol'): string {
  return items
    .map(
      (item) =>
        `<li${attrs({ 'data-meta': json(item.meta) })}><p>${item.content}</p>` +
        (item.items.length > 0 ? `<${tag}>${itemsHtml(item.items, tag)}</${tag}>` : '') +
        '</li>',
    )
    .join('');
}

const cell = (tag: 'th' | 'td', html: string) => `<${tag}><p>${html}</p></${tag}>`;

/** Block JSON -> Tiptap HTML. */
/**
 * `imageUrls`: imageId → `blob:` URL of the stored images already loaded (useChapterImages); an image by id keeps its id
 * in `data-image-id` either way, so it is saved as an id again (R58).
 */
export function toEditorHtml(content: ChapterContent, imageUrls: ReadonlyMap<string, string> = new Map()): string {
  return content.blocks
    .map((block) => {
      const bid = attrs({ 'data-bid': block.id });
      switch (block.type) {
        case 'paragraph':
          return `<p${bid}>${block.data.text}</p>`;
        case 'header':
          return `<h${block.data.level}${bid}>${block.data.text}</h${block.data.level}>`;
        case 'list': {
          const tag = block.data.style === 'ordered' ? 'ol' : 'ul';
          return `<${tag}${bid}${attrs({ 'data-meta': json(block.data.meta) })}>${itemsHtml(block.data.items, tag)}</${tag}>`;
        }
        case 'quote':
          return (
            `<blockquote${bid}${attrs({ 'data-align': block.data.alignment })}><p>${block.data.text}</p></blockquote>` +
            `<div data-caption-kind="quote">${block.data.caption}</div>`
          );
        case 'code':
          return `<pre${bid}><code>${escapeText(block.data.code)}</code></pre>`;
        case 'table': {
          const rows = block.data.content
            .map(
              (row, i) =>
                `<tr>${row.map((c) => cell(block.data.withHeadings && i === 0 ? 'th' : 'td', c)).join('')}</tr>`,
            )
            .join('');
          return `<table${bid}><tbody>${rows}</tbody></table><div data-caption-kind="table">${block.data.caption ?? ''}</div>`;
        }
        case 'image': {
          const { withBorder, withBackground, stretched } = block.data;
          const meta = { withBorder, withBackground, stretched };
          const hasMeta = Object.values(meta).some((v) => v !== undefined);
          const file = block.data.file;
          return `<img${bid}${attrs({
            src: 'url' in file ? file.url : (imageUrls.get(file.imageId) ?? ''),
            'data-image-id': 'imageId' in file ? file.imageId : undefined,
            alt: block.data.alt,
            'data-caption': block.data.caption,
            'data-credit': block.data.credit ? json(block.data.credit) : undefined,
            'data-meta': hasMeta ? json(meta) : undefined,
          })}>`;
        }
        case 'unconverted':
          return `<div${bid}${attrs({ 'data-unconverted': block.data.origin, 'data-text': block.data.text })}></div>`;
      }
    })
    .join('');
}

/** The origin of a picture as its node holds it (CH-069): JSON, or nothing. */
export function creditOf(attr: unknown): WorkCredit | undefined {
  if (typeof attr !== 'string' || attr === '') return undefined;
  try {
    return tidyCredit(JSON.parse(attr));
  } catch {
    return undefined;
  }
}

const inline = (el: Element | null | undefined) => (el ? sanitizeInline(el.innerHTML) : '');
const children = (el: Element, ...tags: string[]) => [...el.children].filter((c) => tags.includes(c.tagName));
/** Several paragraphs where the block holds one inline field (a cell, a quote, a list item): joined by line breaks. */
const paragraphs = (el: Element) => {
  const ps = children(el, 'P');
  return ps.length > 0 ? ps.map((p) => inline(p)).join('<br>') : '';
};
function meta<T>(el: Element, name = 'data-meta'): T | undefined {
  const raw = el.getAttribute(name);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function listItems(list: Element): ListItem[] {
  return children(list, 'LI').map((li) => {
    const nested = children(li, 'UL', 'OL')[0];
    const itemMeta = meta<Record<string, never>>(li);
    return { content: paragraphs(li), ...(itemMeta ? { meta: itemMeta } : {}), items: nested ? listItems(nested) : [] };
  });
}

type Draft = ContentBlock extends infer B ? (B extends { id: string } ? Omit<B, 'id'> : never) : never;

/** Tiptap HTML -> block JSON. Ids: kept when well-formed and unique, otherwise new (a split or pasted block). */
export function fromEditorHtml(html: string): ChapterContent {
  const body = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body;
  const blocks: ContentBlock[] = [];
  const used = new Set<string>();
  const idOf = (el: Element) => {
    const bid = el.getAttribute('data-bid');
    const id = bid && BLOCK_ID.test(bid) && !used.has(bid) ? bid : newBlockId();
    used.add(id);
    return id;
  };
  for (const el of body.children) {
    const tag = el.tagName;
    const captionKind = el.getAttribute('data-caption-kind');
    if (captionKind !== null) {
      const previous = blocks.at(-1);
      if (previous && previous.type === captionKind && previous.type === 'quote') {
        previous.data.caption = inline(el);
        continue;
      }
      if (previous && previous.type === captionKind && previous.type === 'table') {
        // The table's caption is optional in the format: an empty one is left out, as it came.
        const caption = inline(el);
        if (caption.trim() !== '') previous.data.caption = caption;
        continue;
      }
      // A caption left without its table or quote (cut, deleted) keeps its text as a paragraph.
      const text = inline(el);
      if (text.trim() !== '') blocks.push({ id: idOf(el), type: 'paragraph', data: { text } });
      continue;
    }
    let draft: Draft | undefined;
    if (tag === 'P') draft = { type: 'paragraph', data: { text: inline(el) } };
    else if (/^H[1-4]$/.test(tag))
      draft = { type: 'header', data: { text: inline(el), level: Number(tag[1]) as 1 | 2 | 3 | 4 } };
    else if (tag === 'DIV' && /^[1-4]$/.test(el.getAttribute('data-heading-level') ?? ''))
      draft = {
        type: 'header',
        data: { text: inline(el), level: Number(el.getAttribute('data-heading-level')) as 1 | 2 | 3 | 4 },
      };
    else if (tag === 'UL' || tag === 'OL') {
      const listMeta = meta<{ start?: number; counterType?: ListCounterType }>(el);
      draft = {
        type: 'list',
        data: {
          style: tag === 'OL' ? 'ordered' : 'unordered',
          ...(listMeta ? { meta: listMeta } : {}),
          items: listItems(el),
        },
      };
    } else if (tag === 'BLOCKQUOTE') {
      const align = el.getAttribute('data-align');
      draft = {
        type: 'quote',
        data: {
          text: paragraphs(el),
          caption: '',
          ...(align === 'left' || align === 'center' ? { alignment: align } : {}),
        },
      };
    } else if (tag === 'PRE') draft = { type: 'code', data: { code: el.textContent ?? '' } };
    else if (tag === 'TABLE') {
      const rows = [...el.querySelectorAll('tr')];
      draft = {
        type: 'table',
        data: {
          withHeadings: rows[0] !== undefined && rows[0].querySelector('th') !== null,
          content: rows.map((row) => children(row, 'TD', 'TH').map((c) => paragraphs(c))),
        },
      };
    } else if (tag === 'IMG') {
      const imageMeta = meta<{ withBorder?: boolean; withBackground?: boolean; stretched?: boolean }>(el) ?? {};
      const credit = creditOf(el.getAttribute('data-credit'));
      draft = {
        type: 'image',
        data: {
          // R58: a stored image is saved by its id (its blob: URL is only this page's view of it).
          file: el.hasAttribute('data-image-id')
            ? { imageId: el.getAttribute('data-image-id')! }
            : { url: el.getAttribute('src') ?? '' },
          alt: el.getAttribute('alt') ?? '',
          caption: sanitizeInline(el.getAttribute('data-caption') ?? ''),
          ...(credit ? { credit } : {}),
          ...imageMeta,
        },
      };
    } else if (tag === 'DIV' && el.hasAttribute('data-unconverted'))
      draft = { type: 'unconverted', data: { origin: 'moodle', text: el.getAttribute('data-text') ?? '' } };
    if (draft) blocks.push({ id: idOf(el), ...draft } as ContentBlock);
  }
  return { blocks };
}
