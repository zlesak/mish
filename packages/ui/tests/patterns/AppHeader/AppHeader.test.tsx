import { act, fireEvent, render, screen } from '@testing-library/react';
import { useLayoutEffect, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AppHeader, type AppHeaderProps } from '../../../src/patterns/AppHeader/AppHeader';
import { hasLoadFailed } from '../../../src/patterns/LazySection/lazyRetry';

const props: AppHeaderProps = {
  brand: { label: 'MISH', href: '/' },
  navigationLabel: 'Hlavní navigace',
  skipLinkLabel: 'Přeskočit na obsah',
  navItems: [
    { id: 'c', label: 'Kapitoly', href: '/chapters', isCurrent: true },
    { id: 'm', label: 'Modely', href: '/models' },
  ],
  actions: <a href="/profile">Můj profil</a>,
};
/** A sheet whose code arrives when `arrive` / `fail` says. */
function phoneMenu() {
  let arrive: () => void = () => undefined;
  let fail: () => void = () => undefined;
  const load = vi.fn(
    () =>
      new Promise<(close: () => void) => ReactNode>((resolve, reject) => {
        arrive = () =>
          resolve((close) => (
            <button type="button" onClick={close}>
              zavřít list
            </button>
          ));
        fail = () => reject(new Error('chunk'));
      }),
  );
  return {
    load,
    arrive: () => act(async () => arrive()),
    fail: () => act(async () => fail()),
    menu: { label: 'Kapitoly', name: 'Kapitoly – menu: navigace a účet', loadingLabel: 'Načítám…', load },
  };
}
const panelOf = () => screen.getByRole('link', { name: 'Modely' }).closest('[data-open]')!;

