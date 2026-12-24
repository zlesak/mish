// #660: the bar with "Uložit" of the editors. Where it stands is its stylesheet (jsdom has no layout).
import { createRef } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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
  const field = (top: number, bottom: number) => {
    const input = document.body.appendChild(document.createElement('input'));
    input.getBoundingClientRect = rect(top, bottom);
    return input;
  };
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

  it('is scrolled out from under it when the keyboard reaches it, not under a pointer', async () => {
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    view();
    bar().getBoundingClientRect = rect(600, 660);
    const covered = field(580, 640);
    covered.focus();
    await frame();
    expect(scrollBy).toHaveBeenLastCalledWith(0, 48);

    scrollBy.mockClear();
    const free = field(100, 140);
    free.focus();
    await frame();
    document.dispatchEvent(new Event('pointerdown'));
    covered.focus();
    await frame();
    expect(scrollBy).not.toHaveBeenCalled();
    covered.remove();
    free.remove();
  });
});

describe('revealNotice', () => {
  const notice = () => {
    const node = document.createElement('div');
    node.scrollIntoView = vi.fn();
    return node;
  };

  it('scrolls to a message while the focus is lost or in the bar, and leaves it where the author has gone on', () => {
    view();
    const lost = notice();
    revealNotice(lost);
    expect(lost.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    screen.getByRole('button', { name: 'Uložit' }).focus();
    const fromBar = notice();
    revealNotice(fromBar);
    expect(fromBar.scrollIntoView).toHaveBeenCalled();
    const field = document.body.appendChild(document.createElement('input'));
    field.focus();
    const elsewhere = notice();
    revealNotice(elsewhere);
    expect(elsewhere.scrollIntoView).not.toHaveBeenCalled();
    field.remove();
  });
});
