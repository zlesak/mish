// #609: the panel's code (React Aria's popover) is not on the page until "?" is first used.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PANEL = '../../../src/patterns/Toggletip/ToggletipPanel';

/** The line to the panel's code: `gate` holds it back (slow), `up: false` refuses it. */
const net = { up: true, requests: 0, gate: undefined as Promise<void> | undefined };

/** What the next import of the panel meets. Again in the middle of a test: the line changed. */
function line() {
  const { gate } = net;
  vi.doMock(PANEL, async () => {
    const real = await vi.importActual<typeof import('../../../src/patterns/Toggletip/ToggletipPanel')>(PANEL);
    await gate;
    return {
      get ToggletipPanel() {
        net.requests += 1;
        if (!net.up) throw Object.assign(new Error('Loading chunk 3 failed'), { name: 'ChunkLoadError' });
        return real.ToggletipPanel;
      },
    };
  });
}

/** Holds the line back until the returned function is called. */
function slow() {
  let open!: () => void;
  net.gate = new Promise((resolve) => (open = resolve));
  line();
  return async () => {
    open();
    await later(50);
  };
}

const LABEL = 'Nápověda k ovládání';
const TEXT = 'Šipky otáčejí modelem.';
const SECOND = 'Druhá nápověda';

/** A fresh page: nothing fetched yet. Returns the text of the catalogue's messages. */
async function view({ second = false } = {}) {
  vi.resetModules();
  const { Toggletip } = await import('../../../src/patterns/Toggletip/Toggletip');
  const { hasLoadFailed } = await import('../../../src/patterns/LazySection/lazyRetry');
  const { createI18n, I18nextProvider } = await import('@mish/i18n');
  const i18n = await createI18n({ language: 'cs' });
  function Host() {
    const [root, setRoot] = useState<HTMLDivElement | null>(null);
    return (
      <I18nextProvider i18n={i18n}>
        <div ref={setRoot} data-testid="root">
          <Toggletip label={LABEL} icon={<span aria-hidden="true">?</span>} portalContainer={root}>
            <p>{TEXT}</p>
          </Toggletip>
          <a href="#elsewhere">Jinam</a>
          {second ? (
            <Toggletip label={SECOND} icon={<span aria-hidden="true">?</span>} portalContainer={root}>
              <p>{TEXT}</p>
            </Toggletip>
          ) : null}
          <p data-testid="outside">Text vedle</p>
        </div>
      </I18nextProvider>
    );
  }
  const rendered = render(<Host />);
  return Object.assign((key: string) => i18n.t(`common:${key}`), { ...rendered, hasLoadFailed });
}

const trigger = () => screen.getByRole('button', { name: LABEL });
const panel = () => screen.queryByText(TEXT, { selector: '[data-toggletip-panel] *' });
const inRoot = (element: Element) => screen.getByTestId('root').contains(element);
const later = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

const link = () => screen.getByRole('link', { name: 'Jinam' });
const retryIn = (t: (key: string) => string) => screen.queryByRole('button', { name: t('lazyFailed.retry') });
/** A press as Safari makes it: the button takes no focus. */
const pressWithoutFocus = () => fireEvent.click(trigger());

afterEach(cleanup);
beforeEach(() => {
  net.up = true;
  net.requests = 0;
  net.gate = undefined;
  line();
});

