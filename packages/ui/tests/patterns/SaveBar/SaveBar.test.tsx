// #660: the bar with "Uložit" of the editors. Where it stands is its stylesheet (jsdom has no layout).
import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { bottomInset, SAVE_BAR_HEIGHT_VAR } from '../../../src/patterns/SaveBar/bottomInset';
import { revealNotice } from '../../../src/patterns/SaveBar/revealNotice';
import { SaveBar, type SaveBarProps } from '../../../src/patterns/SaveBar/SaveBar';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ language: 'cs' });
});
beforeAll(() => {
  // jsdom has none.
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('style');
});

const view = (props: Partial<SaveBarProps> = {}) =>
  render(
    <I18nextProvider i18n={i18n}>
      <SaveBar label="Akce" {...props}>
        <button type="button">Uložit</button>
      </SaveBar>
    </I18nextProvider>,
  );
const bar = () => screen.getByRole('region', { name: 'Akce' });
const reserved = () => document.documentElement.style.getPropertyValue(SAVE_BAR_HEIGHT_VAR);
const cancel = (onAction: () => void, inMenu?: boolean) => ({
  id: 'cancel',
  label: 'Zrušit',
  onAction,
  control: <button type="button">Zrušit</button>,
  ...(inMenu === undefined ? {} : { inMenu }),
});

/** A bar that sticks, `height` px high (its row as well), in jsdom's window of 768 px. */
function layout(height: number, position = 'sticky') {
  const style = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element) =>
    element.hasAttribute('data-mish-save-bar')
      ? ({ position, getPropertyValue: () => '' } as unknown as CSSStyleDeclaration)
      : style(element),
  );
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height);
}

