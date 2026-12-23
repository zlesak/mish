// The one inline-HTML whitelist (PLAN M2 §5, R34) for the server (save, import) and the browser (renderer).
//
// Inline HTML is never passed through. It is tokenized into text and tags, built into a tree of the allowed nodes
// only, and then either serialized again (`sanitizeInline`, stored by the server) or turned into React elements
// (`@mish/content/react`). Text is always escaped on output and only the attributes below are ever written, so the
// output is canonical: whatever a browser's parser would do differently from this tokenizer (mutation XSS through
// <noscript>, <svg>, <math>, broken comments) cannot add a tag or an attribute, it can only change which text is
// kept. Allowed: b, i, u, s, code, br, a[href] (http, https, mailto, relative) and
// mark.texture-link[data-model-id][data-texture-id][data-area-id] (area link by stable ids, CH-037, ADR 0009 R88).
// The old editor's colour links (`data-color`, `<a data-hex-color>`) name no area id: their text is kept, the link is not.
import type { AreaRef } from '../types.js';
import { decodeEntities, escapeAttribute, escapeText } from './entities.js';
import { areaRef, safeHref } from './url.js';

export type FormatTag = 'b' | 'i' | 'u' | 's' | 'code';

export type InlineNode =
  | { readonly kind: 'text'; text: string }
  | { readonly kind: 'br' }
  | { readonly kind: 'format'; readonly tag: FormatTag; children: InlineNode[] }
  | { readonly kind: 'link'; readonly href: string; children: InlineNode[] }
  | { readonly kind: 'area'; readonly area: AreaRef; children: InlineNode[] };

type ParentNode = Extract<InlineNode, { children: InlineNode[] }>;

/** Source tags mapped to the kept formatting tag (old editor content uses strong/em). */
const FORMAT: Readonly<Record<string, FormatTag>> = {
  b: 'b',
  strong: 'b',
  i: 'i',
  em: 'i',
  u: 'u',
  s: 's',
  strike: 's',
  del: 's',
  code: 'code',
};

/** Elements whose content is not text for a reader: dropped together with everything inside. */
const RAW_TEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'textarea', 'title']);
const DROP_SUBTREE = new Set(['svg', 'math', 'template', 'object', 'applet', 'select', 'head', 'frameset', 'canvas']);
/** Void elements: no end tag, never opened on the stack. */
const VOID = new Set([
  'area',
  'base',
  'basefont',
  'bgsound',
  'col',
  'embed',
  'frame',
  'hr',
  'image',
  'img',
  'input',
  'keygen',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);
/** Deeper nesting is unwrapped (bounded recursion in the renderer and serializer). */
export const MAX_INLINE_DEPTH = 16;

type Token =
  | { type: 'text'; text: string }
  | { type: 'start'; name: string; attrs: Map<string, string>; selfClosing: boolean }
  | { type: 'end'; name: string };

const NAME_CHAR = /[^\s/>]/;
const WS = /\s/;

/** Tokenizer close to the HTML one for what matters here: tags, attributes, comments and raw-text elements. */
function* tokenize(html: string): Generator<Token> {
  let i = 0;
  let text = '';
  const flush = function* (): Generator<Token> {
    if (text) yield { type: 'text', text: decodeEntities(text) };
    text = '';
  };
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      text += html.slice(i);
      break;
    }
    text += html.slice(i, lt);
    i = lt;
    const next = html[i + 1] ?? '';
    if (html.startsWith('<!--', i)) {
      yield* flush();
      // A comment ends at `-->`; `<!-->` and `<!--->` close immediately, as in a browser. Unclosed: up to the end.
      const end = html.indexOf('-->', i + 4);
      const abrupt = html.startsWith('<!-->', i) ? i + 5 : html.startsWith('<!--->', i) ? i + 6 : -1;
      i = abrupt !== -1 ? abrupt : end === -1 ? html.length : end + 3;
      continue;
    }
    if (next === '!' || next === '?' || (next === '/' && !/[A-Za-z]/.test(html[i + 2] ?? ''))) {
      // Bogus comment (doctype, CDATA, processing instruction, `</ x>`): up to the next `>`. `</>` is nothing.
      yield* flush();
      const end = html.indexOf('>', i + 2);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    const closing = next === '/';
    if (!/[A-Za-z]/.test(closing ? (html[i + 2] ?? '') : next)) {
      text += '<';
      i += 1;
      continue;
    }
    yield* flush();
    let j = i + (closing ? 2 : 1);
    let name = '';
    while (j < html.length && NAME_CHAR.test(html[j]!)) name += html[j++];
    name = name.toLowerCase();
    const attrs = new Map<string, string>();
    // Attributes: name, optional `=` and a quoted or unquoted value. A tag left open at the end is dropped.
    let closed = false;
    let selfClosing = false;
    while (j < html.length) {
      const c = html[j]!;
      if (c === '>') {
        closed = true;
        j += 1;
        break;
      }
      selfClosing = c === '/' && html[j + 1] === '>';
      if (WS.test(c) || c === '/') {
        j += 1;
        continue;
      }
      let attrName = '';
      // The first character may be `=` (a browser takes it as part of the name).
      do attrName += html[j++];
      while (j < html.length && !/[\s/>=]/.test(html[j]!));
      while (j < html.length && WS.test(html[j]!)) j += 1;
      let value = '';
      if (html[j] === '=') {
        j += 1;
        while (j < html.length && WS.test(html[j]!)) j += 1;
        const quote = html[j];
        if (quote === '"' || quote === "'") {
          const end = html.indexOf(quote, j + 1);
          if (end === -1) {
            j = html.length;
            break;
          }
          value = html.slice(j + 1, end);
          j = end + 1;
        } else {
          while (j < html.length && !/[\s>]/.test(html[j]!)) value += html[j++];
        }
      }
      const key = attrName.toLowerCase();
      if (!attrs.has(key)) attrs.set(key, decodeEntities(value));
    }
    // A tag still open at the end of the input is dropped together with the rest (as a browser does).
    if (!closed) break;
    i = j;
    if (closing) {
      yield { type: 'end', name };
      continue;
    }
    yield { type: 'start', name, attrs, selfClosing };
    // <plaintext> turns the rest of the input into raw text: dropped.
    if (name === 'plaintext') break;
    if (RAW_TEXT.has(name)) {
      // Raw text up to `</name` followed by whitespace, `/` or `>`; its content is dropped (never text, never tags).
      // (A regular expression, not indexOf on a lower-cased copy: lower-casing can change the length of the text.)
      const closer = new RegExp(`</${name}(?=[\\s/>]|$)`, 'gi');
      closer.lastIndex = i;
      const end = closer.exec(html)?.index ?? -1;
      // Never closed: the rest of the input is raw text, dropped.
      if (end === -1) break;
      const gt = html.indexOf('>', end);
      i = gt === -1 ? html.length : gt + 1;
      yield { type: 'end', name };
    }
  }
  yield* flush();
}

