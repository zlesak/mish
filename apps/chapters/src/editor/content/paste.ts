// Pasted content (CH-034, ADR 0007 R58): what comes from the clipboard of Word, Google Docs or a web page is turned into
// the few blocks and marks the format has before ProseMirror reads it, so the teacher does not get a page of styles,
// nested spans and empty paragraphs the schema would only half drop (and `mso-*` leftovers in the saved text). Our own
// clipboard HTML (ProseMirror marks it `data-pm-slice`) is left as it is: it already is the editor's markup, with the
// area links, captions and block structure the document has. The editor's schema and `sanitizeInline` stay the real
// gates; this only makes the result what a person pasting expected.
import { safeHref } from '@mish/content';

export interface PasteReport {
  /** Pictures that were not kept (another site's address, a file on the teacher's disk): only data URLs are kept. */
  droppedImages: number;
}

/** Tags removed with everything inside. */
const DROP =
  'nav,script,style,meta,link,title,head,template,iframe,object,embed,svg,canvas,form,button,input,select,textarea';
/** Tags that only wrap: their content stays. */
const UNWRAP = 'span,font,o\\:p,section,article,main,header,footer,aside,figure,label,center,small,big';
const ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  A: ['href'],
  IMG: ['src', 'alt'],
  TD: [],
  TH: [],
};
// Built from a string: a formatter turns the escapes of a regex literal into the invisible characters themselves.
const NBSP = new RegExp('[\\u00a0\\u200b\\ufeff]', 'g');

const styleOf = (el: Element) => (el.getAttribute('style') ?? '').toLowerCase();
/** The value of one CSS property of a style attribute (`mso-bidi-font-weight` is not `font-weight`). */
const cssValue = (style: string, property: string) =>
  style
    .split(';')
    .map((declaration) => declaration.split(':'))
    .find(([name]) => name?.trim() === property)?.[1]
    ?.trim();
const isBlank = (text: string | null) => (text ?? '').replace(NBSP, '').trim() === '';

function unwrap(el: Element) {
  el.replaceWith(...el.childNodes);
}

function wrapContents(el: Element, tag: string) {
  const wrapper = el.ownerDocument.createElement(tag);
  wrapper.append(...el.childNodes);
  el.append(wrapper);
}

/** Bold in CSS: the keywords, or a weight of 600 and more (Google Docs writes 700). */
function isBoldStyle(style: string) {
  const weight = cssValue(style, 'font-weight');
  return weight === 'bold' || weight === 'bolder' || (weight !== undefined && Number(weight) >= 600);
}

/**
 * Formatting that Word and Google Docs write as CSS on a span (`font-weight:700`, `font-style:italic`,
 * `text-decoration:underline`) becomes the tag the editor has for it; styles themselves are never kept.
 */
function styleToTags(root: Element) {
  for (const el of [...root.querySelectorAll('[style]')]) {
    const style = styleOf(el);
    const tag = el.tagName;
    // Google Docs wraps the whole paste in `<b style="font-weight:normal">`: it is not bold.
    const weight = cssValue(style, 'font-weight');
    if (tag === 'B' && weight !== undefined && !isBoldStyle(style)) {
      unwrap(el);
      continue;
    }
    if (tag === 'SPAN' || tag === 'FONT') {
      if (isBoldStyle(style)) wrapContents(el, 'strong');
      if (cssValue(style, 'font-style') === 'italic') wrapContents(el, 'em');
      const decoration = cssValue(style, 'text-decoration') ?? cssValue(style, 'text-decoration-line') ?? '';
      if (decoration.includes('underline')) wrapContents(el, 'u');
      if (decoration.includes('line-through')) wrapContents(el, 's');
    }
  }
}

/** The marker (`1.`, `a)`, a bullet) that tells an ordered Word list item from a bulleted one. */
const ORDERED_MARKER = /^\s*(?:\d+|[a-zA-Z]|[ivxlcdmIVXLCDM]+)[.)]\s*$/;

/**
 * Word does not write lists as lists: every item is a `<p style="mso-list:l0 level1 lfo1">` with its bullet or number
 * as text in a span. Consecutive items become one `ul`/`ol`, nested by `levelN`.
 */