describe('SaveBar', () => {
  it('is a landmark with the state, the summary, the messages and the buttons, the main one last', () => {
    view({ status: 'Upravujete kvíz', summary: '2 otázky', notices: 'Nejde uložit', more: [cancel(() => {})] });
    expect(bar().textContent).toContain('Upravujete kvíz');
    expect(bar().textContent).toContain('2 otázky');
    expect(bar().textContent).toContain('Nejde uložit');
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(names).toEqual(['Další akce', 'Zrušit', 'Uložit']);
  });

  it('offers the actions in the menu "Další akce", by the keyboard, and the menu returns the focus', async () => {
    const onAction = vi.fn();
    view({ more: [cancel(onAction)] });
    const user = userEvent.setup();
    const more = screen.getByRole('button', { name: 'Další akce' });
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    more.focus();
    await user.keyboard('{Enter}');
    const item = await screen.findByRole('menuitem', { name: 'Zrušit' });
    await waitFor(() => expect(document.activeElement).toBe(item));
    await user.keyboard('{Enter}');
    expect(onAction).toHaveBeenCalledOnce();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Další akce' })));
  });

  it('has no menu without an action for it', () => {
    view({ more: [cancel(() => {}, false)] });
    expect(screen.queryByRole('button', { name: 'Další akce' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Zrušit' })).toBeTruthy();
  });

  it('gives the page its height while it sticks, and takes it back when it goes', () => {
    layout(64);
    const ref = createRef<HTMLDivElement>();
    const { unmount } = view({ ref });
    expect(ref.current).toBe(bar());
    expect(reserved()).toBe('64px');
    document.documentElement.style.setProperty('--mish-cookie-bar-height', '40px');
    expect(bottomInset()).toBe(104);
    unmount();
    expect(reserved()).toBe('');
  });

  it('takes no room where it does not stick (a low window)', () => {
    layout(64, 'static');
    view();
    expect(reserved()).toBe('0px');
  });

  it('is let go when its row would take much of the window', () => {
    layout(400);
    view();
    expect(bar().hasAttribute('data-unstuck')).toBe(true);
  });

  it('is let go while a keyboard covers the bottom of the window', () => {
    layout(64);
    const viewport = Object.assign(new EventTarget(), { height: window.innerHeight - 300, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    view();
    expect(bar().hasAttribute('data-unstuck')).toBe(true);
    viewport.height = window.innerHeight;
    viewport.dispatchEvent(new Event('resize'));
    expect(bar().hasAttribute('data-unstuck')).toBe(false);
  });
});

describe('a field the bar covers (#660)', () => {
  const rect = (top: number, bottom: number) => () => ({ top, bottom }) as DOMRect;
  const field = (top: number, bottom: number, parent: Element = bar().parentElement!) => {
    const input = parent.appendChild(document.createElement('input'));
    input.getBoundingClientRect = rect(top, bottom);
    return input;
  };
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const scrolled = async (input: HTMLElement) => {
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    input.focus();
    // Two frames: WebKit's own scrolling to the field comes after the first.
    await frame();
    await frame();
    return scrollBy.mock.calls;
  };
  const stand = () => {
    view();
    bar().getBoundingClientRect = rect(600, 660);
  };

  it('is scrolled out also when the browser moves it under the bar only after the first frame (#764)', async () => {
    stand();
    const late = field(900, 960);
    requestAnimationFrame(() => requestAnimationFrame(() => (late.getBoundingClientRect = rect(580, 640))));
    expect(await scrolled(late)).toEqual([[0, 48]]);
  });

  it('is scrolled out from under it when the keyboard reaches it, not under a pointer', async () => {
    stand();
    const covered = field(580, 640);
    expect(await scrolled(covered)).toEqual([[0, 48]]);
    expect(await scrolled(field(100, 140))).toEqual([]);
    document.dispatchEvent(new Event('pointerdown'));
    expect(await scrolled(covered)).toEqual([]);
  });

  it('is only of what the bar saves: a dialog, list or menu over the page does not scroll the page', async () => {
    stand();
    const layer = document.body.appendChild(document.createElement('div'));
    expect(await scrolled(field(580, 640, layer))).toEqual([]);
    layer.remove();
  });

  it('is never scrolled back up when it starts above the window', async () => {
    stand();
    expect((await scrolled(field(-40, 640))).every(([, y]) => y >= 0)).toBe(true);
  });
});

describe('a bar that grows over the focused field (#764)', () => {
  const rect = (top: number, bottom: number) => () => ({ top, bottom }) as DOMRect;
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const frames = async () => {
    for (let i = 0; i < 3; i += 1) await frame();
  };
  /** The bar at 600 px with a focused field above it; `grow` makes it higher and reports the new size. */
  async function stand(top = 540, bottom = 590, make = () => document.createElement('input') as HTMLElement) {
    const reports: ((entries: never[]) => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(report: (entries: never[]) => void) {
          reports.push(report);
        }
        observe() {}
        disconnect() {}
      },
    );
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60);
    view();
    bar().getBoundingClientRect = rect(600, 660);
    const input = bar().parentElement!.appendChild(make());
    input.getBoundingClientRect = rect(top, bottom);
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    input.focus();
    await frames();
    const grow = async (by: number) => {
      height.mockReturnValue(60 + by);
      bar().getBoundingClientRect = rect(600 - by, 660);
      reports.forEach((report) => report([]));
      await frames();
    };
    return { grow, scrollBy };
  }

  it('scrolls the field out from under it, also one reached by a pointer', async () => {
    document.dispatchEvent(new Event('pointerdown'));
    const { grow, scrollBy } = await stand();
    expect(scrollBy).not.toHaveBeenCalled();
    await grow(40);
    expect(scrollBy.mock.calls).toEqual([[0, 38]]);
  });

  it('moves nothing while the field stays clear of it', async () => {
    const { grow, scrollBy } = await stand(100, 140);
    await grow(40);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  // #815: type, scroll a little with the wheel, and a message about the save comes.
  it.each(['wheel', 'touchmove'])('also after the reader scrolled by hand (%s)', async (event) => {
    const { grow, scrollBy } = await stand();
    document.dispatchEvent(new Event(event));
    await grow(40);
    expect(scrollBy.mock.calls).toEqual([[0, 38]]);
  });

  it('keeps the line being written in a text editor in sight (#815)', async () => {
    const range = { getBoundingClientRect: () => ({ top: 565, bottom: 590, height: 25 }) as DOMRect };
    vi.spyOn(window, 'getSelection').mockReturnValue({ rangeCount: 1, getRangeAt: () => range } as never);
    const editor = () => {
      const node = document.createElement('div');
      node.tabIndex = 0;
      Object.defineProperty(node, 'isContentEditable', { value: true });
      return node;
    };
    // The editor itself is far taller than the window: only its caret counts.
    const { grow, scrollBy } = await stand(-900, 1500, editor);
    expect(scrollBy).not.toHaveBeenCalled();
    await grow(40);
    expect(scrollBy.mock.calls).toEqual([[0, 38]]);
  });
});

describe('an empty line of a text editor, which has no box of its own (#815)', () => {
  it('is measured by the element it stands in', async () => {
    const reports: ((entries: never[]) => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(report: (entries: never[]) => void) {
          reports.push(report);
        }
        observe() {}
        disconnect() {}
      },
    );
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60);
    view();
    bar().getBoundingClientRect = () => ({ top: 560, bottom: 660 }) as DOMRect;
    const editor = bar().parentElement!.appendChild(document.createElement('div'));
    editor.tabIndex = 0;
    Object.defineProperty(editor, 'isContentEditable', { value: true });
    const line = editor.appendChild(document.createElement('p'));
    line.getBoundingClientRect = () => ({ top: 565, bottom: 590, height: 25 }) as DOMRect;
    const range = { startContainer: line, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) as DOMRect };
    vi.spyOn(window, 'getSelection').mockReturnValue({ rangeCount: 1, getRangeAt: () => range } as never);
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    editor.focus();
    height.mockReturnValue(100);
    reports.forEach((report) => report([]));
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(scrollBy.mock.calls).toEqual([[0, 38]]);
  });
});

describe('whether the bar sticks (#815)', () => {
  /** A window of 768 px: the bar is let go when its row is higher than 307 px. */
  function stand(row: number) {
    const reports: ((entries: never[]) => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(report: (entries: never[]) => void) {
          reports.push(report);
        }
        observe() {}
        disconnect() {}
      },
    );
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(row);
    const bars = (label: string, pending = false, notices?: string) => (
      <I18nextProvider i18n={i18n}>
        <SaveBar
          label="Akce"
          notices={notices}
          check={
            <button type="button" aria-expanded="false">
              Kontrola
            </button>
          }
        >
          <button type="button" data-pending={pending || undefined}>
            {label}
          </button>
        </SaveBar>
      </I18nextProvider>
    );
    const { rerender } = render(bars('Uložit'));
    const report = () => reports.forEach((call) => call([]));
    return {
      /** The row changes its height, and the bar reports its new size. */
      row: (next: number) => (height.mockReturnValue(next), report()),
      /** The row changes its height without a report of the bar's size. */
      quietly: (next: number) => void height.mockReturnValue(next),
      buttons: (label: string, pending?: boolean) => rerender(bars(label, pending)),
      message: (text?: string) => rerender(bars('Uložit', false, text)),
    };
  }
  const unstuck = () => bar().hasAttribute('data-unstuck');
  const resize = () => window.dispatchEvent(new Event('resize'));
  afterEach(() => vi.stubGlobal('innerHeight', 768));

  it.each([
    [280, 330, false],
    [330, 280, true],
  ])('a save does not change it (row %i, saving %i)', (rest, saving, gone) => {
    const { row, buttons } = stand(rest);
    expect(unstuck()).toBe(gone);
    buttons('Uložit', true);
    row(saving);
    resize();
    expect(unstuck()).toBe(gone);
  });

  it('nor does the opened list of the check, also with a message or another window; closing it judges', () => {
    const { row } = stand(134);
    const box = bar().querySelector('[data-check]')!;
    const toggle = box.querySelector('button')!;
    toggle.setAttribute('aria-expanded', 'true');
    row(353);
    vi.stubGlobal('innerHeight', 760);
    resize();
    expect(unstuck()).toBe(false);
    toggle.setAttribute('aria-expanded', 'false');
    row(134);
    expect(unstuck()).toBe(false);
    // A row that is high with the list closed lets the bar go as before.
    vi.stubGlobal('innerHeight', 300);
    resize();
    expect(unstuck()).toBe(true);
  });

  it('nor does what the state of the form says', () => {
    const { row } = stand(280);
    row(330);
    expect(unstuck()).toBe(false);
  });

  it('a window, a text size and other buttons do', () => {
    const { row, buttons } = stand(280);
    row(330);
    vi.stubGlobal('innerHeight', 760);
    resize();
    expect(unstuck()).toBe(true);
    row(280);
    document.documentElement.style.fontSize = '20px';
    resize();
    expect(unstuck()).toBe(false);
    buttons('Uložit a publikovat');
    row(330);
    expect(unstuck()).toBe(true);
  });

  it('the width of the window is one of them', () => {
    const { row } = stand(280);
    row(330);
    vi.stubGlobal('innerWidth', 500);
    resize();
    expect(unstuck()).toBe(true);
    vi.stubGlobal('innerWidth', 1024);
  });

  it('and so is the width of the bar', () => {
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
    const { row } = stand(280);
    width.mockReturnValue(400);
    row(330);
    expect(unstuck()).toBe(true);
  });

  it('a resize during a save is judged when the save ends, also without another one', async () => {
    const { buttons, quietly } = stand(280);
    buttons('Uložit', true);
    vi.stubGlobal('innerHeight', 600);
    resize();
    quietly(280);
    buttons('Uložit');
    await waitFor(() => expect(unstuck()).toBe(true));
  });

  it('a row the save left taller is judged when it ends, with nothing else changed', async () => {
    const { buttons, quietly } = stand(280);
    buttons('Uložit', true);
    // A save lasts at least a turn of the event loop: the bar hears of it.
    await new Promise((resolve) => setTimeout(resolve));
    quietly(330);
    buttons('Uložit');
    await waitFor(() => expect(unstuck()).toBe(true));
  });

  // The editor's own check refuses a press: no save runs, and its message is what tells.
  it('a row left taller by a message that came with no save is judged', () => {
    const { row, message } = stand(280);
    message('Kvíz nejde uložit');
    row(330);
    expect(unstuck()).toBe(true);
    message();
    row(280);
    expect(unstuck()).toBe(false);
  });

  it('what changed during a save is judged once it has ended', () => {
    const { row, buttons } = stand(280);
    buttons('Uložit', true);
    vi.stubGlobal('innerHeight', 600);
    resize();
    expect(unstuck()).toBe(false);
    buttons('Uložit');
    row(281);
    expect(unstuck()).toBe(true);
  });
});

describe('a bar let go, standing in the page (#815)', () => {
  async function stand() {
    const reports: ((entries: never[]) => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(report: (entries: never[]) => void) {
          reports.push(report);
        }
        observe() {}
        disconnect() {}
      },
    );
    layout(60, 'static');
    view({ notices: 'Ukládání trvá déle' });
    const seen: string[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      seen.push(this.textContent ?? '');
    });
    const button = screen.getByRole('button', { name: 'Uložit' });
    button.focus();
    /** The bar reports its size, and what follows from it has happened. */
    const report = async (height: number) => {
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height);
      reports.forEach((call) => call([]));
      for (let i = 0; i < 3; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
    };
    const grow = () => report(200);
    return { grow, seen, report };
  }

  it('brings the message and then the pressed button into sight when it grows', async () => {
    const { grow, seen } = await stand();
    await grow();
    expect(seen).toEqual(['Ukládání trvá déle', 'Uložit']);
  });

  it('leaves a reader who has scrolled away', async () => {
    const { grow, seen } = await stand();
    document.dispatchEvent(new Event('wheel'));
    await grow();
    expect(seen).toEqual([]);
  });

  // A refusal by the server: the editor's notice takes the focus between the report and the frame that would scroll.
  it('leaves the page to what has taken the focus in the meantime', async () => {
    const { grow, seen } = await stand();
    // The press was by a pointer, so the notice's own focus asks for no scrolling.
    document.dispatchEvent(new Event('pointerdown'));
    const notice = document.body.appendChild(document.createElement('div'));
    notice.tabIndex = -1;
    const grown = grow();
    notice.focus();
    await grown;
    expect(seen).toEqual([]);
    notice.remove();
  });

  // #994: after a refusal the keyboard is on the message, and the buttons under it must come with it.
  it.each([
    {
      what: 'brings the buttons with a focused message where both fit the window',
      top: 100,
      bottom: 500,
      more: ['UložitZrušit'],
    },
    {
      what: 'leaves the start of a message in sight where the buttons do not fit with it',
      top: 100,
      bottom: 900,
      more: [],
    },
  ])('$what', async ({ top, bottom, more }) => {
    const { grow, seen } = await stand();
    const notices = bar().firstElementChild!;
    const message = notices.appendChild(document.createElement('div'));
    message.tabIndex = -1;
    message.textContent = 'Nejde uložit';
    const save = button();
    save.parentElement!.append(Object.assign(document.createElement('span'), { textContent: 'Zrušit' }));
    message.getBoundingClientRect = () => ({ top }) as DOMRect;
    save.parentElement!.getBoundingClientRect = () => ({ bottom }) as DOMRect;
    document.dispatchEvent(new Event('pointerdown'));
    message.focus();
    await grow();
    expect(seen.slice(1)).toEqual(['Nejde uložit', ...more]);
  });

  const key = (name: string, at: Element = document.body) =>
    at.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  const button = () => screen.getByRole('button', { name: 'Uložit' });

  it.each(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '])(
    'a key that scrolls the page counts as scrolling by hand (%j)',
    async (name) => {
      const { grow, seen } = await stand();
      key(name);
      await grow();
      expect(seen).toEqual([]);
    },
  );

  it.each([
    ['Enter', () => document.body],
    ['Tab', () => document.body],
    [' ', button],
    ['ArrowDown', () => document.body.appendChild(document.createElement('textarea'))],
  ])('a key that does not (%j) ends it', async (name, at) => {
    const { grow, seen } = await stand();
    document.dispatchEvent(new Event('wheel'));
    key(name, at());
    button().focus();
    await grow();
    expect(seen).toHaveLength(2);
  });

  it('so does a pointer', async () => {
    const { grow, seen } = await stand();
    document.dispatchEvent(new Event('wheel'));
    document.dispatchEvent(new Event('pointerdown'));
    await grow();
    expect(seen).toHaveLength(2);
  });

  describe('let go (#828)', () => {
    afterEach(() => {
      vi.stubGlobal('innerHeight', 768);
      document.documentElement.style.fontSize = '';
    });

    /** A bar far below the window of 400 px; a row of 200 px is let go once the row is judged again. */
    async function low() {
      vi.stubGlobal('innerHeight', 400);
      const stood = await stand();
      bar().getBoundingClientRect = () => ({ top: 800, bottom: 860 }) as DOMRect;
      /** What has the row judged again in a window of the same size: here another text size. */
      const textSize = (size: number) => void (document.documentElement.style.fontSize = `${size}px`);
      return { ...stood, textSize };
    }
    const resize = (height: number) => {
      vi.stubGlobal('innerHeight', height);
      window.dispatchEvent(new Event('resize'));
    };
    const gone = () => bar().hasAttribute('data-unstuck');

    it('takes the reader along when it has the focus', async () => {
      const { grow, seen, textSize } = await low();
      textSize(20);
      await grow();
      expect(gone()).toBe(true);
      expect(seen).toEqual(['Ukládání trvá déle', 'Uložit']);
    });

    it('but not a reader who has scrolled away', async () => {
      const { grow, seen, textSize } = await low();
      document.dispatchEvent(new Event('wheel'));
      textSize(20);
      await grow();
      expect(seen).toEqual([]);
    });

    it('nor when a resize lets it go', async () => {
      const { seen, report } = await low();
      // A window so low that the 60 px row is let go.
      resize(100);
      expect(gone()).toBe(true);
      await report(200);
      expect(seen).toEqual([]);
    });

    it('takes the reader along again after a resize that the bar did not report', async () => {
      const { grow, seen, textSize } = await low();
      resize(390);
      textSize(20);
      await grow();
      expect(seen).toEqual(['Ukládání trvá déle', 'Uložit']);
    });

    // WebKit may report the bar's size before the window says that it was resized.
    it('nor when the report of its size comes before the resize is told', async () => {
      const { seen, report } = await low();
      vi.stubGlobal('innerHeight', 100);
      await report(200);
      expect(gone()).toBe(true);
      expect(seen).toEqual([]);
    });

    it('takes the reader along also when it is let go without growing', async () => {
      const { seen, report, textSize } = await low();
      await report(200);
      expect([gone(), seen.length]).toEqual([false, 0]);
      textSize(20);
      await report(200);
      expect(seen).toEqual(['Ukládání trvá déle', 'Uložit']);
    });

    it('and again after it has stuck again in the meantime', async () => {
      const { grow, seen, report, textSize } = await low();
      textSize(20);
      await grow();
      // The message has gone: the bar is lower and sticks again.
      textSize(21);
      await report(60);
      expect(gone()).toBe(false);
      seen.length = 0;
      textSize(22);
      await grow();
      expect(seen).toEqual(['Ukládání trvá déle', 'Uložit']);
    });
  });

  // The scrollbar dragged: no event tells of it.
  it.each([
    ['below', 800],
    ['above', -100],
  ])('leaves a reader for whom the bar was %s the window', async (_, top) => {
    const { grow, seen } = await stand();
    bar().getBoundingClientRect = () => ({ top, bottom: top + 60 }) as DOMRect;
    await grow();
    expect(seen).toEqual([]);
  });
});

