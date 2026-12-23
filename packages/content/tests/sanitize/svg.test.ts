// @vitest-environment jsdom
// SVG whitelist (CH-027, #115, M2-11 decision D2). The oracle parses the output as a browser would (DOMParser,
// image/svg+xml) and checks every element and attribute, so a sample passes only if nothing active is left.
import { describe, expect, it } from 'vitest';
import { ciMs, describeScaling, MAX_GROWTH_4N, measureScaling } from '../scaling.js';
import {
  checkSvgDataUrl,
  MAX_SVG_ATTRIBUTES,
  MAX_SVG_BYTES,
  MAX_SVG_DEPTH,
  MAX_SVG_ELEMENTS,
  sanitizeSvg,
} from '../../src/sanitize/svg.js';
import { checkImageDataUrl } from '../../src/sanitize/url.js';

const NS = 'xmlns="http://www.w3.org/2000/svg"';

/** Every active or outward-reaching part of an SVG document, as a browser's XML parser sees it. */
export function unsafePartsOfSvg(svg: string): string[] {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const problems: string[] = [];
  if (doc.getElementsByTagName('parsererror').length > 0) problems.push('parsererror');
  const allowed =
    /^(svg|g|defs|symbol|use|title|desc|path|rect|circle|ellipse|line|polyline|polygon|text|tspan|linearGradient|radialGradient|stop|clipPath|marker)$/;
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    if (!allowed.test(el.localName)) problems.push(`element ${el.localName}`);
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) problems.push(`event ${name}`);
      if (name === 'style') problems.push('style');
      if (/href$/.test(name) && !/^#/.test(attr.value)) problems.push(`href ${attr.value}`);
      if (/url\s*\(\s*(?!#)/i.test(attr.value)) problems.push(`url ${attr.value}`);
      if (/javascript:/i.test(attr.value)) problems.push(`javascript ${attr.value}`);
    }
  }
  return problems;
}

/** Hostile samples (the D2 list plus common SVG XSS vectors). */
export const SVG_XSS: readonly { name: string; svg: string }[] = [
  { name: 'script element', svg: `<svg ${NS}><script>alert(1)</script><rect width="1" height="1"/></svg>` },
  { name: 'script with CDATA', svg: `<svg ${NS}><script><![CDATA[alert(1)]]></script></svg>` },
  { name: 'onload on root', svg: `<svg ${NS} onload="alert(1)"><rect width="1" height="1"/></svg>` },
  { name: 'onclick on shape', svg: `<svg ${NS}><circle r="5" onclick="alert(1)" onmouseover="x()"/></svg>` },
  {
    name: 'xlink:href javascript',
    svg: `<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript:alert(1)"><text>x</text></a><use xlink:href="javascript:alert(1)"/></svg>`,
  },
  {
    name: 'href to an external URL',
    svg: `<svg ${NS}><use href="https://evil.example/sprite.svg#a"/><image href="https://evil.example/t.png"/></svg>`,
  },
  { name: 'use of an external file', svg: `<svg ${NS}><use href="other.svg#icon" width="5"/></svg>` },
  {
    name: 'style element with url()',
    svg: `<svg ${NS}><style>rect{fill:url(https://evil.example/x)}</style><rect width="1" height="1"/></svg>`,
  },
  {
    name: 'style attribute',
    svg: `<svg ${NS}><rect style="fill:url(https://evil.example/x)" width="1" height="1"/></svg>`,
  },
  { name: 'fill url external', svg: `<svg ${NS}><rect fill="url(https://evil.example/p#g)" width="1"/></svg>` },
  { name: 'fill url data', svg: `<svg ${NS}><rect fill="url(data:image/svg+xml;base64,AAAA)" width="1"/></svg>` },
  { name: 'fill url with space', svg: `<svg ${NS}><rect fill="url( https://evil.example/p)" width="1"/></svg>` },
  {
    name: 'foreignObject with HTML',
    svg: `<svg ${NS}><foreignObject width="100" height="100"><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)"/></div></foreignObject></svg>`,
  },
  {
    name: 'animate to javascript',
    svg: `<svg ${NS}><a><animate attributeName="href" to="javascript:alert(1)"/></a></svg>`,
  },
  { name: 'set onbegin', svg: `<svg ${NS}><set attributeName="x" onbegin="alert(1)"/></svg>` },
  { name: 'iframe inside', svg: `<svg ${NS}><iframe src="https://evil.example"/></svg>` },
  { name: 'handler with entity escapes', svg: `<svg ${NS}><rect onload="&#97;lert(1)" width="1"/></svg>` },
  { name: 'href with entity-encoded javascript', svg: `<svg ${NS}><use href="&#106;avascript:alert(1)"/></svg>` },
  { name: 'nested svg with handler', svg: `<svg ${NS}><svg onload="alert(1)"><rect width="1"/></svg></svg>` },
  {
    name: 'unknown namespace element',
    svg: `<svg ${NS}><x:script xmlns:x="http://www.w3.org/2000/svg">a()</x:script></svg>`,
  },
  { name: 'feImage filter', svg: `<svg ${NS}><filter><feImage href="https://evil.example/x"/></filter></svg>` },
  { name: 'transform with expression', svg: `<svg ${NS}><rect transform="expression(alert(1))" width="1"/></svg>` },
];

describe('sanitizeSvg: hostile samples', () => {
  it.each(SVG_XSS.map((s) => [s.name, s.svg] as const))('%s', (_name, svg) => {
    const out = sanitizeSvg(svg);
    // Either refused outright or cleaned; a cleaned one has nothing active left and is canonical.
    if (out === null) return;
    expect(unsafePartsOfSvg(out)).toEqual([]);
    expect(out).not.toMatch(/script|onload|onclick|foreignObject|javascript|evil\.example|style/i);
    expect(sanitizeSvg(out)).toBe(out);
  });

  it('the oracle itself finds the problems in the raw samples (it is not blind)', () => {
    const raw = SVG_XSS.filter((s) => unsafePartsOfSvg(s.svg).length > 0);
    expect(raw.length).toBeGreaterThanOrEqual(SVG_XSS.length - 3);
  });
});

describe('sanitizeSvg: no DTD, no entities (refused outright)', () => {
  it('billion laughs DOCTYPE is refused without expanding anything', () => {
    const lol = [
      '<?xml version="1.0"?>',
      '<!DOCTYPE lolz [',
      '<!ENTITY lol "lol">',
      ...Array.from({ length: 9 }, (_, i) => `<!ENTITY lol${i + 1} "${`&lol${i === 0 ? '' : i};`.repeat(10)}">`),
      ']>',
      `<svg ${NS}><text>&lol9;</text></svg>`,
    ].join('\n');
    expect(sanitizeSvg(lol)).toBeNull();
  });
  it.each([
    ['external entity', `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg ${NS}><text>&x;</text></svg>`],
    ['doctype only', `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd"><svg ${NS}/>`],
    ['undeclared named entity', `<svg ${NS}><text>&nbsp;</text></svg>`],
    ['CDATA section', `<svg ${NS}><text><![CDATA[x]]></text></svg>`],
    ['processing instruction', `<svg ${NS}><?xml-stylesheet href="https://evil.example/s.css"?></svg>`],
    ['stylesheet PI before root', `<?xml version="1.0"?><?xml-stylesheet href="s.css"?><svg ${NS}/>`],
    ['bare ampersand', `<svg ${NS}><text>a & b</text></svg>`],
    ['NUL reference', `<svg ${NS}><text>&#0;</text></svg>`],
  ])('%s', (_n, svg) => {
    expect(sanitizeSvg(svg)).toBeNull();
  });
});

describe('sanitizeSvg: a reference named like a property of every object is unknown', () => {
  it.each(['constructor', 'toString', '__proto__'])('&%s; is refused', (name) => {
    expect(sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg"><text>&${name};</text></svg>`)).toBeNull();
  });
});

describe('sanitizeSvg: well-formedness and limits', () => {
  it.each([
    ['not svg root', '<html><body/></html>'],
    ['two roots', `<svg ${NS}/><svg ${NS}/>`],
    ['text outside root', `hello<svg ${NS}/>`],
    ['mismatched end tag', `<svg ${NS}><g></svg></g>`],
    ['unclosed root', `<svg ${NS}><g/>`],
    ['unquoted attribute', `<svg ${NS} width=5/>`],
    ['duplicate attribute', `<svg ${NS}><rect x="1" x="2"/></svg>`],
    ['< in attribute', `<svg ${NS}><rect id="<a"/></svg>`],
    ['empty input', ''],
  ])('%s → refused', (_n, svg) => {
    expect(sanitizeSvg(svg)).toBeNull();
  });

  it(`nesting deeper than ${MAX_SVG_DEPTH} is refused, at the limit kept`, () => {
    const nest = (n: number) => `<svg ${NS}>${'<g>'.repeat(n - 1)}${'</g>'.repeat(n - 1)}</svg>`;
    expect(sanitizeSvg(nest(MAX_SVG_DEPTH))).not.toBeNull();
    expect(sanitizeSvg(nest(MAX_SVG_DEPTH + 1))).toBeNull();
    // A very deep document is refused at the limit, not after walking all of it.
    expect(sanitizeSvg(nest(100_000))).toBeNull();
  });

  it(`more than ${MAX_SVG_ELEMENTS} elements or ${MAX_SVG_ATTRIBUTES} attributes per element is refused`, () => {
    const many = (n: number) => `<svg ${NS}>${'<g/>'.repeat(n - 1)}</svg>`;
    expect(sanitizeSvg(many(MAX_SVG_ELEMENTS))).not.toBeNull();
    expect(sanitizeSvg(many(MAX_SVG_ELEMENTS + 1))).toBeNull();
    const attrs = (n: number) => `<svg ${NS}><g ${Array.from({ length: n }, (_, i) => `a${i}="1"`).join(' ')}/></svg>`;
    // The root's own xmlns counts too (n - 1 + 1 on the root is fine; the g has n).
    expect(sanitizeSvg(attrs(MAX_SVG_ATTRIBUTES))).not.toBeNull();
    expect(sanitizeSvg(attrs(MAX_SVG_ATTRIBUTES + 1))).toBeNull();
  });

  it(`over ${MAX_SVG_BYTES} characters is refused before reading`, () => {
    const big = `<svg ${NS}><desc>${'a'.repeat(MAX_SVG_BYTES)}</desc></svg>`;
    expect(sanitizeSvg(big)).toBeNull();
  });

  it('time is linear in the input (elements, attributes and text)', () => {
    const doc = (n: number) =>
      `<svg ${NS}>${`<g fill="red" stroke="blue"><path d="M0 0L1 1"/><text>t &amp; u</text></g>`.repeat(n)}</svg>`;
    const s = measureScaling((n) => sanitizeSvg(doc(n)), 1200);
    expect(s.growth, describeScaling('sanitizeSvg', 1200, s)).toBeLessThan(MAX_GROWTH_4N);
    const deep = (n: number) => `<svg ${NS}>${`${'<g>'.repeat(60)}${'</g>'.repeat(60)}`.repeat(n)}</svg>`;
    const d = measureScaling((n) => sanitizeSvg(deep(n)), 40);
    expect(d.growth, describeScaling('sanitizeSvg deep', 40, d)).toBeLessThan(MAX_GROWTH_4N);
  }, 120_000); // CPU-bound by design (batched repeats in tests/scaling.ts); slow CI runners need more than 5 s
});

describe('sanitizeSvg keeps a drawing', () => {
  const diagram = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    '<!-- Inkscape -->',
    `<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink" width="120" height="80" viewBox="0 0 120 80" class="x" style="background:red">`,
    '  <defs><linearGradient id="g1"><stop offset="0" stop-color="#ff0000"/></linearGradient></defs>',
    '  <title>Lebka &amp; čelist</title>',
    '  <g transform="translate(10,10)" fill="url(#g1)" data-x="1">',
    '    <path d="M0 0 L10 10" stroke="#000" stroke-width="2"/>',
    '    <circle cx="5" cy="5" r="3"/>',
    '    <use xlink:href="#c1"/>',
    '    <symbol id="s"><circle r="1"/></symbol>',
    '    <text x="1" y="2" font-size="12">Kost &lt;3</text>',
    '  </g>',
    '</svg>',
  ].join('\n');

  it('keeps shapes, gradients, local references and text; drops class, style, data-*, use, symbol; writes canonical XML', () => {
    const out = sanitizeSvg(diagram)!;
    expect(out).toBe(
      `<svg ${NS} width="120" height="80" viewBox="0 0 120 80">` +
        '<defs><linearGradient id="g1"><stop offset="0" stop-color="#ff0000"/></linearGradient></defs>' +
        '<title>Lebka &amp; čelist</title>' +
        '<g transform="translate(10,10)" fill="url(#g1)">' +
        '<path d="M0 0 L10 10" stroke="#000" stroke-width="2"/><circle cx="5" cy="5" r="3"/>' +
        '<text x="1" y="2" font-size="12">Kost &lt;3</text></g></svg>',
    );
    expect(sanitizeSvg(out)).toBe(out);
    expect(unsafePartsOfSvg(out)).toEqual([]);
  });

  it('the server check (checkSvgDataUrl) accepts exactly the canonical form: no other SVG can be stored', () => {
    const toUrl = (s: string) => `data:image/svg+xml;base64,${Buffer.from(s, 'utf8').toString('base64')}`;
    const clean = sanitizeSvg(diagram)!;
    expect(checkSvgDataUrl(toUrl(clean))).toBeNull();
    expect(checkSvgDataUrl(toUrl(diagram))).toBe('unsafe-svg');
    for (const s of SVG_XSS) expect(checkSvgDataUrl(toUrl(s.svg)), s.name).toBe('unsafe-svg');
    // Not UTF-8 → refused, not guessed.
    expect(checkSvgDataUrl(`data:image/svg+xml;base64,${btoa('\xff\xfe<svg/>')}`)).toBe('unsafe-svg');
    // Over 512 KiB → too large, even when canonical.
    const big = `<svg ${NS}><desc>${'a'.repeat(MAX_SVG_BYTES)}</desc></svg>`;
    expect(checkSvgDataUrl(toUrl(big))).toBe('too-large');
    expect(checkImageDataUrl(toUrl(big))).toBe('too-large');
  });

  it('F7: the browser check is only the size cap and the canonical prefix (the server checked the rest)', () => {
    const toUrl = (s: string) => `data:image/svg+xml;base64,${Buffer.from(s, 'utf8').toString('base64')}`;
    expect(checkImageDataUrl(toUrl(sanitizeSvg(diagram)!))).toBeNull();
    expect(checkImageDataUrl(toUrl(diagram))).toBe('unsafe-svg'); // starts with <?xml, not the canonical root
    expect(checkImageDataUrl(toUrl('<svg onload="x()"/>'))).toBe('unsafe-svg');
    expect(checkImageDataUrl(toUrl(`<svg ${NS}/>`))).toBeNull();
  });
});

describe('review fixes (DEVCR-M2-11)', () => {
  it('F1 / MAJOR-1: many url(#…) in one attribute are linear (the shape of svg-url.mjs)', () => {
    const doc = (kib: number) => `<svg ${NS}><g fill="${'url(#a)'.repeat(Math.floor((kib * 1024) / 7))}"/></svg>`;
    expect(sanitizeSvg(doc(1))).not.toBeNull();
    const s = measureScaling((n) => sanitizeSvg(doc(n)), 120);
    expect(s.growth, describeScaling('sanitizeSvg url(#a)…', 120, s)).toBeLessThan(MAX_GROWTH_4N);
    const start = performance.now();
    sanitizeSvg(doc(500));
    expect(performance.now() - start).toBeLessThan(ciMs(5000)); // hang guard only; the growth ratio above is the linearity gate
    // Still refused: an external url( after a local one, and url( with a space before #.
    expect(sanitizeSvg(`<svg ${NS}><g fill="url(#a)url(https://evil.example/x)"/></svg>`)).toBe(
      `<svg ${NS}><g/></svg>`,
    );
    expect(sanitizeSvg(`<svg ${NS}><g fill="url( #a)"/></svg>`)).toBe(`<svg ${NS}><g/></svg>`);
  }, 120_000); // CPU-bound by design, see above

  it('F2 / MAJOR-4: a nested <use> bomb loses every <use> (no instance expansion in the reader)', () => {
    let defs = '<g id="l0"><path d="M0 0h1v1z"/></g>';
    for (let l = 1; l <= 7; l++)
      defs += `<g id="l${l}">${Array.from({ length: 10 }, (_, k) => `<use href="#l${l - 1}" x="${k}"/>`).join('')}</g>`;
    const out = sanitizeSvg(`<svg ${NS} viewBox="0 0 100 100"><defs>${defs}</defs><use href="#l7"/></svg>`)!;
    expect(out).not.toBeNull();
    expect(out).not.toMatch(/<use|<symbol/);
  });
});
