/** Marker of the pre-rendered markup inside #root (landing/prerender.css hides it on every other path). */
export const PRERENDERED_ATTRIBUTE = 'data-prerendered';

/**
 * index.html with the landing markup in #root. React's createRoot replaces it on start (no hydration: the header's
 * session state and the remembered theme are only known in the browser). Fails if the template changed shape.
 */
export interface LandingHead {
  /** Document title of the landing page ("<h1> – MISH"). */
  title: string;
  /** Meta description of the public page. */
  description: string;
  /** Shown when JavaScript is off (on every path: index.html is also the SPA fallback). */
  noscript: string;
}

const escapeHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export function injectLanding(
  indexHtml: string,
  landingHtml: string,
  stylesheets: readonly string[] = [],
  head?: LandingHead,
): string {
  const empty = '<div id="root"></div>';
  if (indexHtml.split(empty).length !== 2) throw new Error(`prerender: index.html must contain ${empty} exactly once`);
  if (indexHtml.split('</head>').length !== 2) throw new Error('prerender: index.html must have one </head>');
  const links = stylesheets.map((href) => `<link rel="stylesheet" href="${href}" />`).join('');
  let html = indexHtml
    .replace('</head>', `${links}</head>`)
    .replace(empty, `<div id="root"><div ${PRERENDERED_ATTRIBUTE}="">${landingHtml}</div></div>`);
  if (head) {
    const title = /<title>[^<]*<\/title>/;
    if (!title.test(html)) throw new Error('prerender: index.html must have a <title>');
    html = html
      .replace(
        title,
        `<title>${escapeHtml(head.title)}</title>\n    <meta name="description" content="${escapeHtml(head.description)}" />`,
      )
      .replace('<div id="root">', `<noscript><p>${escapeHtml(head.noscript)}</p></noscript><div id="root">`);
  }
  return html;
}

export interface Stylesheet {
  href: string;
  css: string;
}

/** Besides the classes, the first paint needs the tokens and the web fonts (global CSS of @mish/ui and the shell). */
const GLOBAL_MARKERS = ['--mish-color-bg:', '@font-face'];

/**
 * The app's CSS reaches the page with its JavaScript (Module Federation chunks), too late for a pre-rendered first
 * paint. The fewest build stylesheets that define every class of the landing markup and the global CSS, linked from
 * the head (render-blocking, same origin: CSP style-src 'self'). Throws when something is not defined anywhere.
 */
export function pickStylesheets(markup: string, sheets: readonly Stylesheet[]): string[] {
  const needed = new Set([...classesOf(markup).map((name) => `.${name}`), ...GLOBAL_MARKERS]);
  const picked: string[] = [];
  const ordered = [...sheets].sort((a, b) => a.href.localeCompare(b.href));
  while (needed.size > 0) {
    let best: { sheet: Stylesheet; covers: string[] } | undefined;
    for (const sheet of ordered) {
      const covers = [...needed].filter((token) => defines(sheet.css, token));
      if (covers.length > (best?.covers.length ?? 0)) best = { sheet, covers };
    }
    if (!best) throw new Error(`prerender: no stylesheet of the build defines ${[...needed].sort().join(', ')}`);
    picked.push(best.sheet.href);
    for (const token of best.covers) needed.delete(token);
  }
  return picked;
}

function classesOf(markup: string): string[] {
  const used = new Set(
    [...markup.matchAll(/class="([^"]*)"/g)].flatMap(([, list]) => list!.split(/\s+/).filter(Boolean)),
  );
  return [...used].filter((name) => !UNSTYLED.test(name)).sort();
}

/** Lucide puts its own marker classes on every icon (`lucide lucide-moon`); nothing styles them. */
const UNSTYLED = /^lucide(-|$)/;

/** Class names used in the markup that no stylesheet of the build defines (CSS Modules hashes must match). */
export function unknownClasses(markup: string, css: string): string[] {
  return classesOf(markup).filter((name) => !defines(css, `.${name}`));
}

/** `.title-U3qE3Q` as a whole selector token: `.title-U3qE3` must not match it (a prefix is another class). */
const defines = (css: string, token: string): boolean =>
  token.startsWith('.')
    ? new RegExp(`${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(css)
    : css.includes(token);

/** Inline script or style in the markup would break CSP (script-src 'self', style-src without unsafe-inline). */
export function inlineCode(markup: string): string[] {
  return [...markup.matchAll(/<script\b|<style\b|\sstyle="|\son[a-z]+="/gi)].map(([found]) => found.trim());
}
