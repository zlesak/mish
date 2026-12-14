// Independent oracle for the XSS corpus: parses HTML with a real HTML parser (jsdom, like a browser) and lists every
// element, attribute or URL that is not allowed. It does not reuse the sanitizer's own checks, so a mutant of the
// sanitizer (e.g. `href` without the scheme check) cannot also blind the oracle.

/** What the sanitizer may output: tag → allowed attributes. */
export const SANITIZED_ALLOWED: Readonly<Record<string, readonly string[]>> = {
  b: [],
  i: [],
  u: [],
  s: [],
  code: [],
  br: [],
  a: ['href'],
  mark: ['class', 'data-model-id', 'data-texture-id', 'data-area-id'],
};

/** What the renderer may put into the DOM for chapter content. */
export const RENDERED_ALLOWED: Readonly<Record<string, readonly string[]>> = {
  ...SANITIZED_ALLOWED,
  a: ['href', 'rel'],
  div: ['class', 'tabindex', 'role', 'aria-labelledby'],
  span: ['class', 'style', 'aria-hidden'],
  button: ['type', 'class'],
  p: [],
  h2: ['id'],
  h3: ['id'],
  h4: ['id'],
  h5: ['id'],
  h6: ['id'],
  ul: ['class'],
  ol: ['class', 'start'],
  li: [],
  blockquote: ['class'],
  figure: ['class'],
  figcaption: ['class'],
  table: ['class'],
  caption: ['id', 'class'],
  thead: [],
  tbody: [],
  tr: [],
  th: ['scope'],
  td: [],
  pre: ['class', 'tabindex'],
  img: ['class', 'src', 'alt', 'loading', 'decoding'],
};

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** Problems found in an element tree. `root` is the container whose descendants are checked. */
export function unsafeParts(root: Element, allowed: Readonly<Record<string, readonly string[]>>): string[] {
  const problems: string[] = [];
  for (const element of root.querySelectorAll('*')) {
    const tag = element.localName;
    if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml') problems.push(`foreign element <${tag}>`);
    const attrs = allowed[tag];
    if (!attrs) {
      problems.push(`element <${tag}>`);
      continue;
    }
    for (const { name, value } of Array.from(element.attributes)) {
      if (name.startsWith('on')) problems.push(`event handler ${name} on <${tag}>`);
      else if (!attrs.includes(name)) problems.push(`attribute ${name} on <${tag}>`);
      else if (name === 'style' && !/^background-color: (rgb\(\d+, \d+, \d+\)|#[0-9a-f]{6});?$/.test(value.trim())) {
        problems.push(`style "${value}" on <${tag}>`);
      } else if (name === 'href') {
        // The protocol a browser would navigate to, resolved like a link on the app's page.
        // A value no URL parser reads navigates nowhere: not a finding, but never a crash (DEVCR NIT-2).
        let protocol: string | null;
        try {
          protocol = new URL(value, 'https://app.example/chapters/x').protocol;
        } catch {
          protocol = null;
        }
        if (protocol !== null && !SAFE_PROTOCOLS.has(protocol)) problems.push(`href protocol ${protocol} on <${tag}>`);
      } else if (name === 'src' && !/^data:image\/(png|jpeg|webp);base64,/.test(value)) {
        problems.push(`src "${value.slice(0, 40)}" on <${tag}>`);
      }
    }
  }
  return problems;
}

/** `unsafeParts` for an HTML string parsed as the content of a <div> (where inline HTML ends up). */
export function unsafePartsOfHtml(html: string, allowed = SANITIZED_ALLOWED): string[] {
  const container = document.createElement('div');
  container.innerHTML = html;
  return unsafeParts(container, allowed);
}
