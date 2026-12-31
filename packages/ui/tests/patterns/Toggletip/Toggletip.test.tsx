import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations, danglingReferences } from '../../a11y';
import { loadToggletipPanel, Toggletip } from '../../../src/patterns/Toggletip/Toggletip';

// #452: a "?" button whose small panel of help text opens on a click or tap, on hover and on keyboard focus, and
// closes on Escape, a click outside and when the focus leaves – the focus never gets lost on the way.

const LABEL = 'Nápověda k ovládání';
const TEXT = 'Šipky otáčejí modelem.';

/** The toggletip between two other buttons, rendered into its own container (a fullscreen root in the viewer). */
function Host({ describedBy }: { describedBy?: string }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setRoot} data-testid="root">
      <button type="button">Před</button>
      <Toggletip
        label={LABEL}
        icon={<span aria-hidden="true">?</span>}
        portalContainer={root}
        {...(describedBy ? { 'aria-describedby': describedBy } : {})}
      >
        <p>{TEXT}</p>
      </Toggletip>
      <button type="button">Za</button>
      <p data-testid="outside">Text vedle</p>
      <p id="desc" hidden>
        {TEXT}
      </p>
    </div>
  );
}

const trigger = () => screen.getByRole('button', { name: LABEL });
const panel = () => screen.queryByText(TEXT, { selector: '[data-toggletip-panel] *' });

// The panel's code is there, as after the first opening (its loading: Toggletip.load.test.tsx).
beforeAll(async () => {
  await loadToggletipPanel();
});

describe('#452 Toggletip', () => {
  it('is a button named by its label, collapsed until used, the panel not rendered', () => {
    render(<Host />);
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(trigger().hasAttribute('aria-controls')).toBe(false);
    expect(panel()).toBeNull();
  });

  it('a click opens it (expanded, controls the panel), a second click closes it; the focus stays on the button', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.click(trigger());
    expect(panel()).not.toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    const id = trigger().getAttribute('aria-controls')!;
    expect(document.getElementById(id)?.textContent).toBe(TEXT);
    expect(document.activeElement).toBe(trigger());
    await user.click(trigger());
    expect(panel()).toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
  });

  it('renders the panel inside the given container (the fullscreen root), not in <body>', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.click(trigger());
    expect(screen.getByTestId('root').contains(panel())).toBe(true);
  });

  it('opens on hover and closes when the pointer leaves, but stays while the pointer is on the panel', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.hover(trigger());
    expect(panel()).not.toBeNull();
    // On to the panel (WCAG 1.4.13: the content can be hovered).
    await user.hover(panel()!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(panel()).not.toBeNull();
    await user.unhover(panel()!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(panel()).toBeNull();
  });

  it('a click while it is open from hover keeps it open (pinned) after the pointer leaves', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.hover(trigger());
    await user.click(trigger());
    await user.unhover(trigger());
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(panel()).not.toBeNull();
  });

  it('a touch opens it without a hover and a second touch closes it', () => {
    render(<Host />);
    const button = trigger();
    // A tap: the pointer events of a touch (no hover follows from them), then the press.
    fireEvent.pointerEnter(button, { pointerType: 'touch' });
    fireEvent.pointerDown(button, { pointerType: 'touch', pointerId: 1, button: 0 });
    fireEvent.pointerUp(button, { pointerType: 'touch', pointerId: 1, button: 0 });
    fireEvent.click(button, { detail: 1 });
    expect(panel()).not.toBeNull();
    fireEvent.pointerDown(button, { pointerType: 'touch', pointerId: 2, button: 0 });
    fireEvent.pointerUp(button, { pointerType: 'touch', pointerId: 2, button: 0 });
    fireEvent.click(button, { detail: 1 });
    expect(panel()).toBeNull();
  });

  it('opens on keyboard focus, Escape closes it with the focus kept on the button, Tab away closes it', async () => {
    const user = userEvent.setup();
    render(<Host />);
    screen.getByRole('button', { name: 'Před' }).focus();
    await user.tab();
    expect(document.activeElement).toBe(trigger());
    expect(panel()).not.toBeNull();

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      document.activeElement!.dispatchEvent(escape);
    });
    expect(panel()).toBeNull();
    // Consumed, so the viewer's fullscreen fallback does not also close on it.
    expect(escape.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(trigger());

    // Enter opens it again; Tab moves on and closes it.
    await user.keyboard('{Enter}');
    expect(panel()).not.toBeNull();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Za' }));
    expect(panel()).toBeNull();
  });

  it('a click outside closes it', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.click(trigger());
    expect(panel()).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Před' }));
    expect(panel()).toBeNull();
  });

  it('a click into the panel keeps it open; Escape there closes it and returns the focus to the button', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.click(trigger());
    await user.click(panel()!);
    expect(panel()).not.toBeNull();
    expect(document.activeElement?.closest('[data-toggletip-panel]')).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('passes aria-describedby to the button; no axe violation and no dangling reference, open or closed', async () => {
    const user = userEvent.setup();
    render(<Host describedBy="desc" />);
    expect(trigger().getAttribute('aria-describedby')).toBe('desc');
    expect(await axeViolations()).toEqual([]);
    await user.click(trigger());
    expect(panel()).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
    expect(danglingReferences()).toEqual([]);
  });
});