interface OpenEntry {
  readonly name: string;
  /** The kept node, or null for a tag that is unwrapped (its children go to the nearest kept ancestor). */
  readonly node: ParentNode | null;
  /** Where text and children go while this entry is the innermost: its node's children or the nearest kept one's. */
  readonly target: InlineNode[];
  /** Kept nodes on the stack up to and including this entry (depth limit). */
  readonly kept: number;
  /** Whether this entry or one below it is a link or an area link (no link inside a link). */
  readonly inLink: boolean;
}

function appendText(children: InlineNode[], text: string): void {
  // NUL is dropped (a browser replaces it); everything else is text.
  const clean = text.replace(/\0/g, '');
  if (!clean) return;
  const last = children[children.length - 1];
  if (last?.kind === 'text') last.text += clean;
  else children.push({ kind: 'text', text: clean });
}

/** Parses inline HTML into the whitelisted tree. Never throws; anything not allowed is unwrapped or dropped. */
export function parseInline(html: string): InlineNode[] {
  const root: InlineNode[] = [];
  // Every lookup is O(1) per token (DEVCR-M2-2 MINOR-1): the innermost entry carries the insertion target, the kept
  // depth and whether a link is open; end tags find their entry through the positions of each open tag name.
  const stack: OpenEntry[] = [];
  const positions = new Map<string, number[]>();
  let drop: { name: string; depth: number } | null = null;

  const top = (): OpenEntry | undefined => stack[stack.length - 1];
  const current = (): InlineNode[] => top()?.target ?? root;
  const pop = (): void => {
    const entry = stack.pop()!;
    positions.get(entry.name)!.pop();
  };

  for (const token of tokenize(html)) {
    if (drop) {
      if (token.type === 'start' && token.name === drop.name) drop.depth += 1;
      if (token.type === 'end' && token.name === drop.name && --drop.depth === 0) drop = null;
      continue;
    }
    if (token.type === 'text') {
      appendText(current(), token.text);
      continue;
    }
    if (token.type === 'end') {
      const open = positions.get(token.name);
      const at = open?.[open.length - 1];
      // Closing pops everything above the entry: amortized O(1), each entry is popped once.
      if (at !== undefined) while (stack.length > at) pop();
      continue;
    }
    const { name, attrs } = token;
    if (RAW_TEXT.has(name)) {
      // The tokenizer already skipped the raw text and emitted the end tag; ignore both.
      drop = { name, depth: 1 };
      continue;
    }
    if (DROP_SUBTREE.has(name)) {
      // `<svg/>` is an empty element in foreign content; anything else drops up to its end tag.
      if (!token.selfClosing) drop = { name, depth: 1 };
      continue;
    }
    if (name === 'br') {
      current().push({ kind: 'br' });
      continue;
    }
    if (VOID.has(name)) continue;

    const parent = top();
    const kept = parent?.kept ?? 0;
    const inLink = parent?.inLink ?? false;
    let node: ParentNode | null = null;
    const tooDeep = kept >= MAX_INLINE_DEPTH;
    // Own entries only: `<constructor>` is an unknown tag, not the property every object has.
    const format = Object.hasOwn(FORMAT, name) ? FORMAT[name] : undefined;
    if (format && !tooDeep) node = { kind: 'format', tag: format, children: [] };
    else if ((name === 'mark' || name === 'a') && !tooDeep && !inLink) {
      // Area link: mark.texture-link with the stable ids (CH-037). The old editor's <a data-texture-id data-hex-color>
      // (textureColorLinkTool) is still recognised as an area link, so it never turns into a plain link, but without an
      // area id it keeps only its text (D8: no stored content to convert).
      const isArea =
        (name === 'mark' && (attrs.get('class') ?? '').split(/\s+/).includes('texture-link')) ||
        (name === 'a' && attrs.has('data-texture-id'));
      if (isArea) {
        const area = areaRef(attrs.get('data-model-id'), attrs.get('data-texture-id'), attrs.get('data-area-id'));
        if (area) node = { kind: 'area', area, children: [] };
      } else if (name === 'a') {
        const href = safeHref(attrs.get('href') ?? '');
        if (href !== null) node = { kind: 'link', href, children: [] };
      }
    }
    if (node) current().push(node);
    let open = positions.get(name);
    if (!open) positions.set(name, (open = []));
    open.push(stack.length);
    stack.push({
      name,
      node,
      target: node ? node.children : current(),
      kept: kept + (node ? 1 : 0),
      inLink: inLink || node?.kind === 'link' || node?.kind === 'area',
    });
  }
  return normalize(root);
}