describe('a link in a long message (#660)', () => {
  // The box of the messages is 100 px high and scrolls by itself; the page does not move for it (the stylesheet's
  // negative margin), so the box is scrolled by hand.
  it('is brought into sight inside the box when it takes the focus', async () => {
    view({ notices: <a href="#name">Vyplňte název.</a> });
    const link = screen.getByRole('link', { name: 'Vyplňte název.' });
    const box = link.parentElement!;
    const rect = (top: number, bottom: number) => () => ({ top, bottom }) as DOMRect;
    box.getBoundingClientRect = rect(500, 600);
    const at = async (top: number, bottom: number) => {
      link.blur();
      box.scrollTop = 50;
      link.getBoundingClientRect = rect(top, bottom);
      link.focus();
      // After the browser's own scrolling, which WebKit does after the event.
      for (let i = 0; i < 2; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
      return box.scrollTop;
    };
    expect(await at(610, 630)).toBe(80);
    expect(await at(480, 500)).toBe(30);
    expect(await at(520, 540)).toBe(50);
    // Taller than the box (the whole message takes the focus): its start, not its end.
    expect(await at(508, 800)).toBe(58);
  });
});

describe('the page behind a link of a message (#660)', () => {
  it('stays where it was when the browser moves it for the focus, as WebKit does', async () => {
    const scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);
    vi.stubGlobal('scrollY', 200);
    view({ notices: <a href="#name">Vyplňte název.</a> });
    screen.getByRole('link', { name: 'Vyplňte název.' }).focus();
    vi.stubGlobal('scrollY', 340);
    for (let i = 0; i < 2; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(scrollTo).toHaveBeenCalledWith(window.scrollX, 200);
  });

  it('follows the link when it is pressed: a click moves the focus on to the field at once', async () => {
    const scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);
    vi.stubGlobal('scrollY', 900);
    view({ notices: <a href="#name">Vyplňte název.</a> });
    screen.getByRole('link', { name: 'Vyplňte název.' }).focus();
    const field = document.body.appendChild(document.createElement('input'));
    field.focus();
    vi.stubGlobal('scrollY', 100);
    for (let i = 0; i < 2; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(scrollTo).not.toHaveBeenCalled();
    field.remove();
  });
});

describe('revealNotice', () => {
  const notice = () => {
    const node = document.body.appendChild(document.createElement('div'));
    node.scrollIntoView = vi.fn();
    return node;
  };
  const frames = async () => {
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
  };

  it('scrolls to a message after the focus went back to the button, so that it stays in view', async () => {
    view();
    const lost = notice();
    const order: string[] = [];
    lost.scrollIntoView = vi.fn(() => order.push('message'));
    revealNotice(lost);
    // As useFailureFocus does, after the message is in the page: the browser scrolls to the button.
    screen.getByRole('button', { name: 'Uložit' }).addEventListener('focus', () => order.push('button'));
    screen.getByRole('button', { name: 'Uložit' }).focus();
    await frames();
    expect(order).toEqual(['button', 'message']);
    expect(lost.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    lost.remove();
  });

  it('leaves the page where the author has gone on', async () => {
    view();
    const field = document.body.appendChild(document.createElement('input'));
    field.focus();
    const elsewhere = notice();
    revealNotice(elsewhere);
    await frames();
    expect(elsewhere.scrollIntoView).not.toHaveBeenCalled();
    field.remove();
    elsewhere.remove();
  });
});

describe('a bar that is gone leaves nothing behind (#815)', () => {
  /** The frames asked for and not yet run, by their number. */
  function frames() {
    const waiting = new Map<number, FrameRequestCallback>();
    let next = 0;
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => (waiting.set(++next, run), next));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => void waiting.delete(id));
    return waiting;
  }
  const field = () => document.body.appendChild(document.createElement('input'));

  it('no frame that would still scroll', () => {
    const waiting = frames();
    const { unmount } = view();
    const input = field();
    input.focus();
    expect(waiting.size).toBe(1);
    unmount();
    expect(waiting.size).toBe(0);
    input.remove();
  });

  it('nor the second of the two frames', () => {
    const waiting = frames();
    const { unmount } = view();
    const input = field();
    input.focus();
    const [id, first] = [...waiting][0]!;
    waiting.delete(id);
    first(0);
    expect(waiting.size).toBe(1);
    unmount();
    expect(waiting.size).toBe(0);
    input.remove();
  });

  it('nothing that listens for the focus', () => {
    const waiting = frames();
    view().unmount();
    const input = field();
    input.focus();
    expect(waiting.size).toBe(0);
    input.remove();
  });

  it('nothing that listens for the window', () => {
    layout(60);
    const set = vi.spyOn(document.documentElement.style, 'setProperty');
    view().unmount();
    set.mockClear();
    window.dispatchEvent(new Event('resize'));
    expect(set).not.toHaveBeenCalled();
  });
});

