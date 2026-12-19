import { readFileSync } from 'node:fs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, danglingReferences } from '../../test/a11y';
import { Tour, type TourEndReason, type TourProps, type TourStep } from './Tour';

const labels: TourProps['labels'] = {
  next: 'Další',
  back: 'Zpět',
  finish: 'Dokončit',
  close: 'Ukončit prohlídku',
  tryIt: 'Zkusit',
  loading: 'Načítám další krok…',
  progress: (current, total) => `Krok ${current} z ${total}`,
};

const steps: TourStep[] = [
  { id: 'welcome', title: 'Vítejte', body: 'Krátká prohlídka systému.' },
  { id: 'nav', target: 'nav', title: 'Navigace', body: 'Hlavní navigace.' },
  { id: 'models', target: 'models-create', title: 'Modely', body: 'Nahrajte model.', tryHref: '/models/new' },
];

/** The page around the tour: the opener button, the targets and a way to end the tour as the shell does. */
function Harness({
  tourSteps = steps,
  targets = ['nav', 'models-create'],
  onEnd = () => undefined,
  ...props
}: Partial<TourProps> & { tourSteps?: TourStep[]; targets?: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Prohlídka systému
      </button>
      {targets.map((name) => (
        <div key={name} data-tour={name}>
          {name}
        </div>
      ))}
      {open ? (
        <Tour
          steps={tourSteps}
          labels={labels}
          targetTimeoutMs={50}
          {...props}
          onEnd={(reason) => {
            onEnd(reason);
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}

const dialog = () => screen.getByRole('dialog');
const heading = (name: string) => screen.findByRole('heading', { name });

async function start(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Prohlídka systému' }));
  await heading('Vítejte');
}

let scrollIntoView: ReturnType<typeof vi.fn>;

beforeEach(() => {
  scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView as unknown as Element['scrollIntoView'];
});

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  vi.unstubAllGlobals();
});

describe('Tour (#456)', () => {
  it('shows each step as a non-modal dialog named by its heading and described by its text, with the focus in it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await start(user);
    expect(dialog()).toHaveProperty('ariaModal', null);
    expect(dialog().getAttribute('aria-modal')).toBeNull();
    expect(dialog()).toBe(screen.getByRole('dialog', { name: 'Vítejte' }));
    // The progress is part of the description, so a screen reader announces it with every step (#474).
    const described = (dialog().getAttribute('aria-describedby') ?? '').split(' ');
    expect(described.map((id) => document.getElementById(id)?.textContent)).toEqual([
      'Krok 1 z 3',
      'Krátká prohlídka systému.',
    ]);
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(screen.getByText('Krok 1 z 3')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    expect(danglingReferences()).toEqual([]);
  });

  it('Další and Zpět move between the steps; the last step finishes the tour', async () => {
    const user = userEvent.setup();
    const onEnd = vi.fn<(reason: TourEndReason) => void>();
    render(<Harness onEnd={onEnd} />);
    await start(user);
    expect(screen.queryByRole('button', { name: 'Zpět' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Navigace');
    expect(screen.getByText('Krok 2 z 3')).toBeTruthy();
    // Every new step takes the focus, so a screen reader announces it.
    expect(document.activeElement).toBe(dialog());
    await user.click(screen.getByRole('button', { name: 'Zpět' }));
    await heading('Vítejte');
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await user.click(await screen.findByRole('button', { name: 'Další' }));
    await heading('Modely');
    expect(screen.queryByRole('button', { name: 'Další' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Dokončit' }));
    expect(onEnd).toHaveBeenCalledWith('finished');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('highlights the target of the current step only (data-tour-active) and removes the mark at the end', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await start(user);
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Navigace');
    const nav = document.querySelector('[data-tour="nav"]')!;
    expect(nav.hasAttribute('data-tour-active')).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Modely');
    expect(nav.hasAttribute('data-tour-active')).toBe(false);
    expect(document.querySelector('[data-tour="models-create"]')!.hasAttribute('data-tour-active')).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Ukončit prohlídku' }));
    expect(document.querySelectorAll('[data-tour-active]')).toHaveLength(0);
  });

  it('calls onStep (the shell navigates there) before it looks for the step’s target', async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    function Late() {
      const [shown, setShown] = useState<string[]>([]);
      return (
        <>
          {shown.map((name) => (
            <div key={name} data-tour={name} />
          ))}
          <Harness
            targets={[]}
            targetTimeoutMs={1000}
            onStep={async (step) => {
              seen.push(step.id);
              await Promise.resolve();
              if (step.target) setShown([step.target]);
            }}
          />
        </>
      );
    }
    render(<Late />);
    await start(user);
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Navigace');
    expect(seen).toEqual(['welcome', 'nav']);
  });

  it('skips a step whose target is missing, forwards and backwards, and never gets stuck', async () => {
    const user = userEvent.setup();
    const onEnd = vi.fn();
    render(
      <Harness
        targets={['models-create']}
        onEnd={onEnd}
        tourSteps={[...steps, { id: 'gone', target: 'nowhere', title: 'Nic', body: 'Není.' }]}
      />,
    );
    await start(user);
    await user.click(screen.getByRole('button', { name: 'Další' }));
    // "nav" is missing: straight to the models step, counted without the skipped one (#474).
    await heading('Modely');
    expect(screen.getByText('Krok 2 z 3')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Zpět' }));
    await heading('Vítejte');
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Modely');
    // The last step's target is missing too: Další ends the tour as finished instead of waiting on a step that never comes.
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await waitFor(() => expect(onEnd).toHaveBeenCalledWith('finished'));
  });

  it('Zpět over two missing targets in a row lands on the step before them (the direction is kept while skipping)', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        targets={['first', 'last']}
        tourSteps={[
          { id: 'a', target: 'first', title: 'První', body: '1' },
          { id: 'b', target: 'missing-one', title: 'Chybí 1', body: '2' },
          { id: 'c', target: 'missing-two', title: 'Chybí 2', body: '3' },
          { id: 'd', target: 'last', title: 'Poslední', body: '4' },
        ]}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Prohlídka systému' }));
    await heading('První');
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Poslední');
    await user.click(screen.getByRole('button', { name: 'Zpět' }));
    await heading('První');
    expect(screen.getByText('Krok 1 z 2')).toBeTruthy();
  });

  describe('the progress counts only the steps that are shown (#474)', () => {
    const progress = () => dialog().querySelector('p')?.textContent;
    const five: TourStep[] = [
      { id: 'welcome', title: 'Vítejte', body: '0' },
      { id: 'a', target: 'missing-a', title: 'Chybí A', body: '1' },
      { id: 'b', target: 'b', title: 'Béčko', body: '2' },
      { id: 'c', target: 'missing-c', title: 'Chybí C', body: '3' },
      { id: 'd', target: 'd', title: 'Déčko', body: '4' },
    ];

    it('forwards and backwards over skipped steps: no gaps in "Krok X z Y" and the total never counts them', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      render(<Harness targets={['b', 'd']} tourSteps={five} onEnd={onEnd} />);
      await start(user);
      expect(progress()).toBe('Krok 1 z 5');
      await user.click(screen.getByRole('button', { name: 'Další' }));
      await heading('Béčko');
      expect(progress()).toBe('Krok 2 z 4');
      await user.click(screen.getByRole('button', { name: 'Další' }));
      await heading('Déčko');
      expect(progress()).toBe('Krok 3 z 3');
      // The last step shown: Dokončit, as the counter says.
      expect(screen.queryByRole('button', { name: 'Další' })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Zpět' }));
      await heading('Béčko');
      expect(progress()).toBe('Krok 2 z 3');
      await user.click(screen.getByRole('button', { name: 'Zpět' }));
      await heading('Vítejte');
      expect(progress()).toBe('Krok 1 z 3');
      await user.click(screen.getByRole('button', { name: 'Další' }));
      await heading('Béčko');
      expect(progress()).toBe('Krok 2 z 3');
      await user.click(screen.getByRole('button', { name: 'Další' }));
      await heading('Déčko');
      expect(progress()).toBe('Krok 3 z 3');
      await user.click(screen.getByRole('button', { name: 'Dokončit' }));
      expect(onEnd).toHaveBeenCalledWith('finished');
    });

    it('a target hidden on the page when the tour starts (the collapsed phone menu) is left out of the total from step 1', async () => {
      const user = userEvent.setup();
      (Element.prototype as Element & { checkVisibility?: () => boolean }).checkVisibility = function (this: Element) {
        return this.getAttribute('data-tour') !== 'nav';
      };
      try {
        render(<Harness />);
        await start(user);
        expect(progress()).toBe('Krok 1 z 2');
        await user.click(screen.getByRole('button', { name: 'Další' }));
        await heading('Modely');
        expect(progress()).toBe('Krok 2 z 2');
        expect(screen.getByRole('button', { name: 'Dokončit' })).toBeTruthy();
        await user.click(screen.getByRole('button', { name: 'Zpět' }));
        await heading('Vítejte');
        expect(progress()).toBe('Krok 1 z 2');
      } finally {
        Reflect.deleteProperty(Element.prototype, 'checkVisibility');
      }
    });

    it('a step left out that turns out to be shown after all (the menu was opened) is counted again', async () => {
      const user = userEvent.setup();
      let navHidden = true;
      (Element.prototype as Element & { checkVisibility?: () => boolean }).checkVisibility = function (this: Element) {
        return !(navHidden && this.getAttribute('data-tour') === 'nav');
      };
      try {
        render(<Harness />);
        await start(user);
        expect(progress()).toBe('Krok 1 z 2');
        navHidden = false;
        await user.click(screen.getByRole('button', { name: 'Další' }));
        await heading('Navigace');
        expect(progress()).toBe('Krok 2 z 3');
      } finally {
        Reflect.deleteProperty(Element.prototype, 'checkVisibility');
      }
    });

    it('the last step hidden at the start: the step before it is "Krok 2 z 2" with Dokončit, which finishes the tour', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      (Element.prototype as Element & { checkVisibility?: () => boolean }).checkVisibility = function (this: Element) {
        return this.getAttribute('data-tour') !== 'nav';
      };
      try {
        render(
          <Harness
            targets={['b', 'nav']}
            onEnd={onEnd}
            tourSteps={[five[0]!, five[2]!, { id: 'nav', target: 'nav', title: 'Navigace', body: 'Skrytá.' }]}
          />,
        );
        await start(user);
        expect(progress()).toBe('Krok 1 z 2');
        await user.click(screen.getByRole('button', { name: 'Další' }));
        await heading('Béčko');
        expect(progress()).toBe('Krok 2 z 2');
        // Dokončit comes from X = Y, not from the last index: the hidden last step is never waited for. (Should its
        // target show later, Dokončit has already ended the tour: a step left out at the start stays left out at
        // the end.)
        expect(screen.queryByRole('button', { name: 'Další' })).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Dokončit' }));
        expect(onEnd).toHaveBeenCalledWith('finished');
      } finally {
        Reflect.deleteProperty(Element.prototype, 'checkVisibility');
      }
    });

    it('Zpět is not offered on the first step shown, even when steps before it were skipped', async () => {
      const user = userEvent.setup();
      render(
        <Harness
          targets={['b']}
          tourSteps={[{ id: 'a', target: 'missing-a', title: 'Chybí A', body: '1' }, five[2]!]}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Prohlídka systému' }));
      await heading('Béčko');
      expect(progress()).toBe('Krok 1 z 1');
      expect(screen.queryByRole('button', { name: 'Zpět' })).toBeNull();
    });
  });

  it('a target too tall for the bubble beside it (a long list) is scrolled to its start, not centred (#474)', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    vi.spyOn(document.querySelector('[data-tour="nav"]')!, 'getBoundingClientRect').mockImplementation(
      () => ({ top: 0, left: 0, bottom: 1500, right: 600, width: 600, height: 1500, x: 0, y: 0 }) as DOMRect,
    );
    await start(user);
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Navigace');
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'start', inline: 'nearest', behavior: 'smooth' });
  });

  describe('a target that leaves the page while its step is shown', () => {
    /** A page whose `nav` target the test removes and brings back; the tour starts on that step. */
    function Page({ onEnd }: { onEnd: (reason: TourEndReason) => void }) {
      const [version, setVersion] = useState(0);
      const [here, setHere] = useState(true);
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setHere(false)}>
            Pryč
          </button>
          <button type="button" onClick={() => setVersion((v) => v + 1)}>
            Překreslit
          </button>
          <button
            type="button"
            onClick={() => {
              setVersion((v) => v + 1);
              setHere(true);
            }}
          >
            Zpátky
          </button>
          {here ? (
            <div key={version} data-tour="nav" data-version={version}>
              nav
            </div>
          ) : null}
          {open ? (
            <Tour
              steps={[steps[1]!, steps[0]!]}
              labels={labels}
              detachGraceMs={300}
              onEnd={(reason) => {
                onEnd(reason);
                setOpen(false);
              }}
            />
          ) : null}
        </>
      );
    }
    const active = () => document.querySelector('[data-tour-active]')?.getAttribute('data-version');
    afterEach(() => window.history.replaceState(null, '', '/'));

    it('back within the grace period on the same page (a remount through a loading state): the step follows it', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      render(<Page onEnd={onEnd} />);
      await heading('Navigace');
      await waitFor(() => expect(active()).toBe('0'));
      await user.click(screen.getByRole('button', { name: 'Pryč' }));
      await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
      await user.click(screen.getByRole('button', { name: 'Zpátky' }));
      await waitFor(() => expect(active()).toBe('1'));
      await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
      expect(onEnd).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Navigace' })).toBeTruthy();
    });

    it('a step change during the grace period cancels the wait: the stale wait never ends the next step', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      render(<Page onEnd={onEnd} />);
      await heading('Navigace');
      await user.click(screen.getByRole('button', { name: 'Pryč' }));
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      await user.click(screen.getByRole('button', { name: 'Další' }));
      await heading('Vítejte');
      await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
      expect(onEnd).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Vítejte' })).toBeTruthy();
    });

    it('gone for good: the tour ends after the grace period, not at once', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      render(<Page onEnd={onEnd} />);
      await heading('Navigace');
      await user.click(screen.getByRole('button', { name: 'Pryč' }));
      await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
      expect(onEnd).not.toHaveBeenCalled();
      await waitFor(() => expect(onEnd).toHaveBeenCalledWith('closed'));
    });

    it('the user went to another page: the tour ends at once, even when that page has a target of the same name', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      render(<Page onEnd={onEnd} />);
      await heading('Navigace');
      await waitFor(() => expect(active()).toBe('0'));
      // The other page renders its own `nav` in the same commit the old one goes (the listings' search on every listing).
      act(() => window.history.pushState(null, '', '/elsewhere'));
      await user.click(screen.getByRole('button', { name: 'Překreslit' }));
      // At once, without the grace period of a remount on the same page.
      await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
      expect(onEnd).toHaveBeenCalledWith('closed');
      expect(document.querySelector('[data-version="1"]')?.hasAttribute('data-tour-active')).toBe(false);
    });

    it('the user went to another page without the target: the tour ends at once, not after the grace period', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      render(<Page onEnd={onEnd} />);
      await heading('Navigace');
      act(() => window.history.pushState(null, '', '/elsewhere'));
      await user.click(screen.getByRole('button', { name: 'Pryč' }));
      await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
      expect(onEnd).toHaveBeenCalledWith('closed');
    });
  });

  it('skips a target that is in the page but hidden (a narrow layout) without waiting for the timeout', async () => {
    const user = userEvent.setup();
    const visible = vi.fn(function (this: Element) {
      return this.getAttribute('data-tour') !== 'nav';
    });
    (Element.prototype as Element & { checkVisibility?: () => boolean }).checkVisibility = visible;
    try {
      render(<Harness targetTimeoutMs={60_000} />);
      await start(user);
      await user.click(screen.getByRole('button', { name: 'Další' }));
      await heading('Modely');
    } finally {
      Reflect.deleteProperty(Element.prototype, 'checkVisibility');
    }
  });

  it('a step without a target (the welcome) is docked and shown without waiting', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await start(user);
    expect(dialog().closest('[data-placement]')?.getAttribute('data-placement')).toBe('docked');
  });

  describe('keyboard, pointer and scrolling', () => {
    it('Escape ends the tour and returns the focus to where it was before the tour', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      render(<Harness onEnd={onEnd} />);
      await start(user);
      await user.click(screen.getByRole('button', { name: 'Další' }));
      await heading('Navigace');
      await user.keyboard('{Escape}');
      expect(onEnd).toHaveBeenCalledWith('closed');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Prohlídka systému' }));
    });

    it('Escape also ends it while the focus is out on the page, but not an Escape a page control took for itself', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      render(<Harness onEnd={onEnd} />);
      await start(user);
      const field = document.createElement('input');
      field.addEventListener('keydown', (event) => event.preventDefault());
      document.body.append(field);
      field.focus();
      await user.keyboard('{Escape}');
      expect(onEnd).not.toHaveBeenCalled();
      field.remove();
      screen.getByRole('button', { name: 'Prohlídka systému' }).focus();
      await user.keyboard('{Escape}');
      expect(onEnd).toHaveBeenCalledWith('closed');
    });

    it('returns the focus to the fallback when the element focused before the tour is gone (another page)', async () => {
      const user = userEvent.setup();
      const fallback = document.createElement('button');
      document.body.append(fallback);
      function Gone() {
        const [opener, setOpener] = useState(true);
        return (
          <>
            {opener ? (
              <button type="button" onClick={() => setOpener(false)}>
                Odejít
              </button>
            ) : null}
            <Tour steps={steps} labels={labels} onEnd={() => undefined} returnFocus={() => fallback} />
          </>
        );
      }
      const { unmount } = render(<Gone />);
      await heading('Vítejte');
      await user.click(screen.getByRole('button', { name: 'Odejít' }));
      unmount();
      expect(document.activeElement).toBe(fallback);
      fallback.remove();
    });

    it('Tab moves within the bubble and may leave it (non-modal); the tour stays open', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      render(<Harness onEnd={onEnd} />);
      await start(user);
      await user.click(screen.getByRole('button', { name: 'Další' }));
      await heading('Navigace');
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Zpět' }));
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Další' }));
      await user.tab();
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ukončit prohlídku' }));
      await user.tab();
      expect(dialog().contains(document.activeElement)).toBe(false);
      expect(screen.getByRole('dialog', { name: 'Navigace' })).toBeTruthy();
      expect(onEnd).not.toHaveBeenCalled();
    });

    it('a press outside the bubble does not close it (the page stays usable)', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      render(<Harness onEnd={onEnd} />);
      await start(user);
      await user.click(document.querySelector('[data-tour="nav"]')!);
      fireEvent.pointerDown(document.body);
      expect(onEnd).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Vítejte' })).toBeTruthy();
    });

    it('scrolling the page or the stage does not close the bubble; it follows its target', async () => {
      const user = userEvent.setup();
      const onEnd = vi.fn();
      let top = 100;
      const rect = () => ({ top, left: 40, bottom: top + 30, right: 200, width: 160, height: 30, x: 40, y: top });
      const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
        callback(0);
        return 0;
      });
      render(<Harness onEnd={onEnd} />);
      vi.spyOn(document.querySelector('[data-tour="nav"]')!, 'getBoundingClientRect').mockImplementation(
        () => rect() as DOMRect,
      );
      await start(user);
      await user.click(screen.getByRole('button', { name: 'Další' }));
      await heading('Navigace');
      const bubble = dialog().closest<HTMLElement>('[data-placement]')!;
      expect(bubble.dataset['placement']).toBe('below');
      expect(bubble.style.top).toBe('142px');
      top = 300;
      act(() => {
        // A scroll inside the stage (or any scroll container) reaches the capture listener on the window.
        document.querySelector('[data-tour="nav"]')!.dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('scroll'));
      });
      expect(bubble.style.top).toBe('342px');
      expect(onEnd).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Navigace' })).toBeTruthy();
      frames.mockRestore();
    });
  });

  it('stops following its target when it ends: the scroll and resize listeners and the observer are gone', async () => {
    const user = userEvent.setup();
    const disconnect = vi.fn();
    const observe = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observe;
        disconnect = disconnect;
        unobserve = () => undefined;
      },
    );
    const added: [string, unknown][] = [];
    const removed: [string, unknown][] = [];
    const add = vi.spyOn(window, 'addEventListener').mockImplementation(function (this: Window, ...args) {
      added.push([args[0], args[1]]);
    });
    const remove = vi.spyOn(window, 'removeEventListener').mockImplementation(function (this: Window, ...args) {
      removed.push([args[0], args[1]]);
    });
    try {
      render(<Harness />);
      await start(user);
      await user.click(screen.getByRole('button', { name: 'Další' }));
      await heading('Navigace');
      expect(observe).toHaveBeenCalled();
      const scroll = added.filter(([type]) => type === 'scroll').map(([, listener]) => listener);
      const resize = added.filter(([type]) => type === 'resize').map(([, listener]) => listener);
      expect(scroll.length).toBeGreaterThan(0);
      await user.click(screen.getByRole('button', { name: 'Ukončit prohlídku' }));
      for (const listener of scroll) expect(removed).toContainEqual(['scroll', listener]);
      for (const listener of resize) expect(removed).toContainEqual(['resize', listener]);
      expect(disconnect).toHaveBeenCalled();
    } finally {
      add.mockRestore();
      remove.mockRestore();
    }
  });

  it('“Zkusit” is a link to the real page that ends the tour', async () => {
    const user = userEvent.setup();
    const onEnd = vi.fn();
    render(<Harness onEnd={onEnd} tourSteps={[steps[2]!]} />);
    await user.click(screen.getByRole('button', { name: 'Prohlídka systému' }));
    const link = await screen.findByRole('link', { name: 'Zkusit' });
    expect(link.getAttribute('href')).toBe('/models/new');
    link.addEventListener('click', (event) => event.preventDefault());
    await user.click(link);
    expect(onEnd).toHaveBeenCalledWith('try');
  });

  it('respects prefers-reduced-motion: the target is scrolled into view without smooth scrolling', async () => {
    const user = userEvent.setup();
    const matchMedia = (reduce: boolean) =>
      vi.fn((query: string) => ({ matches: reduce && query.includes('reduce'), media: query }));
    vi.stubGlobal('matchMedia', matchMedia(true));
    const { unmount } = render(<Harness />);
    await start(user);
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Navigace');
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'center', inline: 'nearest', behavior: 'auto' });
    unmount();
    vi.stubGlobal('matchMedia', matchMedia(false));
    render(<Harness />);
    await start(user);
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Navigace');
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  });

  it('at 320 px the bubble is docked to the bottom of the screen', async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
    render(<Harness />);
    await start(user);
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Navigace');
    expect(dialog().closest('[data-placement]')?.getAttribute('data-placement')).toBe('docked');
  });

  it('renders inside the fullscreen element (the 3D stage), where the rest of the page is hidden', async () => {
    const stage = document.createElement('div');
    stage.setAttribute('data-fullscreen-root', '');
    document.body.append(stage);
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: stage });
    try {
      render(<Tour steps={steps} labels={labels} onEnd={() => undefined} />);
      await heading('Vítejte');
      expect(stage.contains(dialog())).toBe(true);
    } finally {
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
      stage.remove();
    }
  });

  it('renders inside the stage in the CSS fullscreen fallback (the rest of the page is inert)', async () => {
    const stage = document.createElement('div');
    stage.setAttribute('data-fullscreen-root', '');
    stage.setAttribute('data-fullscreen', 'fallback');
    document.body.append(stage);
    try {
      render(<Tour steps={steps} labels={labels} onEnd={() => undefined} />);
      await heading('Vítejte');
      expect(stage.contains(dialog())).toBe(true);
    } finally {
      stage.remove();
    }
  });

  it('on the navy header (navigation, account menu) the highlight takes the focus colour for navy (3:1, WCAG 1.4.11)', () => {
    const css = readFileSync('src/patterns/Tour/Tour.module.css', 'utf8');
    expect(css).toMatch(
      /:global\(\[data-tour-surface='navy'\] \[data-tour-active\]\) \{\s*outline-color: var\(--mish-color-focus-on-navy\);/,
    );
    const header = readFileSync('src/patterns/AppHeader/AppHeader.tsx', 'utf8');
    expect(header).toContain('<header className={styles.header} data-tour-surface="navy">');
  });
});
