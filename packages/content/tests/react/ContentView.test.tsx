// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { ESLint } from 'eslint';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { area, doc, h, img, p, PNG_1PX, table } from '../../src/test/docs.js';
import { RENDERED_ALLOWED, unsafeParts } from '../safe-html.js';
import { XSS_CORPUS } from '../../src/test/xss-corpus.js';
import type { AreaRef, ChapterContent } from '../../src/types.js';
import { ContentView } from '../../src/react/ContentView.js';

afterEach(cleanup);

/** The sample in every inline-HTML place a document has, without the schema (the renderer must hold on its own). */
const everywhere = (html: string): ChapterContent =>
  doc(
    h('h', 1, html),
    p('p', html),
    {
      id: 'l',
      type: 'list',
      data: { style: 'ordered', items: [{ content: html, items: [{ content: html, items: [] }] }] },
    },
    { id: 'q', type: 'quote', data: { text: html, caption: html } },
    table('t', { content: [[html], [html]], caption: html }),
    img('i', html, html),
    { id: 'c', type: 'code', data: { code: html } },
    { id: 'u', type: 'unconverted', data: { origin: 'moodle', text: html } },
    { id: 'x', type: 'image', data: { file: { url: `javascript:${html}` }, alt: '', caption: '' } },
  );

describe('ContentView with the XSS corpus (R34)', () => {
  it.each(XSS_CORPUS.map((s) => [s.name, s.html] as const))('%s', (_name, html) => {
    const { container } = render(
      <ContentView content={everywhere(html)} areaColor={() => '#ff0000'} onAreaSelect={() => {}} />,
    );
    expect(
      container.querySelector('script, style, iframe, object, embed, svg, math, form, input, base, meta, link'),
    ).toBeNull();
    expect(unsafeParts(container, RENDERED_ALLOWED)).toEqual([]);
  });
});