function wordLists(body: Element) {
  const item = (el: Element) => el.tagName === 'P' && /mso-list:\s*l\d+\s+level\d+/.test(styleOf(el));
  const doc = body.ownerDocument;
  let stack: { level: number; list: Element }[] = [];
  for (const el of [...body.children]) {
    if (!item(el)) {
      stack = [];
      continue;
    }
    const level = Number(/level(\d+)/.exec(styleOf(el))![1]);
    let marker = '';
    for (const ignored of [...el.querySelectorAll('[style]')]) {
      if (!/mso-list:\s*ignore/.test(styleOf(ignored)) || !ignored.isConnected) continue;
      marker += ignored.textContent ?? '';
      ignored.remove();
    }
    while (stack.length > 0 && stack.at(-1)!.level > level) stack.pop();
    let top = stack.at(-1);
    if (!top || top.level < level) {
      const list = doc.createElement(ORDERED_MARKER.test(marker.replace(NBSP, '')) ? 'ol' : 'ul');
      const parent = top ? top.list.lastElementChild : null;
      if (parent) parent.append(list);
      else el.before(list);
      top = { level, list };
      stack.push(top);
    }
    const li = doc.createElement('li');
    const paragraph = doc.createElement('p');
    paragraph.append(...el.childNodes);
    li.append(paragraph);
    top.list.append(li);
    el.remove();
  }
}

/** Google's link tracker (`google.com/url?q=…`) is not the address the author linked. */
function realHref(href: string): string {
  try {
    const url = new URL(href, 'https://invalid.example/');
    if (/(^|\.)google\.[a-z.]+$/.test(url.hostname) && url.pathname === '/url')
      return url.searchParams.get('q') ?? href;
  } catch (error) {
    // Not an address at all: safeHref below refuses it, the link goes and its text stays.
    console.warn('[chapters] a pasted link is not an address', (error as Error).name);
  }
  return href;
}

/** Text nodes: the source's line breaks and runs of spaces are not content (Word wraps its lines in the file). */
function normaliseText(root: Element) {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('pre')) continue;
    node.textContent = (node.textContent ?? '').replace(NBSP, ' ').replace(/\s+/g, ' ');
  }
}

/** Spacing between blocks in the source (`</p>\n<p>`) is not text: a paragraph of one space would be made of it. */
function dropBlockGaps(root: Element) {
  for (const el of [root, ...root.querySelectorAll('ul,ol,table,tbody,thead,tfoot,tr,blockquote')]) {
    for (const node of [...el.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE && isBlank(node.textContent)) node.remove();
      // A line break between blocks (Google Docs writes `<br>` after a paragraph) is an empty line, not content.
      else if (el === root && (node as Element).tagName === 'BR') node.remove();
    }
  }
}

/** A paragraph does not start or end with spaces (they come from the source's line wrapping). */
function trimBlocks(root: Element) {
  for (const el of root.querySelectorAll('p,h1,h2,h3,h4,li,td,th')) {
    const first = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
    if (first) first.textContent = (first.textContent ?? '').replace(/^\s+/, '');
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let last: Node | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) last = node;
    if (last) last.textContent = (last.textContent ?? '').replace(/\s+$/, '');
  }
}

/** A picture is a block of its own in the editor: one inside a paragraph is lifted out, the text around it stays. */
function hoistImages(root: Element) {
  const doc = root.ownerDocument;
  for (const p of [...root.querySelectorAll('p')]) {
    if (!p.querySelector('img')) continue;
    let run = doc.createElement('p');
    const pieces: Element[] = [];
    const flush = () => {
      if (!isBlank(run.textContent)) pieces.push(run);
      run = doc.createElement('p');
    };
    const walk = (node: Node) => {
      if (node instanceof Element && node.tagName === 'IMG') {
        flush();
        pieces.push(node);
      } else if (node instanceof Element && node.querySelector('img')) [...node.childNodes].forEach(walk);
      else run.append(node.cloneNode(true));
    };
    [...p.childNodes].forEach(walk);
    flush();
    p.replaceWith(...pieces);
  }
}

/** Empty blocks (Word's `<p><o:p>&nbsp;</o:p></p>`, `<p><br></p>`) are spacing, not content. */
function dropEmptyBlocks(root: Element) {
  for (const el of [...root.querySelectorAll('p,li,h1,h2,h3,h4,blockquote,div')]) {
    if (el.closest('td,th')) continue;
    if (isBlank(el.textContent) && !el.querySelector('img,table,ul,ol,pre')) el.remove();
  }
}

/** `strong > strong`, `em > em`: one mark is enough. */
function mergeNestedMarks(root: Element) {
  // Google Docs underlines every link in its own span: the link already shows it.
  for (const el of [...root.querySelectorAll('a u')]) unwrap(el);
  for (const tag of ['strong', 'em', 'u', 's', 'b', 'i']) {
    for (const el of [...root.querySelectorAll(`${tag} ${tag}`)]) unwrap(el);
  }
}

/** The most HTML that can be only "a picture" (what a browser copies for "Copy image" is a few hundred bytes). */
const PICTURE_ONLY_MAX = 16 * 1024;

/**
 * "Copy image" in a browser puts `<img src="https://…">` (no text) on the clipboard next to the picture file: that
 * paste is the picture, not a page of content whose address cannot be fetched (#234). Anything with text, or with more
 * than one image, is content.
 */