describe('a press on the bar while it would be let go (#881)', () => {
  let covered = 0;
  const viewport = Object.assign(new EventTarget(), { scale: 1 });
  Object.defineProperty(viewport, 'height', { get: () => window.innerHeight - covered });
  const keyboard = (px: number) => {
    covered = px;
    viewport.dispatchEvent(new Event('resize'));
  };
  const unstuck = () => bar().hasAttribute('data-unstuck');
  const button = () => screen.getByRole('button', { name: 'Uložit' });
  const later = () =>
    act(() => {
      vi.advanceTimersByTime(200);
    });
  const stand = () => {
    covered = 0;
    layout(64);
    vi.stubGlobal('visualViewport', viewport);
    vi.useFakeTimers();
    view();
  };
  afterEach(() => vi.useRealTimers());

  const press = () => fireEvent.pointerDown(button(), { button: 0, buttons: 1 });

  it.each([
    ['is released', () => fireEvent.pointerUp(button())],
    ['is cancelled', () => fireEvent.pointerCancel(button())],
    ['ends unsaid, and the mouse moves with no button', () => fireEvent.pointerMove(document.body, { buttons: 0 })],
    ['ends unsaid, and a key is pressed', () => fireEvent.keyDown(document.body, { key: 'Tab' })],
    ['ends unsaid, and the next one starts elsewhere', () => fireEvent.pointerDown(document.body, { button: 0 })],
    ['ends in a context menu', () => fireEvent.contextMenu(button())],
    ['ends in another window', () => fireEvent.blur(window)],
  ])('stays where it is until the press %s', (_, end) => {
    stand();
    press();
    keyboard(300);
    later();
    expect(unstuck()).toBe(false);
    end();
    // The click that follows a release still finds the button in its place.
    expect(unstuck()).toBe(false);
    later();
    expect(unstuck()).toBe(true);
  });

  it('brings the pressed button into the window once it is let go', () => {
    stand();
    const shown = vi.spyOn(Element.prototype, 'scrollIntoView');
    button().focus();
    press();
    keyboard(300);
    fireEvent.pointerUp(button());
    expect(shown).not.toHaveBeenCalled();
    later();
    expect(shown.mock.instances).toEqual([button()]);
  });

  it('nor does it come back under the pointer', () => {
    stand();
    keyboard(300);
    press();
    keyboard(0);
    expect(unstuck()).toBe(true);
    fireEvent.pointerUp(button());
    later();
    expect(unstuck()).toBe(false);
  });

  it('a press elsewhere or by another mouse button holds nothing', () => {
    stand();
    fireEvent.pointerDown(document.body, { button: 0 });
    keyboard(300);
    expect(unstuck()).toBe(true);
    fireEvent.pointerDown(button(), { button: 2 });
    keyboard(0);
    expect(unstuck()).toBe(false);
  });
});

describe('SaveBar: a quiet check (CH-059)', () => {
  it('stands in the row, between the state and the buttons, not in the messages', () => {
    view({ status: 'Koncept', notices: <p>Zpráva</p>, check: <p>Kontrola</p> });
    const check = screen.getByText('Kontrola');
    const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(screen.getByText('Koncept'), check)).toBe(true);
    expect(follows(check, screen.getByRole('button', { name: 'Uložit' }))).toBe(true);
    expect(screen.getByText('Zpráva').parentElement!.contains(check)).toBe(false);
  });
});
