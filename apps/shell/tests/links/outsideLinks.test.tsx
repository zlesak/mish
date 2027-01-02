// @vitest-environment jsdom
// NAV-031: a link that leads out of MISH asks first, however it is activated, and opens in a new window only after
// the confirmation.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { OutsideLinkGuard } from '../../src/links/OutsideLinkGuard';
import { outsideLinks, watchOutsideLinks } from '../../src/links/outsideLinks';

let i18n: I18n;
let open: ReturnType<typeof vi.fn>;

/** Past the time in which a press is still the second of a double click. */
const later = () => act(() => new Promise<void>((done) => setTimeout(done, 600)));

beforeAll(async () => {
  // Loaded ahead: the first load of the dialog's modules can take longer than a test waits.
  await import('../../src/links/OutsideLinkDialog');
  i18n = await createI18n({ namespaces: ['shell'] });
  watchOutsideLinks();
});
beforeEach(() => {
  open = vi.fn();
  vi.stubGlobal('open', open);
});
afterEach(() => {
  act(() => outsideLinks.clear());
  cleanup();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

function page(html: string) {
  render(
    <I18nextProvider i18n={i18n}>
      <OutsideLinkGuard />
    </I18nextProvider>,
  );
  const box = document.createElement('div');
  box.innerHTML = html;
  document.body.append(box);
  // jsdom logs a navigation it cannot do: a link the guard leaves alone is stopped after the guard has seen it.
  box.addEventListener('click', (event) => event.preventDefault());
  return box;
}

/** True when the click was taken from the browser before the link's own page heard of it. */
function activate(element: Element, init: MouseEventInit = {}, type = 'click') {
  let taken = false;
  const see = (event: Event) => (taken = event.defaultPrevented);
  element.addEventListener(type, see, { once: true });
  act(() => void element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init })));
  element.removeEventListener(type, see);
  return taken;
}

const OUT = 'https://www.example.org/atlas?kost=femur#hlavice';
const dialog = () => screen.findByRole('dialog', { name: 'Otevřít stránku mimo MISH?' });

describe('NAV-031: links out of MISH', () => {
  it('asks and says the whole address with the host emphasised', async () => {
    const box = page(`<a href="${OUT}"><span>atlas</span></a>`);
    expect(activate(box.querySelector('span')!)).toBe(true);
    const shown = await dialog();
    expect(shown.textContent).toContain(OUT);
    expect(shown.querySelector('strong')?.textContent).toBe('www.example.org');
    expect(shown.textContent).toContain('není součástí MISH');
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ['Ctrl + click', { ctrlKey: true }, 'click'],
    ['Cmd + click', { metaKey: true }, 'click'],
    ['Shift + click', { shiftKey: true }, 'click'],
    ['the middle button', { button: 1 }, 'auxclick'],
  ])('asks on %s', async (_name, init, type) => {
    const box = page(`<a href="${OUT}" target="_blank">atlas</a>`);
    expect(activate(box.querySelector('a')!, init, type)).toBe(true);
    await dialog();
  });

  it('leaves the context menu to the browser', () => {
    const box = page(`<a href="${OUT}">atlas</a>`);
    expect(activate(box.querySelector('a')!, { button: 2 }, 'auxclick')).toBe(false);
    expect(activate(box.querySelector('a')!, { button: 2 }, 'contextmenu')).toBe(false);
    expect(outsideLinks.link()).toBeNull();
  });

  it('opens a new window without access back only after the confirmation', async () => {
    const box = page(`<a href="${OUT}">atlas</a>`);
    activate(box.querySelector('a')!);
    await dialog();
    await later();
    fireEvent.click(screen.getByRole('button', { name: 'Otevřít v novém okně' }));
    expect(open).toHaveBeenCalledExactlyOnceWith(OUT, '_blank', 'noopener,noreferrer');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each(['button', 'escape'])('stays on %s and returns the focus to the link', async (way) => {
    const box = page(`<a href="${OUT}">atlas</a>`);
    activate(box.querySelector('a')!);
    const shown = await dialog();
    await later();
    if (way === 'button') fireEvent.click(screen.getByRole('button', { name: 'Zůstat v MISH' }));
    else fireEvent.keyDown(shown, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(box.querySelector('a')));
    expect(open).not.toHaveBeenCalled();
  });

  function pressBeside(shown: HTMLElement) {
    const beside = shown.closest('[data-mish-dialog]')!.parentElement!.parentElement!;
    fireEvent.pointerDown(beside, { button: 0, pointerType: 'mouse' });
    fireEvent.pointerUp(beside, { button: 0, pointerType: 'mouse' });
    fireEvent.click(beside, { button: 0 });
  }

  it('is not answered by the second press of a double click; a later press beside stays', async () => {
    const box = page(`<a href="${OUT}">atlas</a>`);
    activate(box.querySelector('a')!);
    const shown = await dialog();
    pressBeside(shown);
    fireEvent.click(screen.getByRole('button', { name: 'Otevřít v novém okně' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zůstat v MISH' }));
    expect(screen.getByRole('dialog')).toBe(shown);
    expect(open).not.toHaveBeenCalled();
    await later();
    pressBeside(shown);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ['a link in text that is not edited', `<div contenteditable="false"><a href="${OUT}">atlas</a></div>`, 'a'],
    ['an area of an image map', `<map name="m"><area href="${OUT}" alt="atlas"></map>`, 'area'],
    ['an SVG link with xlink:href', `<svg><a xlink:href="${OUT}"><text>atlas</text></a></svg>`, 'text'],
  ])('asks for %s', async (_name, html, pressed) => {
    const box = page(html);
    expect(activate(box.querySelector(pressed)!)).toBe(true);
    expect((await dialog()).textContent).toContain(OUT);
  });

  it.each([
    ['//other.example/x', 'other.example'],
    ['https://mish.example@other.example/x', 'other.example'],
    ['https://příklad.example/x', 'xn--pklad-zsa96e.example'],
    ['http://www.example.org:8080/x', 'www.example.org:8080'],
  ])('shows the real host of %s', async (href, host) => {
    const box = page(`<a href="${href}">odkaz</a>`);
    activate(box.querySelector('a')!);
    const shown = await dialog();
    expect(shown.querySelector('strong')?.textContent).toBe(host);
    expect(shown.textContent).toContain(new URL(href, window.location.href).href);
  });

  it.each([
    '/chapters/ch-1',
    '#part',
    `${'http://localhost:3000'}/auth/realms/mish/account`,
    'blob:http://localhost:3000/1234',
    'mailto:someone@example.org',
    'tel:+420123456789',
  ])('does not ask for %s', (href) => {
    const box = page(`<a href="${href}">odkaz</a>`);
    expect(activate(box.querySelector('a')!)).toBe(false);
    expect(outsideLinks.link()).toBeNull();
  });

  it('does not ask for a link in edited text, which the browser does not follow', () => {
    const box = page(`<div contenteditable="true"><a href="${OUT}">atlas</a></div>`);
    activate(box.querySelector('a')!);
    expect(outsideLinks.link()).toBeNull();
  });

  it('leaves the full screen, which would hide the question', async () => {
    const exit = vi.fn(() => Promise.resolve());
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: document.body });
    Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exit });
    const box = page(`<a href="${OUT}">atlas</a>`);
    activate(box.querySelector('a')!);
    await dialog();
    expect(exit).toHaveBeenCalled();
    Reflect.deleteProperty(document, 'fullscreenElement');
    Reflect.deleteProperty(document, 'exitFullscreen');
  });
});
