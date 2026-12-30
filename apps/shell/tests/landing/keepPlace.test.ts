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
  vi.restoreAllMocks();
  Reflect.deleteProperty(document.documentElement, 'pressedOn');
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

  it('takes the text out of the Tab order again, with its ring, once the focus has left it', () => {
    open();
    click(at('p'));
    takeOver();
    const text = at('p');
    text.dispatchEvent(new FocusEvent('blur'));
    // The window's own blur: the focus is still there.
    expect(text.style.outlineStyle).toBe('none');
    at('footer a').focus();
    expect(text.style.outlineStyle).toBe('');
    expect(text.hasAttribute('tabindex')).toBe(false);
  });

  it('keeps a tabindex that the application has set since', () => {
    open();
    click(at('p'));
    takeOver();
    const text = at('p');
    text.tabIndex = 0;
    at('footer a').focus();
    expect(text.tabIndex).toBe(0);
    expect(text.style.outlineStyle).toBe('');
  });

  it('goes to the section of a disabled control that was pressed', () => {
    const chips = page({ extra: '<section id="model"><button disabled><b>Chip</b></button></section>' });
    open(chips);
    at('main').focus();
    Object.assign(document.documentElement, { pressedOn: at('b') });
    takeOver(chips);
    expect(document.activeElement).toBe(at('#model'));
  });

  it('takes no place from a selection over several parts of the page', () => {
    open();
    const end = at('footer a').firstChild!;
    window.getSelection()!.setBaseAndExtent(at('header a').firstChild!, 0, end, 1);
    takeOver();
    expect(document.activeElement).toBe(document.body);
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

  /**
   * jsdom lays nothing out: every element of a page gets its top in the document from `tops`, else far below the window.
   * Takes over a page scrolled to `top`, which loses the scroll with the old page as WebKit does.
   */
  function takeOverScrolled(top: number, tops: Record<string, [number, number]> = {}) {
    let next = false;
    vi.stubGlobal('scrollY', top);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const found = Object.entries(tops).find(([selector]) => this.matches(selector));
      const y = (found ? found[1][next ? 1 : 0] : 10_000) - window.scrollY;
      return { top: y, bottom: y + 40 } as DOMRect;
    });
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    renderKeepingPlace(root, () => {
      root.innerHTML = page();
      next = true;
      vi.stubGlobal('scrollY', 0);
    });
    return scrollBy;
  }
  const by = (top: number) => ({ top, behavior: 'instant' });

  it.each([
    ['with the focus on a link', () => at('a[href="/sign-in"]', 1).focus()],
    ['of a reader who has only scrolled', () => {}],
  ])('keeps the text on the screen %s, also where it is higher up on the new page', (_, act) => {
    open();
    act();
    const had = document.activeElement !== document.body;
    // 100 px down the window, and 60 px higher up in the document of the application's page.
    const scrollBy = takeOverScrolled(500, { '#chapter h2': [600, 540], 'main a[href="/sign-in"]': [600, 540] });
    // At the top of the document by now, so the text is at 540 and belongs at 100.
    expect(scrollBy).toHaveBeenCalledExactlyOnceWith(by(440));
    expect(document.activeElement).toBe(had ? at('a[href="/sign-in"]', 1) : document.body);
  });

  it('goes by the text in sight when the focus is on what is not', () => {
    open();
    at('footer a').focus();
    expect(takeOverScrolled(500, { '#chapter h2': [600, 540] })).toHaveBeenCalledExactlyOnceWith(by(440));
  });

  it('keeps the scroll where no text of the content is in sight', () => {
    open();
    expect(takeOverScrolled(500)).toHaveBeenCalledExactlyOnceWith(by(500));
  });

  it('leaves a page at its top alone', () => {
    open();
    expect(takeOverScrolled(0, { '#chapter h2': [600, 540] })).not.toHaveBeenCalled();
  });

  it('leaves the scroll to the application where the address names a step', () => {
    window.history.replaceState(null, '', '#quiz');
    open(page({ extra: '<section id="quiz" data-scene="quiz"></section>' }));
    expect(takeOverScrolled(500)).not.toHaveBeenCalled();
    window.history.replaceState(null, '', '/');
  });

  it('keeps the scroll itself with an anchor that names no step (the browser may still go to it later)', () => {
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
