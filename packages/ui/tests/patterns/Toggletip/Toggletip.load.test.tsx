// #609: the panel's code (React Aria's popover) is not on the page until "?" is first used.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const net = vi.hoisted(() => ({ up: true, requests: 0, gate: undefined as Promise<void> | undefined }));
vi.mock('../../../src/patterns/Toggletip/ToggletipPanel', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/patterns/Toggletip/ToggletipPanel')>();
  await net.gate;
  return {
    get ToggletipPanel() {
      net.requests += 1;
      if (!net.up) throw Object.assign(new Error('Loading chunk 3 failed'), { name: 'ChunkLoadError' });
      return real.ToggletipPanel;
    },
  };
});

const LABEL = 'Nápověda k ovládání';
const TEXT = 'Šipky otáčejí modelem.';

/** A fresh page: nothing fetched yet. Returns the text of the catalogue's messages. */
async function view() {
  vi.resetModules();
  const { Toggletip } = await import('../../../src/patterns/Toggletip/Toggletip');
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
          <button type="button">Za</button>
        </div>
      </I18nextProvider>
    );
  }
  render(<Host />);
  return (key: string) => i18n.t(`common:${key}`);
}

const trigger = () => screen.getByRole('button', { name: LABEL });
const panel = () => screen.queryByText(TEXT, { selector: '[data-toggletip-panel] *' });
const inRoot = (element: Element) => screen.getByTestId('root').contains(element);
const later = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

beforeEach(() => {
  net.up = true;
  net.requests = 0;
});

describe('#609 the panel of a toggletip comes when it is first asked for', () => {
  // First in the file: only the first import of the panel can be held back.
  it('says that it loads only when that is slow, then opens; the focus stays on "?"', async () => {
    let arrive!: () => void;
    net.gate = new Promise((resolve) => (arrive = resolve));
    const t = await view();

    await userEvent.click(trigger());

    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(trigger().getAttribute('aria-controls')).toBeNull();
    expect(screen.queryByText(t('lazyLoading'))).toBeNull();
    await later(600);
    expect(inRoot(screen.getByText(t('lazyLoading')))).toBe(true);
    arrive();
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
});