describe('AppHeader phone menu (#655: a narrow header has the logo and one button that opens a sheet)', () => {
  it('without phoneMenu there is no button (a visitor keeps the actions in the header)', () => {
    render(<AppHeader {...props} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  // #1060: which query applies is in the stylesheet (AppHeader.css.test.ts); jsdom has no layout.
  it.each([
    [5, false],
    [6, true],
  ])('with %i navigation items the header says whether it is crowded', (count, crowded) => {
    const navItems = Array.from({ length: count }, (_, i) => ({ id: `${i}`, label: `Modul ${i}`, href: `/${i}` }));
    const { container } = render(<AppHeader {...props} navItems={navItems} phoneMenu={phoneMenu().menu} />);
    const inner = container.querySelector('header > div')!;
    expect(/crowded/.test(inner.className)).toBe(crowded);
  });

  it('a compact menu is an icon with a name, after what stays in the row, and no tour target', () => {
    const { label: _label, ...menu } = phoneMenu().menu;
    render(<AppHeader {...props} navItems={[]} phoneMenu={menu} />);
    const button = screen.getByRole('button', { name: menu.name });
    expect(button.textContent).toBe('');
    expect(button.hasAttribute('data-tour')).toBe(false);
    expect(button.parentElement!.hasAttribute('data-tour')).toBe(false);
    const action = screen.getByRole('link', { name: 'Můj profil' });
    // The order of the keyboard is the order on the screen.
    expect(action.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the button shows the module, names what it opens, and is the tour target of the navigation and the account', () => {
    render(<AppHeader {...props} phoneMenu={phoneMenu().menu} />);
    const button = screen.getByRole('button', { name: 'Kapitoly – menu: navigace a účet' });
    expect(button.textContent).toBe('Kapitoly');
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.getAttribute('data-tour')).toBe('nav');
    expect(button.parentElement!.getAttribute('data-tour')).toBe('account');
  });

  it('loads the sheet only on demand, once, and closing it returns the focus to the button', async () => {
    const sheet = phoneMenu();
    render(<AppHeader {...props} phoneMenu={sheet.menu} />);
    const button = screen.getByRole('button', { name: sheet.menu.name });
    expect(sheet.load).not.toHaveBeenCalled();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(sheet.load).toHaveBeenCalledTimes(1);
    // Safari does not focus a clicked button: the sheet must have something to return the focus to.
    expect(document.activeElement).toBe(button);
    await sheet.arrive();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    // The keyboard is in the sheet; a focus that does not scroll the page under it brings it back.
    screen.getByRole('button', { name: 'zavřít list' }).focus();
    const focus = vi.spyOn(button, 'focus');
    fireEvent.click(screen.getByRole('button', { name: 'zavřít list' }));
    expect(screen.queryByRole('button', { name: 'zavřít list' })).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('when the sheet does not arrive, the button opens navigation and actions in the header instead', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sheet = phoneMenu();
    render(<AppHeader {...props} phoneMenu={sheet.menu} />);
    const button = screen.getByRole('button', { name: sheet.menu.name });
    fireEvent.click(button);
    await sheet.fail();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-haspopup')).toBeNull();
    const panel = panelOf();
    expect(panel.getAttribute('data-open')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.contains(screen.getByRole('link', { name: 'Můj profil' }))).toBe(true);
    // Escape and a followed link close it, the button toggles it.
    fireEvent.keyDown(screen.getByRole('link', { name: 'Modely' }), { key: 'Escape' });
    expect(panel.getAttribute('data-open')).toBe('false');
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('link', { name: 'Modely' }));
    expect(panel.getAttribute('data-open')).toBe('false');
  });
});

describe('AppHeader phone menu that cannot be shown (#655: the page stays, the menu is in the header)', () => {
  const chunkError = () => Object.assign(new Error('Loading chunk go failed.'), { name: 'ChunkLoadError' });
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const Broken = (): ReactNode => {
    throw new TypeError("Cannot read properties of undefined (reading 'Y')");
  };

  it('a load that failed on hover is not tried again: a bundler may answer with a half built module', async () => {
    const consoleError = quiet();
    // The second answer resolves although a dependency is missing: the renderer then throws.
    const load = vi
      .fn()
      .mockRejectedValueOnce(chunkError())
      .mockResolvedValue(() => <Broken />);
    render(<AppHeader {...props} phoneMenu={{ ...phoneMenu().menu, load }} />);
    const button = screen.getByRole('button');
    await act(async () => void fireEvent.pointerEnter(button));
    expect(panelOf().getAttribute('data-open')).toBe('false');
    expect(button.hasAttribute('aria-haspopup')).toBe(false);
    // What else loads later may be half built too: LazySection keeps its errors from now on.
    expect(hasLoadFailed()).toBe(true);
    await act(async () => void fireEvent.click(button));
    expect(panelOf().getAttribute('data-open')).toBe('true');
    expect(load).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it('a load on hover that fails while the one of the press runs wins over it', async () => {
    const consoleError = quiet();
    const answers: { resolve: (render: () => ReactNode) => void; reject: (error: unknown) => void }[] = [];
    const load = vi.fn(() => new Promise<() => ReactNode>((resolve, reject) => void answers.push({ resolve, reject })));
    render(<AppHeader {...props} phoneMenu={{ ...phoneMenu().menu, load }} />);
    const button = screen.getByRole('button');
    fireEvent.pointerEnter(button);
    fireEvent.click(button);
    await act(async () => answers[0]!.reject(chunkError()));
    await act(async () => answers[1]!.resolve(() => <p>list</p>));
    expect(screen.queryByText('list')).toBeNull();
    expect(panelOf().getAttribute('data-open')).toBe('true');
    consoleError.mockRestore();
  });

  it('a sheet that throws while it renders opens the menu in the header; nothing else is lost', async () => {
    const consoleError = quiet();
    const load = vi.fn().mockResolvedValue(() => <Broken />);
    render(
      <>
        <AppHeader {...props} phoneMenu={{ ...phoneMenu().menu, load }} />
        <input aria-label="rozepsáno" defaultValue="text" />
      </>,
    );
    const button = screen.getByRole('button');
    await act(async () => void fireEvent.click(button));
    expect(panelOf().getAttribute('data-open')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(panelOf().id);
    expect(document.activeElement).toBe(button);
    expect((screen.getByLabelText('rozepsáno') as HTMLInputElement).value).toBe('text');
    fireEvent.click(button);
    expect(panelOf().getAttribute('data-open')).toBe('false');
    consoleError.mockRestore();
  });

  it('a sheet that does not come in a few seconds gives way to the panel, and does not jump over it later', async () => {
    vi.useFakeTimers();
    const sheet = phoneMenu();
    render(<AppHeader {...props} phoneMenu={sheet.menu} />);
    const button = screen.getByRole('button');
    fireEvent.click(button);
    act(() => void vi.advanceTimersByTime(5000));
    expect(panelOf().getAttribute('data-open')).toBe('true');
    // The button names what it shows now.
    expect(button.hasAttribute('aria-haspopup')).toBe(false);
    expect(button.getAttribute('aria-controls')).toBe(panelOf().id);
    expect(button.hasAttribute('aria-busy')).toBe(false);
    await sheet.arrive();
    expect(screen.queryByRole('button', { name: 'zavřít list' })).toBeNull();
    expect(panelOf().getAttribute('data-open')).toBe('true');
    // The code is here now: the panel closes on a press, the next one opens the sheet.
    fireEvent.click(button);
    expect(panelOf().getAttribute('data-open')).toBe('false');
    fireEvent.click(button);
    await sheet.arrive();
    expect(screen.getByRole('button', { name: 'zavřít list' })).toBeTruthy();
    vi.useRealTimers();
  });

  it('says that the menu is loading once that takes a moment', async () => {
    vi.useFakeTimers();
    const sheet = phoneMenu();
    render(<AppHeader {...props} phoneMenu={sheet.menu} />);
    const button = screen.getByRole('button');
    fireEvent.click(button);
    expect(screen.getByRole('status').textContent).toBe('');
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.getByRole('status').textContent).toBe('Načítám…');
    expect(button.getAttribute('aria-busy')).toBe('true');
    await sheet.arrive();
    expect(screen.getByRole('status').textContent).toBe('');
    expect(button.hasAttribute('aria-busy')).toBe(false);
    vi.useRealTimers();
  });

  it('a header that grows wide under the open sheet gives the focus to the current page in the navigation', async () => {
    let resized: () => void = () => undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe = () => undefined;
        disconnect = () => undefined;
      },
    );
    const sheet = phoneMenu();
    render(<AppHeader {...props} phoneMenu={sheet.menu} />);
    fireEvent.click(screen.getByRole('button'));
    await sheet.arrive();
    screen.getByRole('button', { name: 'zavřít list' }).focus();
    // jsdom lays nothing out: the button has no box, as in a wide header.
    act(() => resized());
    expect(screen.queryByRole('button', { name: 'zavřít list' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Kapitoly' }));
    vi.unstubAllGlobals();
  });
});

describe('AppHeader on scrolling (#655: on a narrow window it leaves and comes back)', () => {
  const scrollTo = (y: number) => {
    Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
    fireEvent.scroll(window);
  };
  const away = () => screen.getByRole('banner').hasAttribute('data-away');

  it('is marked away while scrolling down and back after a short scroll up (the stylesheet acts on it)', () => {
    scrollTo(0);
    render(<AppHeader {...props} />);
    scrollTo(300);
    expect(away()).toBe(true);
    scrollTo(280);
    expect(away()).toBe(true);
    scrollTo(240);
    expect(away()).toBe(false);
    scrollTo(400);
    expect(away()).toBe(true);
    scrollTo(0);
    expect(away()).toBe(false);
  });

  it('stays until the page is scrolled past its own height', () => {
    const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60);
    scrollTo(0);
    render(<AppHeader {...props} />);
    scrollTo(90);
    expect(away()).toBe(true);
    // Within its own height of the top the page has nothing to gain from it leaving.
    scrollTo(50);
    expect(away()).toBe(false);
    offsetHeight.mockRestore();
  });

  it('the way back from a bounce past the end of the page is not a scroll up', () => {
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 2000, configurable: true });
    const end = 2000 - window.innerHeight;
    scrollTo(0);
    render(<AppHeader {...props} />);
    scrollTo(end);
    scrollTo(end + 120);
    scrollTo(end);
    expect(away()).toBe(true);
    Reflect.deleteProperty(document.documentElement, 'scrollHeight');
  });

  /** A size observer whose reports the test makes; `report(height)` is what the browser measured (border box). */
  const headerObserver = () => {
    let callback: (entries: unknown[]) => void = () => undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(onResize: (entries: unknown[]) => void) {
          callback = onResize;
        }
        observe = () => undefined;
        disconnect = () => undefined;
      },
    );
    return (height: number) => act(() => callback([{ borderBoxSize: [{ blockSize: height, inlineSize: 1280 }] }]));
  };
  const row = () => document.documentElement.style.getPropertyValue('--header-row');

  it('gives what sticks under it its real height, not that of the open panel', () => {
    const report = headerObserver();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { unmount } = render(<AppHeader {...props} />);
    report(112);
    expect(row()).toBe('112px');
    report(60.4);
    expect(row()).toBe('60px');
    screen.getByRole('link', { name: 'Modely' }).closest('[data-open]')!.setAttribute('data-open', 'true');
    report(385);
    expect(row()).toBe('60px');
    unmount();
    expect(row()).toBe('');
    vi.unstubAllGlobals();
  });

  // #700: reading a size lays the page out, in WebKit also while a stylesheet is on its way; the header then got its
  // box in the frame of the report that it had none, and the page reported a "ResizeObserver loop" error.
  it('takes the height from the report without measuring, and writes it only when it changed', () => {
    const report = headerObserver();
    const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60);
    const write = vi.spyOn(document.documentElement.style, 'setProperty');
    render(<AppHeader {...props} />);
    report(0);
    expect(row()).toBe('');
    report(60);
    report(60);
    expect(row()).toBe('60px');
    expect(write).toHaveBeenCalledTimes(1);
    expect(offsetHeight).not.toHaveBeenCalled();
    offsetHeight.mockRestore();
    write.mockRestore();
    vi.unstubAllGlobals();
  });

  it('rounds the height and ignores a report without one', () => {
    let callback: (entries: unknown[]) => void = () => undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(onResize: (entries: unknown[]) => void) {
          callback = onResize;
        }
        observe = () => undefined;
        disconnect = () => undefined;
      },
    );
    render(<AppHeader {...props} />);
    act(() => callback([{ borderBoxSize: [{ blockSize: 60.6 }] }]));
    act(() => callback([{ borderBoxSize: [] }]));
    act(() => callback([]));
    expect(row()).toBe('61px');
    vi.unstubAllGlobals();
  });

  // #703: the header may grow or shrink while the panel is open, and keeps its size when that closes: no report comes.
  it('takes the height anew when the panel closes', async () => {
    const observing = new Map<Element, (entries: unknown[]) => void>();
    let height = 56;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: (entries: unknown[]) => void) {}
        private target?: Element;
        observe = (target: Element) => {
          this.target = target;
          observing.set(target, this.callback);
          // A new observation reports the size at once.
          if (target.tagName === 'HEADER') this.callback([{ borderBoxSize: [{ blockSize: height }] }]);
        };
        disconnect = () => void (this.target && observing.delete(this.target));
      },
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const sheet = phoneMenu();
    render(<AppHeader {...props} phoneMenu={sheet.menu} />);
    const button = screen.getByRole('button', { name: sheet.menu.name });
    fireEvent.click(button);
    await sheet.fail();
    height = 72;
    expect(row()).toBe('56px');
    fireEvent.click(button);
    expect(row()).toBe('72px');
    vi.unstubAllGlobals();
  });

  // Before the first paint: only then is the first report, and with it the real height, part of the first frame.
  it('observes its size before the first paint', () => {
    const observe = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observe;
        disconnect = () => undefined;
      },
    );
    let observed = 0;
    function BeforePaint() {
      useLayoutEffect(() => {
        observed = observe.mock.calls.length;
      }, []);
      return null;
    }
    render(
      <>
        <AppHeader {...props} />
        <BeforePaint />
      </>,
    );
    expect(observed).toBe(1);
    vi.unstubAllGlobals();
  });
});

describe('AppHeader logo (#254)', () => {
  it('without a logo the word mark is the text only', () => {
    render(<AppHeader {...props} />);
    expect(document.querySelector('header img')).toBeNull();
  });

  it('the logo is decorative (empty alt), keeps its size as attributes and the link is still named by the text', () => {
    render(
      <AppHeader {...props} brand={{ ...props.brand, logo: { src: '/icons/logo.png', width: 32, height: 32 } }} />,
    );
    const image = document.querySelector('header img')!;
    expect(image.getAttribute('alt')).toBe('');
    expect(image.getAttribute('src')).toBe('/icons/logo.png');
    expect([image.getAttribute('width'), image.getAttribute('height')]).toEqual(['32', '32']);
    const link = screen.getByRole('link', { name: 'MISH' });
    expect(link.contains(image)).toBe(true);
    expect(link.getAttribute('href')).toBe('/');
  });
});
