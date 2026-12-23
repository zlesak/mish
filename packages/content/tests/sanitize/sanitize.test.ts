// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { XSS_CORPUS } from '../../src/test/xss-corpus.js';
import { unsafePartsOfHtml } from '../safe-html.js';
import { describeScaling, MAX_GROWTH_4N, measureScaling } from '../scaling.js';
import { decodeEntities } from '../../src/sanitize/entities.js';
import { plainText, sanitizeInline } from '../../src/sanitize/inline.js';
import { checkImageDataUrl, MAX_IMAGE_BYTES, safeHref } from '../../src/sanitize/url.js';

describe('XSS corpus through sanitizeInline', () => {
  it('has at least 40 samples', () => {
    expect(XSS_CORPUS.length).toBeGreaterThanOrEqual(40);
  });

  it.each(XSS_CORPUS.map((s) => [s.name, s.html] as const))('%s', (_name, html) => {
    const out = sanitizeInline(html);
    expect(out).not.toMatch(/<\s*\/?\s*script/i);
    expect(unsafePartsOfHtml(out)).toEqual([]);
    // Idempotent: the stored value does not change when it is sanitized again (server save after import, editor).
    expect(sanitizeInline(out)).toBe(out);
  });
});

describe('sanitizeInline keeps what the editor produces', () => {
  it.each([
    ['plain text', 'Lebka a mozek', 'Lebka a mozek'],
    [
      'formatting',
      '<b>tučně</b> <i>kurzíva</i> <u>pod</u> <s>škrt</s> <code>kód</code>',
      '<b>tučně</b> <i>kurzíva</i> <u>pod</u> <s>škrt</s> <code>kód</code>',
    ],
    [
      'old editor tags and classes',
      '<strong>a</strong><em>b</em><u class="cdx-underline">c</u><s class="cdx-strikethrough">d</s>',
      '<b>a</b><i>b</i><u>c</u><s>d</s>',
    ],
    ['line break', 'a<br>b<br/>c', 'a<br>b<br>c'],
    [
      'https link',
      '<a href="https://example.org/a?b=1&amp;c=2">odkaz</a>',
      '<a href="https://example.org/a?b=1&amp;c=2">odkaz</a>',
    ],
    [
      'mailto link',
      '<a href="mailto:ucitel@example.org">napište</a>',
      '<a href="mailto:ucitel@example.org">napište</a>',
    ],
    ['relative link', '<a href="/chapters/abc#sec">kapitola</a>', '<a href="/chapters/abc#sec">kapitola</a>'],
    [
      'link attributes dropped',
      '<a href="https://example.org" target="_blank" rel="noreferrer" title="t">x</a>',
      '<a href="https://example.org">x</a>',
    ],
    [
      'area link by stable ids (CH-037), other attributes dropped',
      '<mark class="texture-link" data-model-id="m1" data-texture-id="t1" data-area-id=" a-1 " data-color="#FF0000">kost</mark>',
      '<mark class="texture-link" data-model-id="m1" data-texture-id="t1" data-area-id="a-1">kost</mark>',
    ],
    // CH-037: a colour names no area; the old links keep only their text (D8: nothing stored to convert)
    [
      'colour-only area link',
      '<mark class="texture-link" data-model-id="m1" data-texture-id="t1" data-color="#ff0000">kost</mark>',
      'kost',
    ],
    [
      'old area link (textureColorLinkTool)',
      '<a href="#" data-model-id="m1" data-texture-id="t1" data-hex-color="#00ff00">sval</a>',
      'sval',
    ],
    ['span unwrapped', '<span>V rámci</span><span></span>', 'V rámci'],
    ['entities decoded and escaped once', 'a &amp; b &lt; c &nbsp;d &aacute;', 'a &amp; b &lt; c  d á'],
    ['unknown entity stays literal', 'x &foo; y', 'x &amp;foo; y'],
    ['lone less-than', '1 < 2 and 3 > 2', '1 &lt; 2 and 3 &gt; 2'],
    ['empty formatting dropped', '<b></b><i> </i>', '<i> </i>'],
    ['unknown block markup unwrapped', '<p>jedna</p><div>dvě</div>', 'jednadvě'],
  ])('%s', (_name, input, expected) => {
    expect(sanitizeInline(input)).toBe(expected);
    expect(sanitizeInline(expected)).toBe(expected);
  });

  it('drops an area link with a malformed reference but keeps its text', () => {
    expect(
      sanitizeInline('<mark class="texture-link" data-model-id="m1" data-texture-id="t1" data-area-id="a/1">x</mark>'),
    ).toBe('x');
    expect(sanitizeInline('<mark class="texture-link" data-texture-id="t1" data-area-id="a-1">x</mark>')).toBe('x');
    expect(sanitizeInline('<mark>zvýraznění</mark>')).toBe('zvýraznění');
  });

  it('does not nest a link or area link inside another', () => {
    expect(
      sanitizeInline(
        '<a href="https://a.example">a <mark class="texture-link" data-model-id="m" data-texture-id="t" data-area-id="a-1">b</mark></a>',
      ),
    ).toBe('<a href="https://a.example">a b</a>');
  });

  it('limits nesting depth', () => {
    const out = sanitizeInline(`${'<b>'.repeat(100)}x`);
    expect(out.match(/<b>/g)?.length).toBe(16);
  });

  it('keeps text of disallowed elements but drops script-like content', () => {
    expect(sanitizeInline('a<script>b</script>c<style>d</style>e<svg><text>f</text></svg>g<svg/>h')).toBe('acegh');
  });
});