describe('#609 the panel of a toggletip comes when it is first asked for', () => {
  it('says that it loads only when that is slow, then opens; the focus stays on "?"', async () => {
    const arrive = slow();
    const t = await view();

    await userEvent.click(trigger());

    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(trigger().getAttribute('aria-controls')).toBeNull();
    expect(screen.queryByText(t('lazyLoading'))).toBeNull();
    await later(600);
    expect(inRoot(screen.getByText(t('lazyLoading')))).toBe(true);
    await arrive();
    await waitFor(() => expect(panel()).not.toBeNull());
    expect(screen.queryByText(t('lazyLoading'))).toBeNull();
    expect(document.querySelector('[data-mish-dialog]')).toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(trigger().getAttribute('aria-controls')).toBeTruthy();
    expect(document.activeElement).toBe(trigger());
  });

  it('is not fetched with the page', async () => {
    await view();
    await later(50);
    expect(net.requests).toBe(0);
  });

  it.each([
    ['hover', () => fireEvent.pointerEnter(trigger().parentElement!, { pointerType: 'mouse' })],
    ['a touch', () => fireEvent.pointerDown(trigger(), { pointerType: 'touch' })],
    ['keyboard focus', () => userEvent.tab()],
  ])('is fetched ahead on %s of "?"', async (_, use) => {
    await view();
    await use();
    await waitFor(() => expect(net.requests).toBe(1));
  });

  it('after the hover fetched it, a press opens it at once', async () => {
    await view();
    fireEvent.pointerEnter(trigger().parentElement!, { pointerType: 'mouse' });
    await waitFor(() => expect(panel()).not.toBeNull());
    fireEvent.pointerLeave(trigger().parentElement!, { pointerType: 'mouse' });
    await waitFor(() => expect(panel()).toBeNull());
    fireEvent.click(trigger());
    expect(panel()).not.toBeNull();
  });

  it('that does not arrive: a message with a retry beside "?" (also in fullscreen), which then opens it', async () => {
    net.up = false;
    const t = await view();

    await userEvent.click(trigger());

    const retry = await screen.findByRole('button', { name: t('lazyFailed.retry') });
    expect(inRoot(retry)).toBe(true);
    expect(document.activeElement).toBe(retry);
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    net.up = true;
    await userEvent.click(retry);
    await waitFor(() => expect(panel()).not.toBeNull());
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(trigger());
    expect(screen.queryByRole('button', { name: t('lazyFailed.retry') })).toBeNull();
  });

  it('the message can be closed, by its button or Escape; the next press asks again', async () => {
    net.up = false;
    const t = await view();
    await userEvent.click(trigger());
    await userEvent.click(await screen.findByRole('button', { name: t('lazyFailed.close') }));
    expect(screen.queryByRole('button', { name: t('lazyFailed.retry') })).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('false');

    await userEvent.click(trigger());
    await screen.findByRole('button', { name: t('lazyFailed.retry') });
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: t('lazyFailed.retry') })).toBeNull();
  });

  it('a hover or a focus that brings nothing stays quiet', async () => {
    net.up = false;
    const t = await view();
    await userEvent.tab();
    await waitFor(() => expect(trigger().getAttribute('aria-expanded')).toBe('false'));
    fireEvent.pointerEnter(trigger().parentElement!, { pointerType: 'mouse' });
    await later(50);
    expect(net.requests).toBeGreaterThan(0);
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: t('lazyFailed.retry') })).toBeNull();
  });

  it('the failed hover is noted, so that the page asks for shared code again', async () => {
    net.up = false;
    const t = await view();
    fireEvent.pointerEnter(trigger().parentElement!, { pointerType: 'mouse' });
    await waitFor(() => expect(t.hasLoadFailed()).toBe(true));
  });

  const leave = {
    'a press outside': () => userEvent.click(screen.getByTestId('outside')),
    'Tab to a link': () => userEvent.tab(),
    Escape: () => userEvent.keyboard('{Escape}'),
    'a second press': () => userEvent.click(trigger()),
    'the focus on a link, "?" never focused': async () => {
      act(() => link().focus());
    },
  };

  it.each(Object.entries(leave))('left by %s while waiting: nothing opens when it arrives', async (how, go) => {
    const arrive = slow();
    const t = await view();
    if (how.startsWith('the focus')) pressWithoutFocus();
    else await userEvent.click(trigger());
    await later(600);
    expect(screen.queryByText(t('lazyLoading'))).not.toBeNull();

    await go();

    expect(screen.queryByText(t('lazyLoading'))).toBeNull();
    expect(document.querySelector('[data-mish-dialog]')).toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    await arrive();
    expect(panel()).toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
  });

  it.each(Object.entries(leave))(
    'left by %s while waiting: no message when it fails, the focus stays, the next press asks again',
    async (how, go) => {
      const arrive = slow();
      net.up = false;
      const t = await view();
      if (how.startsWith('the focus')) pressWithoutFocus();
      else await userEvent.click(trigger());
      await go();
      const there = document.activeElement;

      await arrive();

      expect(retryIn(t)).toBeNull();
      expect(document.activeElement).toBe(there);
      net.up = true;
      await userEvent.click(trigger());
      await waitFor(() => expect(panel()).not.toBeNull());
      expect(retryIn(t)).toBeNull();
    },
  );

  it('a failed hover is forgotten: a later slow press that was left opens nothing', async () => {
    net.up = false;
    await view();
    fireEvent.pointerEnter(trigger().parentElement!, { pointerType: 'mouse' });
    await later(50);
    fireEvent.pointerLeave(trigger().parentElement!, { pointerType: 'mouse' });
    await later(300);
    net.up = true;
    const arrive = slow();
    await userEvent.click(trigger());
    await userEvent.click(screen.getByTestId('outside'));
    act(() => link().focus());

    await arrive();

    expect(panel()).toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(link());
  });

  it('the message goes when the focus leaves it for something else', async () => {
    net.up = false;
    const t = await view();
    await userEvent.click(trigger());
    await screen.findByRole('button', { name: t('lazyFailed.retry') });
    act(() => link().focus());
    expect(retryIn(t)).toBeNull();
    expect(document.activeElement).toBe(link());
  });

  it('removed while waiting: nothing is left behind, nothing comes later', async () => {
    const errors = vi.spyOn(console, 'error');
    const arrive = slow();
    const t = await view();
    await userEvent.click(trigger());
    await later(600);
    t.unmount();
    await arrive();
    expect(screen.queryByText(t('lazyLoading'))).toBeNull();
    expect(panel()).toBeNull();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('a second "?" pressed while the first one waits takes over', async () => {
    const arrive = slow();
    const t = await view({ second: true });
    const other = () => screen.getByRole('button', { name: SECOND });
    await userEvent.click(trigger());
    await userEvent.click(other());
    await later(600);
    expect(screen.queryAllByText(t('lazyLoading'))).toHaveLength(1);
    await arrive();
    await waitFor(() => expect(panel()).not.toBeNull());
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(other().getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelectorAll('[data-toggletip-panel]')).toHaveLength(1);
  });

  it('a second "?" pressed while the first one has failed leaves one message', async () => {
    net.up = false;
    const t = await view({ second: true });
    await userEvent.click(trigger());
    await screen.findByRole('button', { name: t('lazyFailed.retry') });
    await userEvent.click(screen.getByRole('button', { name: SECOND }));
    await later(50);
    expect(screen.queryAllByRole('button', { name: t('lazyFailed.retry') })).toHaveLength(1);
  });

  it.each(['arrives', 'is refused'])('a tap on a slow line that %s', async (outcome) => {
    const arrive = slow();
    net.up = outcome === 'arrives';
    const t = await view();
    const tap = () => userEvent.pointer({ keys: '[TouchA]', target: trigger() });
    await tap();
    await later(600);
    expect(screen.queryByText(t('lazyLoading'))).not.toBeNull();
    await arrive();
    if (outcome === 'arrives') await waitFor(() => expect(panel()).not.toBeNull());
    else await screen.findByRole('button', { name: t('lazyFailed.retry') });
    expect(trigger().getAttribute('aria-expanded')).toBe(String(outcome === 'arrives'));
    // A second tap takes it back.
    await tap();
    expect(panel()).toBeNull();
    expect(retryIn(t)).toBeNull();
  });

  it('a retry that brings nothing says so and keeps the keyboard on it', async () => {
    net.up = false;
    const t = await view();
    await userEvent.click(trigger());
    const retry = await screen.findByRole('button', { name: t('lazyFailed.retry') });
    expect(screen.queryByText(t('lazyFailed.text'))).toBeNull();

    await userEvent.click(retry);

    await screen.findByText(t('lazyFailed.text'));
    expect(document.activeElement).toBe(retryIn(t));
  });

  it('Tab past the message goes on from "?" and leaves it', async () => {
    net.up = false;
    const t = await view();
    await userEvent.click(trigger());
    await screen.findByRole('button', { name: t('lazyFailed.retry') });

    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('lazyFailed.close') }));
    await userEvent.tab();

    expect(retryIn(t)).toBeNull();
  });

  it('the waiting state is a status region from the press on, filled only once it takes long', async () => {
    const arrive = slow();
    const t = await view();
    await userEvent.click(trigger());
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('');
    await later(600);
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent).toBe(t('lazyLoading'));
    await arrive();
  });

  it('Shift+Tab past the first button of the message goes back to "?", not further', async () => {
    net.up = false;
    const t = await view();
    await userEvent.click(trigger());
    await screen.findByRole('button', { name: t('lazyFailed.retry') });

    await userEvent.tab({ shift: true });

    expect(document.activeElement).toBe(trigger());
    expect(retryIn(t)).not.toBeNull();
  });

  it('a press on a button of the message keeps the focus on it (Safari gives a clicked button none)', async () => {
    net.up = false;
    const t = await view();
    await userEvent.click(trigger());
    const retry = await screen.findByRole('button', { name: t('lazyFailed.retry') });
    const close = screen.getByRole('button', { name: t('lazyFailed.close') });

    for (const button of [close, retry]) {
      // Not left to the browser, whose Safari would take the focus to <body> and with it the message.
      expect(fireEvent.mouseDown(button)).toBe(false);
      expect(document.activeElement).toBe(button);
    }
  });

  it('the message of a "?" in an open dialog, rendered outside it, is not made inert by the dialog', async () => {
    net.up = false;
    vi.resetModules();
    const { Toggletip } = await import('../../../src/patterns/Toggletip/Toggletip');
    const { Dialog } = await import('../../../src/primitives/Dialog/Dialog');
    const { createI18n, I18nextProvider } = await import('@mish/i18n');
    const i18n = await createI18n({ language: 'cs' });
    render(
      <I18nextProvider i18n={i18n}>
        <Dialog isOpen onOpenChange={() => undefined} title="Dialog" closeLabel="Zavřít">
          <Toggletip label={LABEL} icon={<span aria-hidden="true">?</span>}>
            <p>{TEXT}</p>
          </Toggletip>
        </Dialog>
      </I18nextProvider>,
    );

    await userEvent.click(trigger());

    // By role: what is inert or hidden from assistive technology is not found.
    const retry = await screen.findByRole('button', { name: i18n.t('common:lazyFailed.retry') });
    await later(50);
    expect(retry.closest('[inert]')).toBeNull();
    expect(screen.getByRole('dialog').contains(retry)).toBe(false);
  });
});