describe('#452 round 2: hover gap, outside click, Tab out, a panel that scrolls', () => {
  afterEach(() => vi.restoreAllMocks());

  it('the pointer may cross the gap from "?" to the panel without the panel closing (WCAG 1.4.13)', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.hover(trigger());
    expect(panel()).not.toBeNull();
    // Off the button, over the gap (the page) for a moment, then onto the panel.
    await user.unhover(trigger());
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(panel()).not.toBeNull();
    await user.hover(panel()!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(panel()).not.toBeNull();
  });

  it('a press outside on something that takes no focus closes it, also with the focus inside the panel', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.click(trigger());
    await user.click(panel()!);
    expect(document.activeElement?.closest('[data-toggletip-panel]')).not.toBeNull();
    await user.click(screen.getByTestId('outside'));
    expect(panel()).toBeNull();
  });

  it('Tab out of a focused panel closes it and goes on after "?"; Shift+Tab goes back to "?"', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.click(trigger());
    await user.click(panel()!);
    await user.tab();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Za' }));

    await user.click(trigger());
    await user.click(panel()!);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(trigger());
  });

  it('a panel too low for its text scrolls and is reachable: a named, focusable region that Tab from "?" enters', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    const user = userEvent.setup();
    render(<Host />);
    screen.getByRole('button', { name: 'Před' }).focus();
    await user.tab();
    expect(document.activeElement).toBe(trigger());
    const region = await screen.findByRole('region', { name: LABEL });
    expect(region.getAttribute('tabindex')).toBe('0');
    expect(region.hasAttribute('data-toggletip-panel')).toBe(true);
    await user.tab();
    expect(document.activeElement).toBe(region);
    expect(panel()).not.toBeNull();
    expect(await axeViolations()).toEqual([]);
    // And out again: on to the control after "?", the panel closed.
    await user.tab();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Za' }));
  });

  it('Option+Tab (Safari) goes out of a scrolling panel to the control after "?", as Tab does', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    const user = userEvent.setup();
    render(<Host />);
    await user.click(trigger());
    const region = await screen.findByRole('region', { name: LABEL });
    region.focus();
    fireEvent.keyDown(region, { key: 'Tab', altKey: true });
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Za' }));
  });

  it('a panel that fits is no tab stop and no region: Tab from "?" goes on and closes it', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.click(trigger());
    expect(screen.queryByRole('region')).toBeNull();
    expect(document.querySelector('[data-toggletip-panel]')!.getAttribute('tabindex')).toBe('-1');
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Za' }));
    expect(panel()).toBeNull();
  });

  it('positions against `anchorRef` when given (the viewer anchors to its whole control group on a phone)', async () => {
    function Anchored() {
      const [group, setGroup] = useState<HTMLDivElement | null>(null);
      return (
        <div ref={setGroup} data-testid="group">
          <Toggletip label={LABEL} icon={<span aria-hidden="true">?</span>} anchorRef={{ current: group }}>
            <p>{TEXT}</p>
          </Toggletip>
        </div>
      );
    }
    const user = userEvent.setup();
    render(<Anchored />);
    await user.click(trigger());
    expect(panel()).not.toBeNull();
  });
});

