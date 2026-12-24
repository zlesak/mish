import { defaultTreeAdapter, parseFragment, type DefaultTreeAdapterMap, type TreeAdapter } from 'parse5';
import {
  checkImageDataUrl,
  isExternalHref,
  sanitizeInline,
  type ContentBlock,
  type ImageBlock,
  type ListItem,
} from '@mish/content';
import { CONTENT_LIMITS } from '@mish/content/schema';
import { IMPORT_LIMITS, type ImportLimits } from './limits';

// Port of the old htmlToEditorJsConverter (mishappfrontend …/markdownConvertors/htmlToEditorJsConverter.ts) for the
// server, onto the v1 blocks of @mish/content (ADR 0005 R33).
//
// The HTML is parsed the way a browser parses it (parse5) with a guarded tree adapter: at most `htmlNodes` nodes and
// `htmlDepth` levels, so a hostile page cannot make the tree (memory) or the parser's scope scans (CPU) grow past the
// caps; the page itself is at most `htmlBytes`. The whitelist runs while walking the tree, before a block exists:
// only the elements below become blocks, script/style/template and friends are dropped with their content, embedded
// media become `unconverted` blocks, and inline content is rebuilt from text and the inline whitelist of
// @mish/content (b, i, u, s, code, br, a[href] absolute) and then passed through `sanitizeInline`. `parseContent` runs
// on the whole document afterwards (the same check as a save).
//
// Differences from the old converter (orchestrator decisions on M2-11):
// - headings: v1 has levels 1–4, and level 1 starts a subchapter (CH-015), so `headingOffset` shifts page headings
//   (the import passes 1: h1 → 2, h2 → 3, h3–h6 → 4); without it h5/h6 become 4;
// - <hr> (old `delimiter`) is dropped: there is no such block in v1;
// - relative links (old `data-target-id` "interlinks" to images of the archive) keep only their text and are counted
//   in the summary (`ARCHIVE_LINK`); absolute http(s)/mailto links stay; a link without a scheme to another server
//   (`//host`, `/\host`, `\\host`) keeps only its text, as on a save (`safeHref`, #373);
// - an image keeps `alt` as the alt text (required in v1, #49) and the paragraph text as its caption; the old `interlink`
//   field does not exist in v1; the image source comes from the archive through `resolveImage` as a data URL;
// - nested lists stay nested (the old one flattened every <li>).

/** One thing the import did not take over, for `MoodleImportSummary.skipped`. */
export interface SkippedItem {
  readonly code: string;
  readonly source?: string;
  readonly params?: Record<string, unknown>;
}

export type ImageResolution = { readonly url: string } | { readonly skip: SkippedItem };

export interface ConvertOptions {
  /** Added to h1–h6 levels (clamped to 1–4). */
  readonly headingOffset?: number;
  /** The data URL of an image referenced by a relative `src`, or why it is skipped. Default: missing. */
  readonly resolveImage?: (src: string) => Promise<ImageResolution>;
  /** Block id generator shared by the whole document. */
  readonly nextId?: () => string;
  /** Blocks still allowed in the document. */
  readonly blocksLeft?: () => number;
  /** Where the page lives in the archive (summary `source`). */
  readonly source?: string;
  readonly limits?: ImportLimits;
}

export interface ConvertResult {
  readonly blocks: ContentBlock[];
  readonly skipped: SkippedItem[];
  /** Image blocks created. */
  readonly images: number;
}

/** Detailed skipped items per page; the rest is only counted. */
export const MAX_PAGE_SKIPPED = 50;

/** The page could not be parsed within the caps (`HTML_TOO_COMPLEX`). */
export class HtmlTooComplexError extends Error {}

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];
type ParentNode = DefaultTreeAdapterMap['parentNode'];

