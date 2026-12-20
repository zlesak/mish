// The build step of the pre-rendered landing page (VO-06): injection into index.html and its checks.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { inlineCode, injectLanding, pickStylesheets, unknownClasses } from '../../src/landing/inject';

const template = readFileSync(path.resolve(import.meta.dirname, '../../index.html'), 'utf8');
const markup =
  '<div class="page-a1"><h1 class="title-b2">Úvod</h1><svg class="lucide lucide-moon glyph-c3"></svg></div>';
const sheets = [
  { href: '/static/css/async/z.css', css: '.page-a1{}.title-b2{}' },
  { href: '/static/css/async/a.css', css: ':root{--mish-color-bg:#fff}@font-face{}.glyph-c3{}' },
  { href: '/static/css/async/b.css', css: '.page-a1{}' },
];

describe('landing pre-render', () => {
  it('puts the markup into #root behind the marker and links the stylesheets before </head>', () => {
    const html = injectLanding(template, markup, ['/static/css/async/a.css']);
    expect(html).toContain(`<div id="root"><div data-prerendered="">${markup}</div></div>`);
    expect(html).toMatch(/<link rel="stylesheet" href="\/static\/css\/async\/a.css" \/><\/head>/);
    // The hide rule and the theme script come first, from the template.
    expect(html.indexOf('/page-init.css')).toBeLessThan(html.indexOf('/static/css/async/a.css'));
  });

  // DEVCR-V5 NIT 3: the static HTML of "/" names the page and describes it; without JavaScript every path says why
  // nothing works (the app needs it).
  it('gives the landing its title and description and adds a noscript notice (escaped)', () => {
    const html = injectLanding(template, markup, [], {
      title: 'MISH – Anatomie <3D>',
      description: 'Skeny "skutečných" preparátů',
      noscript: 'Zapněte JavaScript & obnovte stránku.',
    });
    expect(html).toContain('<title>MISH – Anatomie &lt;3D&gt;</title>');
    expect(html).toContain('<meta name="description" content="Skeny &quot;skutečných&quot; preparátů" />');
    expect(html).toContain('<noscript><p>Zapněte JavaScript &amp; obnovte stránku.</p></noscript><div id="root">');
    expect(html.match(/<title>/g)).toHaveLength(1);
  });

  it('refuses a template without exactly one empty #root', () => {
    expect(() => injectLanding('<html><head></head><body></body></html>', markup)).toThrow(/exactly once/);
  });

  it('picks the fewest stylesheets that define every class and the global CSS (tokens, fonts)', () => {
    expect(pickStylesheets(markup, sheets)).toEqual(['/static/css/async/a.css', '/static/css/async/z.css']);
  });

  it('mutant: a class no stylesheet defines (CSS Modules names differ between the builds) fails the build', () => {
    expect(() => pickStylesheets('<p class="other-x9"></p>', sheets)).toThrow(/\.other-x9/);
    expect(unknownClasses('<p class="other-x9 lucide"></p>', '.page-a1{}')).toEqual(['other-x9']);
    // A shorter hash is a prefix of the real class name, not the same class.
    expect(unknownClasses('<p class="page-a"></p>', '.page-a1{}')).toEqual(['page-a']);
    expect(() => pickStylesheets('<p class="page-a"></p>', sheets)).toThrow(/\.page-a\b/);
  });

  it('mutant: inline script, style or event handler in the markup is reported (CSP)', () => {
    expect(inlineCode('<p style="color:red" onclick="x()"><script>1</script><style></style></p>')).toEqual([
      'style="',
      'onclick="',
      '<script',
      '<style',
    ]);
    expect(inlineCode(markup)).toEqual([]);
  });
});