describe('safeHref', () => {
  it.each([
    ['https://example.org', 'https://example.org'],
    ['HTTP://example.org', 'HTTP://example.org'],
    ['mailto:a@example.org', 'mailto:a@example.org'],
    [' /relative/path ', '/relative/path'],
    ['page.html#x', 'page.html#x'],
    ['?q=a:b', '?q=a:b'],
    ['javascript:alert(1)', null],
    ['data:text/html,x', null],
    ['vbscript:x', null],
    ['file:///etc/passwd', null],
    ['java\nscript:alert(1)', null],
    ['', null],
    [`https://example.org/${'a'.repeat(2100)}`, null],
  ])('%j → %j', (input, expected) => {
    expect(safeHref(input)).toBe(expected);
  });

  // No scheme, but a browser resolves these to another server (#373): dropped like a disallowed scheme.
  it.each([
    '//evil.example',
    '//evil.example/path?q#f',
    '/\\evil.example',
    '\\\\evil.example',
    '\\/evil.example',
    '  //evil.example  ',
    '//EVIL.Example/X',
    '/\\EVIL.example',
    '//app.invalid/chapters/x',
  ])('%j (leaves the origin without a scheme) → null', (input) => {
    expect(safeHref(input)).toBeNull();
  });
  it.each(['/\t/evil.example', '\t//evil.example', '/\n/evil.example'])('%j (tab or newline) → null', (input) => {
    expect(safeHref(input)).toBeNull();
  });
  it.each(['kapitola', 'page', '/cesta', '/chapters/ch-1', '?q', '#kotva', './a//b', 'a/\\b', 'http:x', 'HTTPS://a'])(
    '%j (stays on the origin or has an allowed scheme) is kept',
    (input) => {
      expect(safeHref(input)).toBe(input);
    },
  );
  it('the sanitizer drops such a link and keeps its text', () => {
    expect(sanitizeInline('a <a href="//evil.example">b</a> <a href="/\\evil.example">c</a> <a href="/x">d</a>')).toBe(
      'a b c <a href="/x">d</a>',
    );
    expect(sanitizeInline('<a href="&#x2F;&#x2F;evil.example">e</a><a href=" \\\\evil.example ">f</a>')).toBe('ef');
  });
});

describe('decodeEntities', () => {
  it('decodes numeric, named and legacy references', () => {
    expect(decodeEntities('&#106;&#x61;&colon;&Tab;&amp &lt;&gt;&quot;')).toBe('ja:\t& <>"');
    expect(decodeEntities('&#0;&#xD800;&#x110000;')).toBe('���');
    expect(decodeEntities('&nbsp &unknown;')).toBe('&nbsp &unknown;');
  });
});

describe('plainText', () => {
  it('drops tags and decodes references', () => {
    expect(plainText('<b>Před</b> tvorbou&nbsp;kapitoly<br>je')).toBe('Před tvorbou kapitoly je');
  });
});

describe('checkImageDataUrl', () => {
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));
  it('accepts PNG, JPEG and WebP whose bytes match the type', () => {
    expect(checkImageDataUrl(png)).toBeNull();
    expect(checkImageDataUrl(`data:image/jpeg;base64,${b64([0xff, 0xd8, 0xff, 0xe0, 0, 0])}`)).toBeNull();
    const webp = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0, 0];
    expect(checkImageDataUrl(`data:image/webp;base64,${b64(webp)}`)).toBeNull();
  });
  it('refuses other types, other URLs, wrong bytes and oversized images', () => {
    // SVG and GIF are allowed since M2-11 (D2, D3), but only as the canonical whitelisted SVG and real GIF bytes.
    expect(checkImageDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe('unsafe-svg');
    expect(checkImageDataUrl('data:image/gif;base64,R0lGODdhAQABAAAAACw=')).toBeNull();
    expect(checkImageDataUrl(`data:image/gif;base64,${b64([0x47, 0x49, 0x46, 0x38, 0x38, 0x61])}`)).toBe(
      'content-mismatch',
    );
    expect(checkImageDataUrl('data:image/bmp;base64,Qk0AAAAA')).toBe('type');
    expect(checkImageDataUrl('https://example.org/a.png')).toBe('not-data-url');
    expect(checkImageDataUrl('javascript:alert(1)')).toBe('not-data-url');
    expect(checkImageDataUrl('data:image/png;base64,PHNjcmlwdD4=')).toBe('content-mismatch');
    expect(checkImageDataUrl(`data:image/jpeg;base64,${b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])}`)).toBe(
      'content-mismatch',
    );
    const big = `data:image/png;base64,iVBORw0KGgo${'A'.repeat(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8)}`;
    expect(checkImageDataUrl(big)).toBe('too-large');
  });
});