/**
 * Drops empty elements (except br) and merges adjacent text, so serialize → parse gives the same tree. A link or area
 * link whose text is blank is unwrapped (DEVCR-M2-2 MINOR-2): a button or link without a name fails a screen reader.
 */
function normalize(nodes: InlineNode[]): InlineNode[] {
  const out: InlineNode[] = [];
  const append = (node: InlineNode) => (node.kind === 'text' ? appendText(out, node.text) : out.push(node));
  for (const node of nodes) {
    if (node.kind === 'text' || node.kind === 'br') {
      append(node);
      continue;
    }
    const children = normalize(node.children);
    if (children.length === 0) continue;
    if ((node.kind === 'link' || node.kind === 'area') && inlineText(children).trim() === '') {
      children.forEach(append);
      continue;
    }
    out.push({ ...node, children });
  }
  return out;
}

/** Serializes the whitelisted tree: escaped text and only the attributes the whitelist allows. */
export function serializeInline(nodes: readonly InlineNode[]): string {
  let out = '';
  for (const node of nodes) {
    switch (node.kind) {
      case 'text':
        out += escapeText(node.text);
        break;
      case 'br':
        out += '<br>';
        break;
      case 'format':
        out += `<${node.tag}>${serializeInline(node.children)}</${node.tag}>`;
        break;
      case 'link':
        out += `<a href="${escapeAttribute(node.href)}">${serializeInline(node.children)}</a>`;
        break;
      case 'area': {
        const { modelId, textureId, areaId } = node.area;
        out +=
          `<mark class="texture-link" data-model-id="${escapeAttribute(modelId)}" ` +
          `data-texture-id="${escapeAttribute(textureId)}" data-area-id="${escapeAttribute(areaId)}">` +
          `${serializeInline(node.children)}</mark>`;
        break;
      }
    }
  }
  return out;
}

/** The whitelist applied to inline HTML (idempotent: sanitizeInline(sanitizeInline(x)) === sanitizeInline(x)). */
export function sanitizeInline(html: string): string {
  return serializeInline(parseInline(html));
}

/** Plain text of an inline tree; a line break counts as a space. */
export function inlineText(nodes: readonly InlineNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.kind === 'text') out += node.text;
    else if (node.kind === 'br') out += ' ';
    else out += inlineText(node.children);
  }
  return out;
}

/** Plain text of inline HTML (tags removed, references decoded). */
export const plainText = (html: string): string => inlineText(parseInline(html));