/** parse5's default adapter with a node budget and a depth limit (memory and CPU caps for one page). */
function guardedAdapter(limits: ImportLimits): TreeAdapter<DefaultTreeAdapterMap> {
  let nodes = 0;
  const depth = new WeakMap<object, number>();
  const count = () => {
    if (++nodes > limits.htmlNodes) throw new HtmlTooComplexError('too many nodes');
  };
  const place = (parent: ParentNode, child: Node) => {
    const d = (depth.get(parent) ?? 0) + 1;
    if (d > limits.htmlDepth) throw new HtmlTooComplexError('too deep');
    depth.set(child, d);
  };
  return {
    ...defaultTreeAdapter,
    createElement(tagName, namespaceURI, attrs) {
      count();
      return defaultTreeAdapter.createElement(tagName, namespaceURI, attrs);
    },
    createCommentNode(data) {
      count();
      return defaultTreeAdapter.createCommentNode(data);
    },
    appendChild(parent, child) {
      place(parent, child);
      defaultTreeAdapter.appendChild(parent, child);
    },
    insertBefore(parent, child, reference) {
      place(parent, child);
      defaultTreeAdapter.insertBefore(parent, child, reference);
    },
    insertText(parent, text) {
      const last = parent.childNodes[parent.childNodes.length - 1];
      if (!last || last.nodeName !== '#text') count();
      defaultTreeAdapter.insertText(parent, text);
    },
    insertTextBefore(parent, text, reference) {
      count();
      defaultTreeAdapter.insertTextBefore(parent, text, reference);
    },
  };
}

/** Parses one page within the caps; throws HtmlTooComplexError past them. */
export function parsePage(html: string, limits: ImportLimits = IMPORT_LIMITS) {
  return parseFragment(html, { treeAdapter: guardedAdapter(limits) });
}

const isElement = (node: Node): node is Element => 'tagName' in node;
const attr = (el: Element, name: string) => el.attrs.find((a) => a.name === name)?.value;

/** Dropped with everything inside (never text, never blocks). */
const DROPPED = new Set([
  'script',
  'style',
  'template',
  'noscript',
  'head',
  'title',
  'meta',
  'link',
  'base',
  'button',
  'input',
  'select',
  'textarea',
  'option',
  'hr',
  'br',
  'wbr',
]);
/** Embedded content the import cannot convert: an `unconverted` block the check reports (MOODLE_BLOCK_UNCONVERTED). */
const UNCONVERTED = new Set(['iframe', 'video', 'audio', 'object', 'embed', 'canvas', 'svg', 'math', 'form', 'applet']);
const CONTAINERS = new Set([
  'div',
  'section',
  'article',
  'body',
  'main',
  'header',
  'footer',
  'aside',
  'nav',
  'figure',
  'center',
  'details',
  'html',
]);
const INLINE_FORMAT: Readonly<Record<string, string>> = {
  b: 'b',
  strong: 'b',
  i: 'i',
  em: 'i',
  u: 'u',
  ins: 'u',
  s: 's',
  strike: 's',
  del: 's',
  code: 'code',
  kbd: 'code',
  tt: 'code',
};
/** Inline-level elements that keep their own formatting when they stand alone at block level. */
const INLINE_LEVEL = new Set([
  ...Object.keys(INLINE_FORMAT),
  'a',
  'span',
  'mark',
  'sub',
  'sup',
  'small',
  'big',
  'font',
]);

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');
const ABSOLUTE = /^(?:https?:|mailto:)/i;
/** Linked figures the import turns into image blocks (user decision: JPG, PNG, GIF). */
const LINKED_IMAGE = /\.(?:jpe?g|png|gif)$/i;
const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const isAbsoluteUrl = (url: string) => /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(url);

/** Truncates text so that its escaped form fits `max` characters. */
function fitEscaped(text: string, max: number): string {
  let out = '';
  for (const ch of text) {
    const piece = escapeText(ch);
    if (out.length + piece.length > max) break;
    out += piece;
  }
  return out;
}

const plainText = (node: Node): string => {
  if (node.nodeName === '#text') return (node as DefaultTreeAdapterMap['textNode']).value;
  if (!isElement(node) || DROPPED.has(node.tagName)) return '';
  return node.childNodes.map(plainText).join('');
};
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

