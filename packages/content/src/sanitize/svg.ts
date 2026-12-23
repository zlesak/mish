// SVG whitelist (CH-027, #115, M2-11): an SVG from a Moodle archive is stored only in the form this function writes,
// and shown only through <img> (the renderer never inlines it), where a browser runs no script and loads nothing.
// The whitelist is the second line: it keeps the drawing and drops everything that could act or reach out.
//
// It is a small XML reader of its own, bounded by construction:
// - no DTD processing at all: `<!DOCTYPE`, `<!ENTITY`, CDATA and processing instructions (other than a leading
//   `<?xml …?>`) refuse the file, so there is no entity to expand (billion laughs) and nothing external to load;
// - only the five XML entities and numeric character references are decoded; any other `&name;` refuses the file;
// - one pass over the text, every step moves forward; the open-element stack is at most MAX_SVG_DEPTH deep and each
//   element has at most MAX_SVG_ATTRIBUTES attributes (a Set finds duplicates), so time is linear in the input;
// - memory is the output (never longer than the input plus the root's xmlns) and the stack.
// No `use`/`symbol` (DEVCR-M2-11 MAJOR-4: nested `<use>` multiplies instances, 10^7 from 2 kB, and freezes the reader's
// browser even inside <img>); `href` then only chains gradients, which is linear.
// Kept: drawing elements and presentation attributes; `href`/`xlink:href` only as `#fragment` (written as `href`); `url(…)` only as
// `url(#fragment)`. Dropped with everything inside: script, style, foreignObject, image, a, animation and any element
// not listed. The output is canonical, so `sanitizeSvg(out) === out`: the image check accepts exactly such SVGs.

import type { ImageUrlProblem } from './url.js';
// The limit by the core's package name (as the schema imports the core): on the editor's route the shared core's copy
// is used, not a second one in the schema's chunk (MF-01, M2-10).
import { MAX_SVG_BYTES } from '@mish/content';

export { MAX_SVG_BYTES };
export const MAX_SVG_DEPTH = 64;
export const MAX_SVG_ELEMENTS = 10_000;
export const MAX_SVG_ATTRIBUTES = 64;

const SVG_NS = 'http://www.w3.org/2000/svg';

const ELEMENTS = new Set([
  'svg',
  'g',
  'defs',
  'title',
  'desc',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'marker',
]);
/** Elements whose text is part of the drawing; text anywhere else is dropped. */
const TEXT_ELEMENTS = new Set(['text', 'tspan', 'title', 'desc']);

const ATTRIBUTES = new Set([
  'id',
  'version',
  'viewBox',
  'preserveAspectRatio',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'fx',
  'fy',
  'dx',
  'dy',
  'd',
  'points',
  'transform',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'opacity',
  'clip-path',
  'clip-rule',
  'clipPathUnits',
  'visibility',
  'display',
  'color',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'letter-spacing',
  'text-anchor',
  'dominant-baseline',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientUnits',
  'gradientTransform',
  'spreadMethod',
  'marker-start',
  'marker-mid',
  'marker-end',
  'markerWidth',
  'markerHeight',
  'markerUnits',
  'refX',
  'refY',
  'orient',
  'href',
]);