describe('ContentView', () => {
  it('maps header levels below the page h1 and gives them ids for the outline', () => {
    render(<ContentView content={doc(h('a1', 1, 'Lebka'), h('a2', 2, 'Detail'), h('a4', 4, 'Hluboko'))} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Lebka' }).id).toBe('content-a1');
    expect(screen.getByRole('heading', { level: 3, name: 'Detail' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 5, name: 'Hluboko' })).toBeTruthy();
  });

  it('renders formatting, links and tables as elements, code as text', () => {
    const { container } = render(
      <ContentView
        content={doc(
          p('p', '<b>tučně</b> <a href="https://example.org">web</a> <a href="/chapters/x">kapitola</a>'),
          table('t'),
          { id: 'c', type: 'code', data: { code: '<b>x</b>' } },
        )}
      />,
    );
    expect(container.querySelector('p b')?.textContent).toBe('tučně');
    expect(screen.getByRole('link', { name: 'web' }).getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByRole('link', { name: 'kapitola' }).getAttribute('rel')).toBeNull();
    expect(screen.getByRole('table', { name: 'Oblasti' })).toBeTruthy();
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Barva', 'Oblast']);
    expect(container.querySelector('pre code')?.textContent).toBe('<b>x</b>');
  });

  it('shows an image with its alt only for an allowed data URL', () => {
    render(<ContentView content={doc(img('i', 'Lebka zepředu', 'Obr. 1'))} />);
    expect(screen.getByRole('img', { name: 'Lebka zepředu' }).getAttribute('src')).toBe(PNG_1PX);
    cleanup();
    const { container } = render(
      <ContentView
        content={doc({
          id: 'i',
          type: 'image',
          data: { file: { url: 'https://evil.example/x.png' }, alt: 'x', caption: '' },
        })}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows an SVG only through <img>, never inline; the browser checks size and canonical prefix (CH-027, D2, F7)', () => {
    const toUrl = (s: string) => `data:image/svg+xml;base64,${Buffer.from(s, 'utf8').toString('base64')}`;
    const svgImage = (id: string, svg: string) => ({
      id,
      type: 'image' as const,
      data: { file: { url: toUrl(svg) }, alt: id, caption: '' },
    });
    const clean = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>';
    // Not the canonical root: never rendered. (A hostile body behind the canonical prefix cannot be saved: the server's
    // schema runs the whitelist, schema.test.ts; and <img> runs no script anyway.)
    const foreign = '<?xml version="1.0"?><svg onload="alert(1)"><script>alert(1)</script></svg>';
    const { container } = render(<ContentView content={doc(svgImage('clean', clean), svgImage('foreign', foreign))} />);
    expect(screen.getByRole('img', { name: 'clean' }).getAttribute('src')).toBe(toUrl(clean));
    expect(screen.queryByRole('img', { name: 'foreign' })).toBeNull();
    expect(container.querySelector('svg, script, foreignObject')).toBeNull();
    expect(container.innerHTML).not.toMatch(/<svg|onload/);
  });

  it('loads an image file only when the caller passes its own check (the documentation), never by default', () => {
    const file = doc({
      id: 'i',
      type: 'image',
      data: { file: { url: '/docs/img/a.webp' }, alt: 'Seznam kapitol', caption: '' },
    });
    const { container } = render(<ContentView content={file} />);
    expect(container.querySelector('img')).toBeNull();
    cleanup();
    render(<ContentView content={file} isImageAllowed={(url) => url.startsWith('/docs/img/')} />);
    expect(screen.getByRole('img', { name: 'Seznam kapitol' }).getAttribute('src')).toBe('/docs/img/a.webp');
  });

  it('skips a block type it does not know instead of rendering it', () => {
    const unknown = {
      id: 'z',
      type: 'raw',
      data: { html: '<img src=x onerror=alert(1)>' },
    } as unknown as ChapterContent['blocks'][number];
    const { container } = render(<ContentView content={doc(p('p', 'a'), unknown)} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('a');
  });
});

describe('images by id (R58) and internal links (R59)', () => {
  const byId = doc({
    id: 'i',
    type: 'image',
    data: { file: { imageId: 'a'.repeat(24) }, alt: 'Lebka zepředu', caption: 'Popisek', width: 800, height: 600 },
  });

  it('CH-033: an image by id is drawn by the caller with its size and alt; without a caller it is skipped', () => {
    const { container } = render(<ContentView content={byId} />);
    expect(container.querySelector('img, figure')).toBeNull();
    cleanup();
    const renderImage = vi.fn(({ imageId, className, width, height, alt }) => (
      <img data-id={imageId} className={className} width={width} height={height} alt={alt} />
    ));
    render(<ContentView content={byId} renderImage={renderImage} />);
    const image = screen.getByRole('img', { name: 'Lebka zepředu' });
    expect(image.getAttribute('data-id')).toBe('a'.repeat(24));
    expect(image.getAttribute('width')).toBe('800');
    expect(image.getAttribute('height')).toBe('600');
    expect(screen.getByText('Popisek').tagName).toBe('FIGCAPTION');
  });

  it('CH-033: a caller that has nothing to show (the file cannot load) leaves no empty figure', () => {
    const { container } = render(<ContentView content={byId} renderImage={() => null} />);
    expect(container.querySelector('figure')).toBeNull();
  });

  const link = (href: string) => doc(p('p', `<a href="${href}">Kapitola</a>`));

  it('CH-035: a link inside the application goes to onNavigate; a plain click does not load the page', async () => {
    const onNavigate = vi.fn();
    render(<ContentView content={link('/chapters/ch-1')} onNavigate={onNavigate} />);
    const anchor = screen.getByRole('link', { name: 'Kapitola' });
    expect(anchor.getAttribute('href')).toBe('/chapters/ch-1');
    await userEvent.click(anchor);
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith('/chapters/ch-1');
  });

  it('CH-035: other origins, mailto and modified clicks are not routed: the browser keeps them', () => {
    const onNavigate = vi.fn();
    // Registered on the document, i.e. after React's own listener at the root: the click it sees is the one the
    // renderer left alone, so `defaultPrevented` tells whether the link was taken over (a handler on the anchor itself
    // would run first and hide that, DEVCR-V11-6 MAJOR-1).
    const seen: boolean[] = [];
    const watch = (event: Event) => {
      seen.push(event.defaultPrevented);
      event.preventDefault(); // jsdom would "navigate"; nothing to load here
    };
    document.addEventListener('click', watch);
    try {
      const click = (href: string, init: MouseEventInit = {}) => {
        render(<ContentView content={link(href)} onNavigate={onNavigate} />);
        fireEvent.click(screen.getByRole('link', { name: 'Kapitola' }), init);
        cleanup();
      };
      // `//host` and `/\host` never reach the renderer as links (safeHref drops them, #373).
      for (const href of ['https://example.org/x', 'http:example.org/x', 'mailto:a@example.org']) click(href);
      expect(onNavigate).not.toHaveBeenCalled();
      expect(seen).toEqual([false, false, false]);
      // An in-app link with a modifier or another button is the browser's too (new tab, download, context action).
      for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])
        click('/models/m-1', init);
      expect(onNavigate).not.toHaveBeenCalled();
      expect(seen.slice(3)).toEqual([false, false, false, false, false]);
      // The plain click on the same link is routed, and the renderer prevented the page load.
      click('/models/m-1');
      expect(onNavigate).toHaveBeenCalledExactlyOnceWith('/models/m-1');
      expect(seen.at(-1)).toBe(true);
    } finally {
      document.removeEventListener('click', watch);
    }
  });
});

describe('area links (#49)', () => {
  const content = doc(
    p('p', `Viz ${area('skull', 'tex1', 'a-red', 'čelní kost')} a ${area('skull', 'tex1', 'a-gone', 'zmizelá')}.`),
  );
  // CH-037: the host gives the colour of the area by its stable id from the model's current areas
  const available = (a: AreaRef) => (a.areaId === 'a-red' ? '#ff0000' : null);

  it('an existing area is a button named by its text with a colour square; a missing one is plain text', () => {
    const { container } = render(<ContentView content={content} areaColor={available} onAreaSelect={() => {}} />);
    const button = screen.getByRole('button', { name: 'čelní kost' });
    expect(button.getAttribute('type')).toBe('button');
    const swatch = button.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(swatch.style.backgroundColor).toBe('rgb(255, 0, 0)');
    expect(screen.queryByRole('button', { name: 'zmizelá' })).toBeNull();
    expect(container.textContent).toBe('Viz čelní kost a zmizelá.');
  });

  it('is operable by keyboard: Tab focuses it, Enter and Space select the area', async () => {
    const onAreaSelect = vi.fn();
    const user = userEvent.setup();
    render(<ContentView content={content} areaColor={available} onAreaSelect={onAreaSelect} />);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'čelní kost' }));
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onAreaSelect).toHaveBeenCalledTimes(2);
    expect(onAreaSelect).toHaveBeenCalledWith(
      { modelId: 'skull', textureId: 'tex1', areaId: 'a-red' },
      expect.any(HTMLButtonElement),
    );
  });

  it('the link of the selected area is marked with aria-pressed (#613)', () => {
    const view = (selected?: (a: AreaRef) => boolean) => (
      <ContentView content={content} areaColor={available} onAreaSelect={() => {}} areaSelected={selected} />
    );
    const { rerender } = render(view());
    const link = () => screen.getByRole('button', { name: 'čelní kost' });
    expect(link().hasAttribute('aria-pressed')).toBe(false);
    rerender(view((a) => a.areaId === 'a-red'));
    expect(link().getAttribute('aria-pressed')).toBe('true');
    rerender(view(() => false));
    expect(link().getAttribute('aria-pressed')).toBe('false');
  });

  it('without a selection handler every area link is text', () => {
    render(<ContentView content={content} areaColor={() => '#ff0000'} />);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });
});

