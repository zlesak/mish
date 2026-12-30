// @vitest-environment jsdom
// #911: the application's page takes the place of the pre-rendered one; the keyboard stays where it was.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderKeepingPlace } from '../../src/landing/keepPlace';

const page = ({ href = '/sign-in', label = 'Start', extra = '' } = {}) => `
  <header><a href="/">MISH</a><button><svg></svg></button></header>
  <main id="main-content" tabindex="-1">
    <div id="intro"><h1 id="page-title" tabindex="-1">Title</h1><a href="${href}">${label}</a></div>
    <section id="chapter"><h2 id="_R_1">Chapter</h2><p>Some text</p></section>
    ${extra}
    <section><h2>Faculties</h2><a href="/info">More</a></section>
    <section><h2>End</h2><a href="${href}">${label}</a></section>
  </main>
  <footer><a href="/info">Info</a></footer>`;

let root: HTMLElement;
function open(shown = page()) {
  document.body.innerHTML = `<div id="root"><div data-prerendered="">${shown}</div></div>`;
  root = document.getElementById('root')!;
}
const takeOver = (next = page()) => renderKeepingPlace(root, () => void (root.innerHTML = `<div>${next}</div>`));
const at = <T extends Element = HTMLElement>(selector: string, index = 0) =>
  root.querySelectorAll<T & HTMLElement>(selector)[index]!;
/** A press into text, as a browser leaves it: the caret is in the text, the focus on the content around it. */
function click(element: Element) {
  element.closest<HTMLElement>('[tabindex]')?.focus();
  window.getSelection()!.collapse(element.firstChild, 1);
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = '';
});

describe('the place of the keyboard when the application takes the pre-rendered page over', () => {
  it.each([
    ['a link of the header', 'header a', 0],
    ['a button with an icon only', 'header button', 0],
    ['the second of two links alike', 'a[href="/sign-in"]', 1],
    ['a link of the footer', 'footer a', 0],
    ['a heading that takes the focus', 'h1', 0],
  ])('stays on %s, without a scroll', (_, selector, index) => {
    open();
    at(selector, index).focus();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    takeOver();
    expect(document.activeElement).toBe(at(selector, index));
    expect(focus).toHaveBeenCalledWith(expect.objectContaining({ preventScroll: true }));
    focus.mockRestore();
  });

  it.each([
    ['inside the content', 'h2'],
    ['inside the content, in a paragraph', 'p'],
  ])('goes to the text clicked %s, with no ring', (_, selector) => {
    open();
    click(at(selector));
    expect(document.activeElement).toBe(at('main'));
    takeOver();
    expect(document.activeElement).toBe(at(selector));
    expect(at(selector).tabIndex).toBe(-1);
    expect(at(selector).style.outlineStyle).toBe('none');
  });

  it('stays on the content that had it with no text clicked', () => {
    open();
    at('main').focus();
    takeOver();
    expect(document.activeElement).toBe(at('main'));
  });

  it('goes to the section of a control the application does not show (a signed-in reader)', () => {
    open();
    at('a[href="/sign-in"]', 1).focus();
    takeOver(page({ href: '/dashboard', label: 'Overview' }));
    expect(document.activeElement).toBe(at('section', 2));
  });

  it('is found by the section, also when the application has more of the page', () => {
    open();
    at('a[href="/info"]').focus();
    takeOver(page({ extra: '<div><a href="/info">Else</a></div>' }));
    expect(document.activeElement).toBe(at('a[href="/info"]', 1));
  });

  it('goes to the content where the page shows something else', () => {
    open();
    at('a[href="/sign-in"]', 1).focus();
    takeOver('<main id="main-content" tabindex="-1">Error</main>');
    expect(document.activeElement).toBe(at('main'));
  });

  /** Takes over a page scrolled to `top`, which loses the scroll with the old page as WebKit does. */
  function takeOverScrolled(top: number) {
    vi.stubGlobal('scrollY', top);
    const scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);
    renderKeepingPlace(root, () => {
      root.innerHTML = page();
      vi.stubGlobal('scrollY', 0);
    });
    return scrollTo;
  }

  it.each([
    ['with the focus on a link', () => at('a[href="/sign-in"]', 1).focus()],
    ['of a reader who has only scrolled', () => {}],
  ])('keeps the scroll %s', (_, act) => {
    open();
    act();
    const had = document.activeElement !== document.body;
    expect(takeOverScrolled(500)).toHaveBeenCalledWith({ top: 500, behavior: 'instant' });
    expect(document.activeElement).toBe(had ? at('a[href="/sign-in"]', 1) : document.body);
  });

  it('leaves a page at its top alone', () => {
    open();
    expect(takeOverScrolled(0)).not.toHaveBeenCalled();
  });

  it('leaves the scroll to the application where the address names a step', () => {
    window.history.replaceState(null, '', '#quiz');
    open(page({ extra: '<section id="quiz" data-scene="quiz"></section>' }));
    expect(takeOverScrolled(500)).not.toHaveBeenCalled();
    window.history.replaceState(null, '', '/');
  });

  it('keeps the scroll with an address that names no step (the skip link)', () => {
    window.history.replaceState(null, '', '#main-content');
    open();
    expect(takeOverScrolled(500)).toHaveBeenCalled();
    window.history.replaceState(null, '', '/');
  });

  it('takes nothing when the focus is on nothing and nothing was clicked', () => {
    open();
    takeOver();
    expect(document.activeElement).toBe(document.body);
  });

  it('leaves the focus to what the new page has given it', () => {
    open();
    at('header a').focus();
    renderKeepingPlace(root, () => {
      root.innerHTML = page();
      at('footer a').focus();
    });
    expect(document.activeElement).toBe(at('footer a'));
  });

  it('only renders where there is no pre-rendered page', () => {
    document.body.innerHTML = '<div id="root"></div>';
    const render = vi.fn();
    renderKeepingPlace(document.getElementById('root')!, render);
    expect(render).toHaveBeenCalledOnce();
  });
});