const NAME = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;
const FRAGMENT = /^#[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
const URL_CALL = /url\s*\(/gi;
/** Sticky: tested at each `url(` without copying the rest of the value (linear, DEVCR-M2-11 MAJOR-1). */
const LOCAL_URL_AT = /url\(#[A-Za-z_][A-Za-z0-9_.:-]{0,127}\)/iy;
// eslint-disable-next-line no-control-regex -- control characters other than tab, LF and CR are what it looks for
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const WS = /[\t\n\r ]/;
const XML_ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

class Refused extends Error {}
const refuse = (why: string): never => {
  throw new Refused(why);
};

/** Decodes the XML entities and character references; anything else refuses the file (no DTD, no named entities). */
function decodeXml(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&([^;&\s]{0,12});?/g, (whole, body: string) => {
    if (!whole.endsWith(';')) return refuse('bare ampersand');
    if (Object.hasOwn(XML_ENTITIES, body)) return XML_ENTITIES[body]!;
    const num = /^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/.exec(body);
    if (!num) return refuse(`entity ${body}`);
    const code = num[1] !== undefined ? Number.parseInt(num[1], 16) : Number(num[2]);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return refuse('character reference');
    return String.fromCodePoint(code);
  });
}

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');

/** Whether a kept attribute's value is safe: local fragments only, no control characters. */
function safeValue(name: string, value: string): boolean {
  if (CONTROL.test(value)) return false;
  if (name === 'href') return FRAGMENT.test(value);
  // Every url( … ) must be url(#fragment); nothing else may follow "url(" (no external file, no data: image).
  for (const m of value.matchAll(URL_CALL)) {
    LOCAL_URL_AT.lastIndex = m.index;
    if (!LOCAL_URL_AT.test(value)) return false;
  }
  return !/javascript:|expression\s*\(/i.test(value);
}

interface Open {
  readonly name: string;
  readonly kept: boolean;
  /** Whether the start tag of a kept element has been closed with `>` (it has content). */
  hasContent: boolean;
}

/**
 * The whitelisted, canonical form of an SVG document, or `null` when the file is refused (not well-formed XML, a DTD,
 * entities, over a limit, or a root that is not `<svg>`).
 */
export function sanitizeSvg(input: string): string | null {
  if (input.length > MAX_SVG_BYTES) return null;
  try {
    return run(input);
  } catch (e) {
    if (e instanceof Refused) return null;
    throw e;
  }
}

function run(input: string): string {
  let i = input.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < input.length && WS.test(input[i]!)) i += 1;
  if (input.startsWith('<?xml', i) && /[\s?]/.test(input[i + 5] ?? '')) {
    const end = input.indexOf('?>', i);
    if (end === -1) refuse('xml declaration');
    i = end + 2;
  }
  let out = '';
  const stack: Open[] = [];
  let elements = 0;
  let rootSeen = false;

  const openParentContent = () => {
    const parent = stack[stack.length - 1];
    if (parent?.kept && !parent.hasContent) {
      out += '>';
      parent.hasContent = true;
    }
  };

  while (i < input.length) {
    const lt = input.indexOf('<', i);
    const textEnd = lt === -1 ? input.length : lt;
    if (textEnd > i) {
      const text = decodeXml(input.slice(i, textEnd));
      const top = stack[stack.length - 1];
      if (!top) {
        if (text.trim() !== '') refuse('text outside the root');
      } else if (top.kept && TEXT_ELEMENTS.has(top.name) && text !== '') {
        if (CONTROL.test(text)) refuse('control character');
        openParentContent();
        out += escapeText(text);
      }
      i = textEnd;
      if (lt === -1) break;
    }
    if (input.startsWith('<!--', i)) {
      const end = input.indexOf('-->', i + 4);
      if (end === -1) refuse('unclosed comment');
      i = end + 3;
      continue;
    }
    // DOCTYPE, ENTITY, CDATA, processing instructions: refused outright (no DTD processing, D2).
    if (input[i + 1] === '!' || input[i + 1] === '?') refuse('markup declaration');
    if (input[i + 1] === '/') {
      const gt = input.indexOf('>', i + 2);
      if (gt === -1) refuse('unclosed end tag');
      const name = input.slice(i + 2, gt).trimEnd();
      const top = stack.pop();
      if (!top || top.name !== name) refuse('mismatched end tag');
      if (top!.kept) out += top!.hasContent ? `</${name}>` : '/>';
      i = gt + 1;
      continue;
    }
    // A start tag.
    let j = i + 1;
    while (j < input.length && !WS.test(input[j]!) && input[j] !== '/' && input[j] !== '>') j += 1;
    const name = input.slice(i + 1, j);
    if (!NAME.test(name)) refuse('element name');
    if (stack.length === 0 && (rootSeen || name !== 'svg')) refuse('root');
    if (stack.length >= MAX_SVG_DEPTH) refuse('depth');
    if (++elements > MAX_SVG_ELEMENTS) refuse('elements');
    rootSeen = true;
    const attrs: [string, string][] = [];
    const seen = new Set<string>();
    let selfClosing = false;
    for (;;) {
      while (j < input.length && WS.test(input[j]!)) j += 1;
      if (j >= input.length) refuse('unclosed start tag');
      if (input[j] === '>') {
        j += 1;
        break;
      }
      if (input[j] === '/' && input[j + 1] === '>') {
        selfClosing = true;
        j += 2;
        break;
      }
      const nameStart = j;
      while (j < input.length && !WS.test(input[j]!) && input[j] !== '=' && input[j] !== '>' && input[j] !== '/')
        j += 1;
      const attrName = input.slice(nameStart, j);
      if (!NAME.test(attrName)) refuse('attribute name');
      while (j < input.length && WS.test(input[j]!)) j += 1;
      if (input[j] !== '=') refuse('attribute without value');
      j += 1;
      while (j < input.length && WS.test(input[j]!)) j += 1;
      const quote = input[j];
      if (quote !== '"' && quote !== "'") refuse('unquoted attribute');
      const end = input.indexOf(quote!, j + 1);
      if (end === -1) refuse('unclosed attribute');
      const raw = input.slice(j + 1, end);
      if (raw.includes('<')) refuse('< in attribute');
      j = end + 1;
      if (seen.has(attrName)) refuse('duplicate attribute');
      seen.add(attrName);
      if (seen.size > MAX_SVG_ATTRIBUTES) refuse('attributes');
      attrs.push([attrName, decodeXml(raw)]);
    }
    const parent = stack[stack.length - 1];
    const kept = (parent === undefined || parent.kept) && ELEMENTS.has(name);
    if (kept) {
      openParentContent();
      let tag = `<${name}`;
      if (stack.length === 0) tag += ` xmlns="${SVG_NS}"`;
      const written = new Set<string>();
      for (const [source, value] of attrs) {
        // `xlink:href` is written as SVG 2 `href` (no xlink namespace to declare); the first of the two wins.
        const attrName = source === 'xlink:href' ? 'href' : source;
        if (written.has(attrName) || !ATTRIBUTES.has(attrName) || !safeValue(attrName, value)) continue;
        written.add(attrName);
        tag += ` ${attrName}="${escapeAttr(value)}"`;
      }
      out += tag;
    }
    if (selfClosing) {
      if (kept) out += '/>';
    } else {
      stack.push({ name, kept, hasContent: false });
    }
    i = j;
  }
  if (stack.length > 0 || !rootSeen) refuse('unclosed root');
  return out;
}

/**
 * The server's check of an SVG data URL (schema entry, every save and the import): UTF-8 and exactly what the whitelist
 * writes, at most MAX_SVG_BYTES. The browser only checks the size and the canonical prefix (url.ts) behind <img>.
 */
export function checkSvgDataUrl(url: string): ImageUrlProblem | null {
  const prefix = 'data:image/svg+xml;base64,';
  if (!url.startsWith(prefix)) return 'not-data-url';
  const base64 = url.slice(prefix.length);
  if (Math.floor((base64.length * 3) / 4) > MAX_SVG_BYTES + 2) return 'too-large';
  let text: string;
  try {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    if (bytes.length > MAX_SVG_BYTES) return 'too-large';
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return 'unsafe-svg';
  }
  return sanitizeSvg(text) === text ? null : 'unsafe-svg';
}