describe('VO-04: no dangerouslySetInnerHTML in the package, and the lint rule applies here', () => {
  // The package's sources and its tests (#500: tests/ mirrors src/).
  const pkg = path.resolve(import.meta.dirname, '../..');
  const src = path.join(pkg, 'src');
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [path.join(dir, e.name)] : [],
    );

  it('no source file uses it or switches the rule off', () => {
    // The oracle (tests/safe-html.ts) parses HTML with innerHTML on purpose; this test file names the rule.
    const exempt = [path.join(pkg, 'tests', 'safe-html.ts'), path.join(pkg, 'tests', 'react', 'ContentView.test.tsx')];
    const forbidden = /dangerouslySetInnerHTML|innerHTML|dom-no-dangerously-set-innerhtml/;
    // The only lint switch in the package: no-control-regex for the URL check (sanitize/url.ts).
    const disables = /eslint-disable(?!-next-line no-control-regex )/;
    const offenders = [...files(src), ...files(path.join(pkg, 'tests'))]
      .filter((f) => !exempt.includes(f))
      .filter((f) => forbidden.test(readFileSync(f, 'utf8')) || disables.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('mutant: a renderer with dangerouslySetInnerHTML fails lint in this package', async () => {
    const eslint = new ESLint({ cwd: path.resolve(pkg, '../..') });
    const [result] = await eslint.lintText(
      'export function Mutant({ html }: { html: string }) {\n  return <p dangerouslySetInnerHTML={{ __html: html }} />;\n}\n',
      // A real file's path: the type-aware rules (#534) refuse one that no tsconfig holds.
      { filePath: path.join(src, 'react', 'ContentView.tsx') },
    );
    expect(result!.messages.map((m) => m.ruleId)).toContain('@eslint-react/dom-no-dangerously-set-innerhtml');
  }, 60_000);
});

// DEVCR-M2-2 round 2
describe('review round 2', () => {
  it('MINOR-2: no button or link without an accessible name, even for blank link text', () => {
    const mark = (inner: string) =>
      `<mark class="texture-link" data-model-id="m1" data-texture-id="t1" data-area-id="a1">${inner}</mark>`;
    const { container } = render(
      <ContentView
        content={doc(
          p('a', `Kost ${mark(' ')} a <a href="https://example.org"> </a>`),
          p('b', `${mark('&nbsp;')}${mark('<br>')}${mark('<b> </b>')}<a href="https://example.org"><br></a>`),
        )}
        areaColor={() => '#ff0000'}
        onAreaSelect={() => {}}
      />,
    );
    const nameless = [...container.querySelectorAll('button, a')].filter((el) => (el.textContent ?? '').trim() === '');
    expect(nameless.map((el) => el.outerHTML)).toEqual([]);
  });

  it.each(['\\\\evil.example/x', '/\\evil.example', '//evil.example'])(
    '#373: %s is shown as text, not a link',
    (href) => {
      const { container } = render(<ContentView content={doc(p('p', `<a href="${href}">x</a>`))} />);
      expect(container.querySelector('a')).toBeNull();
      expect(container.textContent).toContain('x');
    },
  );

  it.each([
    ['http:evil.example', 'noopener noreferrer'],
    ['https://example.org', 'noopener noreferrer'],
    ['/chapters/x', null],
    ['#sec', null],
    ['mailto:a@example.org', null],
  ])('NIT-1: %s gets rel=%s', (href, rel) => {
    const { container } = render(<ContentView content={doc(p('p', `<a href="${href}">x</a>`))} />);
    expect(container.querySelector('a')?.getAttribute('rel') ?? null).toBe(rel);
  });

  it('NIT-5: blocks that skipped the schema are skipped, not thrown on', () => {
    const broken = [
      null,
      1,
      'x',
      { id: 'a' },
      { id: 'b', type: 'paragraph' },
      { id: 'c', type: 'paragraph', data: { text: 5 } },
      { id: 'd', type: 'header', data: { level: 'x', text: { a: 1 } } },
      { id: 'e', type: 'list', data: { items: 'x' } },
      { id: 'f', type: 'list', data: { style: 'ordered', items: [null, 3, { content: 1, items: 'y' }] } },
      { id: 'g', type: 'table', data: { content: [1, [2, null], 'r'] } },
      { id: 'h', type: 'quote', data: {} },
      { id: 'i', type: 'image', data: {} },
      { id: 'j', type: 'image', data: { file: 'x' } },
      { id: 'k', type: 'code', data: { code: [1] } },
      { id: 'l', type: 'unconverted', data: { text: null } },
      { id: 'm', type: 'paragraph', data: { text: 'zůstane' } },
    ] as unknown as ChapterContent['blocks'];
    const { container } = render(<ContentView content={{ blocks: broken }} />);
    expect(container.textContent).toContain('zůstane');
    cleanup();
    expect(() => render(<ContentView content={{ blocks: 'x' } as unknown as ChapterContent} />)).not.toThrow();
  });
});

describe('CH-069: the origin of a picture', () => {
  const picture = (caption: string, credit?: object): ChapterContent =>
    ({
      blocks: [
        {
          id: 'i',
          type: 'image',
          data: { file: { url: PNG_1PX }, alt: 'Lebka', caption, ...(credit ? { credit } : {}) },
        },
      ],
    }) as ChapterContent;
  const renderImageCredit = (credit: { author?: string | undefined }) => <p data-credit="">{credit.author}</p>;

  it('is drawn by the caller under the caption', () => {
    const { container } = render(
      <ContentView content={picture('Popisek', { author: ' Jan ' })} renderImageCredit={renderImageCredit} />,
    );
    const under = container.querySelector('figcaption')!;
    expect(under.textContent).toBe('PopisekJan');
    expect(under.lastElementChild!.querySelector('[data-credit]')).not.toBeNull();
  });

  it('is drawn without a caption too, and a picture without it has nothing under it', () => {
    const { container } = render(
      <ContentView content={picture('', { author: 'Jan' })} renderImageCredit={renderImageCredit} />,
    );
    expect(container.querySelector('figcaption')!.textContent).toBe('Jan');
    cleanup();
    const plain = render(<ContentView content={picture('')} renderImageCredit={renderImageCredit} />);
    expect(plain.container.querySelector('figcaption')).toBeNull();
  });
});