export async function htmlToBlocks(html: string, options: ConvertOptions = {}): Promise<ConvertResult> {
  const limits = options.limits ?? IMPORT_LIMITS;
  const fragment = parsePage(html, limits);
  let counter = 0;
  const nextId = options.nextId ?? (() => `b${++counter}`);
  const blocksLeft = options.blocksLeft ?? (() => Number.POSITIVE_INFINITY);
  const resolveImage =
    options.resolveImage ?? (async (src: string) => ({ skip: { code: 'MISSING_IMAGE', source: src } }) as const);
  const offset = options.headingOffset ?? 0;
  const blocks: ContentBlock[] = [];
  const skipped: SkippedItem[] = [];
  let images = 0;
  let limitReported = false;

  const push = (block: ContentBlock) => {
    if (blocks.length >= blocksLeft()) {
      if (!limitReported) skip({ code: 'CONTENT_LIMIT', params: { reason: 'blocks' } });
      limitReported = true;
      return;
    }
    blocks.push(block);
  };
  // Bounded: links into the archive are counted (one summary item per page), other items kept up to MAX_PAGE_SKIPPED.
  let archiveLinks = 0;
  let overflow = 0;
  const skip = (item: SkippedItem) => {
    if (item.code === 'ARCHIVE_LINK') archiveLinks++;
    else if (skipped.length < MAX_PAGE_SKIPPED) skipped.push({ source: options.source, ...item });
    else overflow++;
  };

  const refused = new Set<Node>();
  /** Inline HTML of the children, rebuilt from the whitelist; long text falls back to plain text (TEXT_TRUNCATED). */
  const inline = (nodes: readonly Node[], max = CONTENT_LIMITS.inline): string => {
    const out = collapse(sanitizeInline(serializeInline(nodes, 0)));
    if (out.length <= max) return out;
    skip({ code: 'TEXT_TRUNCATED' });
    return fitEscaped(collapse(nodes.map(plainText).join('')), max);
  };
  const serializeInline = (nodes: readonly Node[], depth: number): string => {
    let out = '';
    for (const node of nodes) {
      if (node.nodeName === '#text') {
        out += escapeText((node as DefaultTreeAdapterMap['textNode']).value);
        continue;
      }
      if (!isElement(node) || DROPPED.has(node.tagName) || UNCONVERTED.has(node.tagName)) {
        if (isElement(node) && node.tagName === 'br') out += '<br>';
        continue;
      }
      // An image inside inline content (list item, cell, quote, heading) has no place in v1: reported (NIT-5).
      if (node.tagName === 'img') {
        // A paragraph's refused image is reported already, by why it was refused.
        if (!refused.has(node))
          skip({ code: 'IMAGE_IN_INLINE', params: { src: (attr(node, 'src') ?? '').slice(0, 200) } });
        continue;
      }
      if (depth > limits.htmlDepth) continue;
      const children = serializeInline(node.childNodes, depth + 1);
      const format = Object.hasOwn(INLINE_FORMAT, node.tagName) ? INLINE_FORMAT[node.tagName] : undefined;
      if (format) out += `<${format}>${children}</${format}>`;
      else if (node.tagName === 'a') {
        const href = (attr(node, 'href') ?? '').trim();
        if (ABSOLUTE.test(href)) {
          out += `<a href="${escapeAttr(href)}">${children}</a>`;
        } else if (isExternalHref(href)) {
          // No scheme, but another server (`//host`, `/\host`, `\\host`): neither a file of the archive nor a link
          // a save keeps (`safeHref`), so only the text stays, like a disallowed scheme (#373).
          out += children;
        } else {
          // A relative link to a JPG, PNG or GIF (the archive's figures): the text stays and the image follows the
          // block as an image block, alt = the link text (user decision, M2-11 round 4). Any other link into the
          // archive or a page anchor: the text stays and the summary counts it. Other schemes (javascript:, data:,
          // vbscript:) are dropped without a word.
          const relative = href !== '' && !/^[a-z][a-z0-9+.-]*:/i.test(href);
          if (relative && LINKED_IMAGE.test(href.split(/[?#]/, 1)[0] ?? '')) {
            const file = (href.split(/[?#]/, 1)[0] ?? '').split('/').pop() ?? '';
            const text = collapse(node.childNodes.map(plainText).join(''));
            linkedImages.push({ src: href, alt: (text || safeDecode(file)).slice(0, CONTENT_LIMITS.alt) });
          } else if (relative) skip({ code: 'ARCHIVE_LINK' });
          out += children;
        }
      } else out += children;
    }
    return out;
  };

  // With an offset (the import), a page's heading levels map by rank: its highest level → 1 + offset, the next → 2 +
  // offset, … capped at 4. Real Moodle pages start at h3/h4 (the h1 is the removed header); a fixed shift made them
  // all level 4 and skipped levels 2–3 (real-book check, M2-11). Without an offset (the ported converter): h5/h6 → 4.
  const rank = new Map<number, number>();
  if (options.headingOffset !== undefined) {
    const used = new Set<number>();
    const stack: Node[] = [...fragment.childNodes];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (!isElement(node) || DROPPED.has(node.tagName) || UNCONVERTED.has(node.tagName)) continue;
      if (/^h[1-6]$/.test(node.tagName)) used.add(Number(node.tagName.slice(1)));
      else stack.push(...node.childNodes);
    }
    [...used].sort((a, b) => a - b).forEach((level, i) => rank.set(level, i + 1));
  }
  const heading = (el: Element) => {
    const source = Number(el.tagName.slice(1));
    const level = Math.min(4, Math.max(1, (rank.get(source) ?? source) + offset)) as 1 | 2 | 3 | 4;
    const text = inline(el.childNodes);
    if (text) push({ id: nextId(), type: 'header', data: { text, level } });
  };

  const image = async (img: Element, caption = ''): Promise<ImageBlock | null> => {
    const src = (attr(img, 'src') ?? '').trim();
    const alt = (attr(img, 'alt') ?? '').slice(0, CONTENT_LIMITS.alt);
    let url: string | null = null;
    if (/^data:/i.test(src)) {
      const problem = checkImageDataUrl(src);
      if (problem === null) url = src;
      else skip({ code: problem === 'type' ? 'IMAGE_UNSUPPORTED_TYPE' : 'IMAGE_INVALID', params: { problem } });
    } else if (isAbsoluteUrl(src) || /^[a-z][a-z0-9+.-]*:/i.test(src)) {
      // Never fetched (no SSRF, no tracking pixels): the teacher adds the image in the editor.
      skip({ code: 'EXTERNAL_IMAGE', params: { src: src.slice(0, 200) } });
    } else if (src !== '') {
      const resolved = await resolveImage(src);
      if ('url' in resolved) url = resolved.url;
      else skip(resolved.skip);
    }
    if (url === null) return null;
    images++;
    return { id: nextId(), type: 'image', data: { file: { url }, alt, caption } };
  };

  const listItems = (list: Element, depth: number): ListItem[] => {
    const items: ListItem[] = [];
    for (const li of list.childNodes) {
      if (!isElement(li) || li.tagName !== 'li') continue;
      if (items.length >= CONTENT_LIMITS.listItems) {
        skip({ code: 'CONTENT_LIMIT', params: { reason: 'listItems' } });
        break;
      }
      const own = li.childNodes.filter((c) => !(isElement(c) && (c.tagName === 'ul' || c.tagName === 'ol')));
      const nested = li.childNodes.filter(
        (c): c is Element => isElement(c) && (c.tagName === 'ul' || c.tagName === 'ol'),
      );
      const children = depth >= CONTENT_LIMITS.listDepth ? [] : nested.flatMap((n) => listItems(n, depth + 1));
      items.push({ content: inline(own), items: children });
    }
    return items;
  };

  const table = (el: Element) => {
    const rows: Element[] = [];
    const collectRows = (node: Element, depth: number) => {
      for (const child of node.childNodes) {
        if (!isElement(child) || depth > 4) continue;
        if (child.tagName === 'tr') rows.push(child);
        else if (['thead', 'tbody', 'tfoot'].includes(child.tagName)) collectRows(child, depth + 1);
      }
    };
    collectRows(el, 0);
    if (rows.length > CONTENT_LIMITS.tableRows) skip({ code: 'CONTENT_LIMIT', params: { reason: 'tableRows' } });
    let withHeadings = false;
    const content = rows.slice(0, CONTENT_LIMITS.tableRows).map((row) => {
      const cells = row.childNodes.filter(
        (c): c is Element => isElement(c) && (c.tagName === 'td' || c.tagName === 'th'),
      );
      if (cells.some((c) => c.tagName === 'th')) withHeadings = true;
      if (cells.length > CONTENT_LIMITS.tableColumns)
        skip({ code: 'CONTENT_LIMIT', params: { reason: 'tableColumns' } });
      return cells.slice(0, CONTENT_LIMITS.tableColumns).map((c) => inline(c.childNodes));
    });
    const content_ = content.filter((r) => r.length > 0);
    const captionEl = el.childNodes.find((c): c is Element => isElement(c) && c.tagName === 'caption');
    if (content_.length === 0) return;
    push({
      id: nextId(),
      type: 'table',
      data: { withHeadings, content: content_, ...(captionEl ? { caption: inline(captionEl.childNodes) } : {}) },
    });
  };

  const unconverted = (el: Element) => {
    const tag = el.tagName;
    const raw =
      attr(el, 'src') ??
      attr(el, 'data') ??
      el.childNodes.map((c) => (isElement(c) ? (attr(c, 'src') ?? '') : '')).find(Boolean) ??
      '';
    // Only a web address or a path is kept as the hint for the teacher; any other scheme (javascript:, data:) is not.
    const src =
      /^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) && !/^https?:/i.test(raw.trim()) ? '' : raw.trim().slice(0, 500);
    const element = tag === 'iframe' && /h5p/i.test(src) ? 'h5p' : tag;
    skip({ code: 'UNSUPPORTED_ELEMENT', params: { element, ...(src ? { src } : {}) } });
    push({ id: nextId(), type: 'unconverted', data: { origin: 'moodle', text: src ? `${element}: ${src}` : element } });
  };

  const paragraph = async (el: Element) => {
    // A paragraph with an image is the image, with the paragraph's other text as its caption (as the old converter).
    const img = findFirst(el, 'img');
    if (img) {
      const caption = collapse(
        el.childNodes
          .filter((c) => c !== img)
          .map(plainText)
          .join(' '),
      );
      const block = await image(img, fitEscaped(caption, CONTENT_LIMITS.inline));
      if (block) {
        push(block);
        return;
      }
      // Without a source nothing was said above; with one, why it was refused.
      if ((attr(img, 'src') ?? '').trim() !== '') refused.add(img);
    }
    const text = inline(el.childNodes);
    if (text) push({ id: nextId(), type: 'paragraph', data: { text } });
  };

  /** Images linked from the inline content of the current block, added right after it. */
  const linkedImages: { src: string; alt: string }[] = [];
  const flushLinked = async () => {
    for (const linked of linkedImages.splice(0)) {
      const resolved = await resolveImage(linked.src);
      if (!('url' in resolved)) {
        skip(resolved.skip);
        continue;
      }
      images++;
      push({ id: nextId(), type: 'image', data: { file: { url: resolved.url }, alt: linked.alt, caption: '' } });
    }
  };

  const walk = async (nodes: readonly Node[], depth: number): Promise<void> => {
    for (const node of nodes) {
      await flushLinked();
      if (node.nodeName === '#text') {
        const text = collapse((node as DefaultTreeAdapterMap['textNode']).value);
        if (text) push({ id: nextId(), type: 'paragraph', data: { text: fitEscaped(text, CONTENT_LIMITS.inline) } });
        continue;
      }
      if (!isElement(node) || DROPPED.has(node.tagName)) continue;
      const tag = node.tagName;
      if (/^h[1-6]$/.test(tag)) heading(node);
      else if (tag === 'p') await paragraph(node);
      else if (tag === 'ul' || tag === 'ol') {
        const items = listItems(node, 1);
        if (items.length > 0)
          push({ id: nextId(), type: 'list', data: { style: tag === 'ol' ? 'ordered' : 'unordered', items } });
      } else if (tag === 'blockquote') {
        const text = inline(node.childNodes);
        if (text) push({ id: nextId(), type: 'quote', data: { text, caption: '', alignment: 'left' } });
      } else if (tag === 'pre') {
        const code = findFirst(node, 'code') ?? node;
        const text = plainText(code).slice(0, CONTENT_LIMITS.code);
        if (text.trim()) push({ id: nextId(), type: 'code', data: { code: text } });
      } else if (tag === 'img') {
        const block = await image(node);
        if (block) push(block);
      } else if (tag === 'table') table(node);
      else if (UNCONVERTED.has(tag)) unconverted(node);
      else if (CONTAINERS.has(tag) && depth < limits.htmlDepth) await walk(node.childNodes, depth + 1);
      else {
        // Anything else with text becomes a paragraph (the old fallback); inline-level elements keep their formatting.
        const text = inline(INLINE_LEVEL.has(tag) ? [node] : node.childNodes);
        if (text) push({ id: nextId(), type: 'paragraph', data: { text } });
      }
    }
  };

  await walk(fragment.childNodes, 0);
  await flushLinked();
  // "Odkazy uvnitř archivu nepřevedeny" (decision on M2-11): one item with the count.
  if (archiveLinks > 0) skipped.push({ code: 'ARCHIVE_LINK', source: options.source, params: { count: archiveLinks } });
  if (overflow > 0) skipped.push({ code: 'MORE_SKIPPED', source: options.source, params: { count: overflow } });
  return { blocks, skipped, images };
}

/** The first descendant element with this tag (iterative, bounded by the tree size). */
function findFirst(root: Element, tag: string): Element | null {
  const stack: Node[] = [...root.childNodes].reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!isElement(node) || DROPPED.has(node.tagName)) continue;
    if (node.tagName === tag) return node;
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]!);
  }
  return null;
}