export function isPictureOnlyHtml(html: string): boolean {
  if (html.length > PICTURE_ONLY_MAX) return false;
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  return body.querySelectorAll('img').length === 1 && isBlank(body.textContent);
}

/**
 * Deeper than this is not a document a person wrote (Word and the web stay below 20 levels): several steps of the
 * cleaning look at a block's whole subtree, so on `<blockquote>` × 5000 their cost grows with the square of the depth
 * (32 s measured, DEVCR-V11-6). Such a paste is kept as its text.
 */
export const MAX_PASTE_DEPTH = 64;

/** The deepest element level of `root`, in one pass (a stack of children with their depth, no recursion). */
function depthOf(root: Element): number {
  let deepest = 0;
  const stack: [Element, number][] = [[root, 0]];
  for (let top = stack.pop(); top; top = stack.pop()) {
    deepest = Math.max(deepest, top[1]);
    if (deepest > MAX_PASTE_DEPTH) return deepest;
    for (const child of top[0].children) stack.push([child, top[1] + 1]);
  }
  return deepest;
}

/** The text of an over-deep paste, as one paragraph (HTML-escaped by building it from a text node). */
function textOnly(body: Element): string {
  const p = body.ownerDocument.createElement('p');
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest(DROP)) continue;
    const text = (node.textContent ?? '').replace(NBSP, ' ').replace(/\s+/g, ' ').trim();
    if (text) parts.push(text);
  }
  p.textContent = parts.join(' ');
  return parts.length > 0 ? p.outerHTML : '';
}

/**
 * HTML from the clipboard → the editor's own tags. Returns the cleaned HTML; `report.droppedImages` counts the pictures
 * that were not kept. Client-side convenience only: the server sanitises again (R34).
 */
export function cleanPastedHtml(html: string, report?: PasteReport): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const body = doc.body;
  // Our own copy: ProseMirror's serialisation of the editor's content, already in the editor's markup.
  if (body.querySelector('[data-pm-slice]')) return body.innerHTML;
  // Hostile or broken depth: bounded work, the text is kept (MAX_PASTE_DEPTH).
  if (depthOf(body) > MAX_PASTE_DEPTH) return textOnly(body);

  for (const el of [...body.querySelectorAll(DROP)]) el.remove();
  // Word: lists first (they read `mso-list` from styles), then the styles become tags and are dropped.
  wordLists(body);
  styleToTags(body);
  for (const el of [...body.querySelectorAll(UNWRAP)]) unwrap(el);

  for (const el of [...body.querySelectorAll('img')]) {
    const src = el.getAttribute('src') ?? '';
    // Only a picture that travels with the paste (a data URL) can be uploaded; one that is only an address cannot be
    // fetched here (CSP, other origin) and a link to a file on the teacher's disk is not ours to read.
    if (/^data:image\/(?:png|jpeg|webp);base64,/i.test(src)) continue;
    if (report) report.droppedImages += 1;
    el.remove();
  }
  for (const el of [...body.querySelectorAll('a')]) {
    const href = el.getAttribute('href');
    const kept = href === null || href.startsWith('#') ? null : safeHref(realHref(href));
    if (kept === null) unwrap(el);
    else el.setAttribute('href', kept);
  }
  // A caption of a picture that is not kept is still text of the author's.
  for (const el of [...body.querySelectorAll('figcaption')]) {
    const caption = doc.createElement('p');
    caption.append(...el.childNodes);
    el.replaceWith(caption);
  }
  for (const el of [...body.querySelectorAll('h5,h6')]) {
    const heading = doc.createElement('h4');
    heading.append(...el.childNodes);
    el.replaceWith(heading);
  }
  // A `div` that holds only inline content is a paragraph; one that holds blocks only groups them.
  for (const el of [...body.querySelectorAll('div')].reverse()) {
    const hasBlock = [...el.children].some((c) => /^(P|DIV|H[1-6]|UL|OL|TABLE|BLOCKQUOTE|PRE)$/.test(c.tagName));
    if (hasBlock) unwrap(el);
    else {
      const p = doc.createElement('p');
      p.append(...el.childNodes);
      el.replaceWith(p);
    }
  }
  for (const el of [...body.querySelectorAll('colgroup,col,hr')]) el.remove();
  for (const el of [...body.querySelectorAll('*')]) {
    const allowed = ATTRIBUTES[el.tagName] ?? [];
    for (const name of el.getAttributeNames()) if (!allowed.includes(name)) el.removeAttribute(name);
  }
  mergeNestedMarks(body);
  normaliseText(body);
  hoistImages(body);
  dropBlockGaps(body);
  trimBlocks(body);
  dropEmptyBlocks(body);
  return body.innerHTML;
}