describe('#452 round 3: Tab out of a scrolling panel never loops, and skips hidden controls', () => {
  afterEach(() => vi.restoreAllMocks());
  const scrolling = () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
  };

  it('nothing after "?" (the last control, e.g. an inert fullscreen fallback): Tab from the panel closes it on "?", the next Tab leaves', async () => {
    scrolling();
    const user = userEvent.setup();
    render(
      <>
        <button type="button">Před</button>
        <Toggletip label={LABEL} icon={<span aria-hidden="true">?</span>}>
          <p>{TEXT}</p>
        </Toggletip>
      </>,
    );
    screen.getByRole('button', { name: 'Před' }).focus();
    await user.tab();
    const region = await screen.findByRole('region', { name: LABEL });
    await user.tab();
    expect(document.activeElement).toBe(region);
    await user.tab();
    // Closed, the focus on "?" – not re-opened by that focus, so the next Tab is the browser's own.
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    await user.tab();
    expect(document.activeElement).not.toBe(trigger());
    expect(panel()).toBeNull();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('skips a control hidden by CSS after "?" and goes on to the next visible one', async () => {
    scrolling();
    const user = userEvent.setup();
    render(
      <>
        <Toggletip label={LABEL} icon={<span aria-hidden="true">?</span>}>
          <p>{TEXT}</p>
        </Toggletip>
        <button type="button" style={{ display: 'none' }}>
          Skrytý
        </button>
        <div style={{ display: 'none' }}>
          <button type="button">Ve skrytém</button>
        </div>
        <button type="button" style={{ visibility: 'hidden' }}>
          Neviditelný
        </button>
        <button type="button">Za</button>
      </>,
    );
    await user.click(trigger());
    await user.tab();
    expect(document.activeElement?.getAttribute('role')).toBe('region');
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Za' }));
    expect(panel()).toBeNull();
  });

  it('when the next control does not take the focus, the focus falls back to "?" (closed), never to <body>', async () => {
    scrolling();
    const user = userEvent.setup();
    render(<Host />);
    const after = screen.getByRole('button', { name: 'Za' });
    after.focus = () => undefined;
    await user.click(trigger());
    await user.tab();
    expect(document.activeElement?.getAttribute('role')).toBe('region');
    await user.tab();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
  });
});

describe('#452 QA D1: a scroll never closes the help (WCAG 1.4.13: it stays until dismissed)', () => {
  it.each([
    ['the window', () => window],
    ['the document', () => document],
    ['an ancestor of "?"', () => screen.getByTestId('root')],
  ])('opened by a click, a scroll of %s leaves it open', async (_name, target) => {
    const user = userEvent.setup();
    render(<Host />);
    await user.click(trigger());
    expect(panel()).not.toBeNull();
    act(() => {
      target().dispatchEvent(new Event('scroll'));
    });
    expect(panel()).not.toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
  });

  it('opened by keyboard focus (the browser scrolls "?" into view right then), a scroll leaves it open', async () => {
    const user = userEvent.setup();
    render(<Host />);
    screen.getByRole('button', { name: 'Před' }).focus();
    await user.tab();
    expect(panel()).not.toBeNull();
    act(() => {
      screen.getByTestId('root').dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('scroll'));
    });
    expect(panel()).not.toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('the focus leaving the panel for something outside (not by Tab) still closes it', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.click(trigger());
    await user.click(panel()!);
    expect(document.activeElement?.hasAttribute('data-toggletip-panel')).toBe(true);
    act(() => screen.getByRole('button', { name: 'Za' }).focus());
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Za' }));
  });
});
