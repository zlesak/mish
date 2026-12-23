// Character references in inline HTML. Decoding matters for security only in one direction: a URL scheme hidden in
// references (`javascript&#58;`, `&#x6A;avascript:`, `java&Tab;script:`) must be seen decoded before it is checked.
// An unknown named reference stays literal text; the serializer escapes its `&`, so a browser reads it as text too.

const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  colon: ':',
  Tab: '\t',
  NewLine: '\n',
  lpar: '(',
  rpar: ')',
  sol: '/',
  bsol: '\\',
  period: '.',
  comma: ',',
  excl: '!',
  num: '#',
  quest: '?',
  equals: '=',
  plus: '+',
  lsqb: '[',
  rsqb: ']',
  lcub: '{',
  rcub: '}',
  grave: '`',
  hellip: '…',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bdquo: '„',
  sbquo: '‚',
  laquo: '«',
  raquo: '»',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  plusmn: '±',
  times: '×',
  divide: '÷',
  middot: '·',
  bull: '•',
  euro: '€',
  shy: '­',
  zwj: '‍',
  zwnj: '‌',
  thinsp: ' ',
  ensp: ' ',
  emsp: ' ',
  micro: 'µ',
  sect: '§',
  para: '¶',
  sup2: '²',
  sup3: '³',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  // Czech letters, as Moodle exports write them.
  aacute: 'á',
  Aacute: 'Á',
  eacute: 'é',
  Eacute: 'É',
  iacute: 'í',
  Iacute: 'Í',
  oacute: 'ó',
  Oacute: 'Ó',
  uacute: 'ú',
  Uacute: 'Ú',
  yacute: 'ý',
  Yacute: 'Ý',
  ccaron: 'č',
  Ccaron: 'Č',
  dcaron: 'ď',
  Dcaron: 'Ď',
  ecaron: 'ě',
  Ecaron: 'Ě',
  ncaron: 'ň',
  Ncaron: 'Ň',
  rcaron: 'ř',
  Rcaron: 'Ř',
  scaron: 'š',
  Scaron: 'Š',
  tcaron: 'ť',
  Tcaron: 'Ť',
  zcaron: 'ž',
  Zcaron: 'Ž',
  uring: 'ů',
  Uring: 'Ů',
};

/** References a browser decodes even without the final semicolon (the legacy ones that matter here). */
const LEGACY_WITHOUT_SEMICOLON = new Set(['amp', 'lt', 'gt', 'quot']);

// All digits of a numeric reference count, as in a browser (DEVCR NIT-4); a value beyond Unicode becomes U+FFFD.
const REFERENCE = /&(#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]{1,31})(;?)/g;

function fromCodePoint(code: number): string {
  // NUL, surrogates and values outside Unicode become U+FFFD, as in a browser.
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
  return String.fromCodePoint(code);
}

/** Decodes character references (numeric ones always, named ones from a fixed table). */
export function decodeEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(REFERENCE, (whole, body: string, semicolon: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X';
      return fromCodePoint(Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10));
    }
    const value = Object.hasOwn(NAMED, body) ? NAMED[body] : undefined;
    if (value === undefined) return whole;
    if (!semicolon && !LEGACY_WITHOUT_SEMICOLON.has(body)) return whole;
    return value;
  });
}

/** Text content escaped for HTML: `&`, `<`, `>`. */
export function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Attribute value escaped for a double-quoted attribute. */
export function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, '&quot;');
}