// DEVCR-M2-2 round 2
describe('cost stays linear in the number of open tags (MINOR-1)', () => {
  // Growth from n to 4n, not milliseconds (tests/scaling.ts). The quadratic builder grew ~16× here; the absolute
  // ceiling is only a sanity check for a hang (the quadratic builder took 8 s for 50 000 <span> on a fast laptop).
  const CEILING_MS = 20_000;
  it.each([
    ['unclosed <span>', (n: number) => '<span>'.repeat(n), 25_000],
    ['<b> beyond the depth limit', (n: number) => '<b>'.repeat(n), 20_000],
    ['<a> inside <a>', (n: number) => '<a href=x>'.repeat(n), 20_000],
    ['open and close pairs', (n: number) => '<span></span>'.repeat(n), 25_000],
  ] as const)(
    '%s',
    (name, make, n) => {
      const inputs = new Map([n, 4 * n].map((size) => [size, make(size)] as const));
      const scaling = measureScaling((size) => sanitizeInline(inputs.get(size)!), n, 5);
      console.info(describeScaling(`sanitizeInline ${name}`, n, scaling));
      expect(scaling.growth).toBeLessThan(MAX_GROWTH_4N);
      expect(scaling.large).toBeLessThan(CEILING_MS);
    },
    600_000,
  );
});

describe('a link or area link without text is unwrapped (MINOR-2)', () => {
  const mark = (inner: string) =>
    `<mark class="texture-link" data-model-id="m1" data-texture-id="t1" data-area-id="a-1">${inner}</mark>`;
  it.each([
    ['space in a link', '<a href="https://example.org"> </a>', ' '],
    ['nbsp in an area link', mark('&nbsp;'), ' '],
    ['line break in an area link', `a${mark('<br>')}b`, 'a<br>b'],
    ['blank formatting in an area link', mark('<b> </b>'), '<b> </b>'],
    ['text kept', mark('<b>kost</b>'), mark('<b>kost</b>')],
  ])('%s', (_name, input, expected) => {
    expect(sanitizeInline(input)).toBe(expected);
    expect(sanitizeInline(expected)).toBe(expected);
  });
});

describe('review nits', () => {
  it('NIT-2: an href a URL parser cannot read is dropped', () => {
    expect(safeHref('//')).toBeNull();
    expect(safeHref('//<code')).toBeNull();
    expect(sanitizeInline('<a href="//">x</a>')).toBe('x');
  });
  it('NIT-3: whitespace or parameters in an image data URL are a format problem, not a type', () => {
    expect(checkImageDataUrl('data:image/png;base64,iVBO Rw0KGgo=')).toBe('format');
    expect(checkImageDataUrl('data:image/png;charset=utf-8;base64,iVBORw0KGgo=')).toBe('format');
    expect(checkImageDataUrl('data:image/bmp;base64,Qk0AAAAA')).toBe('type');
  });
  it('NIT-4: numeric references keep all their digits, as in a browser', () => {
    expect(decodeEntities('&#0000000000106;&#x00000006A;')).toBe('jj');
    expect(decodeEntities('&#99999999999999999999;')).toBe('�');
  });
});

describe('the test oracle', () => {
  it('reports nothing (and does not throw) for an href no URL parser reads', () => {
    expect(unsafePartsOfHtml('<a href="//">x</a><a href="//<code">y</a>')).toEqual([]);
    expect(unsafePartsOfHtml('<a href="javascript:alert(1)">x</a>')).toEqual(['href protocol javascript: on <a>']);
  });
});

// Tag and entity names are looked up in fixed tables: a name every JavaScript object has is not in them.
describe('names that are properties of every object', () => {
  it.each(['constructor', 'valueof', 'tostring', 'hasownproperty'])(
    '<%s> is unwrapped like any unknown tag',
    (name) => {
      expect(sanitizeInline(`a<${name} onclick="x()">b</${name}>c`)).toBe('abc');
    },
  );

  it('&constructor; is an unknown reference and stays literal text', () => {
    expect(decodeEntities('&constructor;')).toBe('&constructor;');
    expect(sanitizeInline('a &constructor; b')).toBe('a &amp;constructor; b');
  });

  it('nothing but the listed attributes is written, whatever the values hold', () => {
    const value = '&quot; onclick=&quot;x() &gt;&lt;img src=x&gt;';
    const out = sanitizeInline(
      `<a href="https://example.org/${value}" onclick="x()"><b onmouseover="x()">t</b></a>` +
        `<mark class="texture-link" data-model-id="m${value}" data-texture-id="t" data-area-id="a">u</mark>`,
    );
    expect(unsafePartsOfHtml(out)).toEqual([]);
    expect(out).toBe('<a href="https://example.org/&quot; onclick=&quot;x() &gt;&lt;img src=x&gt;"><b>t</b></a>u');
  });
});
