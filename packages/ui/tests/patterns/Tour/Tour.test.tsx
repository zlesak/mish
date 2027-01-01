import { readFileSync } from 'node:fs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations, danglingReferences } from '../../a11y';
import { RETURN_FOCUS_FOLLOW_MS, stopReturnFocus } from '../../../src/patterns/Tour/returnFocus';
import { Tour, type TourEndReason, type TourProps, type TourStep } from '../../../src/patterns/Tour/Tour';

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
  vi.useRealTimers();
  // #482: no follow of an ended tour reaches into the next test.
  stopReturnFocus();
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
    await waitFor(() => expect(document.activeElement).toBe(dialog()));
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
    // The highlight comes in an effect, after the heading: every read of it waits (#573).
    await waitFor(() => expect(nav.hasAttribute('data-tour-active')).toBe(true));
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Modely');
    const create = document.querySelector('[data-tour="models-create"]')!;
    await waitFor(() => expect(create.hasAttribute('data-tour-active')).toBe(true));
    expect(nav.hasAttribute('data-tour-active')).toBe(false);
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
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'start', inline: 'nearest', behavior: 'smooth' }),
    );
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
    afterEach(() => {
      vi.useRealTimers();
      window.history.replaceState(null, '', '/');
    });
    /**
     * #497: once the step is shown, the grace period runs on fake time, so "at once" and "after the grace period" are
     * told apart exactly, however slow the runner. The detach itself is seen by a MutationObserver (a microtask).
     */
    const fakeTime = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const flush = () => act(async () => undefined);
    const advance = (ms: number) =>
      act(async () => {
        vi.advanceTimersByTime(ms);
      });
    /** The heading comes before the step's effects (highlight, watch for a target that leaves): wait for them (#573). */
    const shownStep = async () => {
      await heading('Navigace');
      await waitFor(() => expect(active()).toBe('0'));
    };
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

    it('back within the grace period on the same page (a remount through a loading state): the step follows it', async () => {
      const onEnd = vi.fn();
      render(<Page onEnd={onEnd} />);
      await shownStep();
      fakeTime();
      click('Pryč');
      await advance(100);
      expect(onEnd).not.toHaveBeenCalled();
      click('Zpátky');
      await flush();
      expect(active()).toBe('1');
      await advance(1000); // far past the grace period
      expect(onEnd).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Navigace' })).toBeTruthy();
    });

    it('a step change during the grace period cancels the wait: the stale wait never ends the next step', async () => {
      const onEnd = vi.fn();
      render(<Page onEnd={onEnd} />);
      await shownStep();
      fakeTime();
      click('Pryč');
      await advance(50);
      click('Další');
      await flush();
      expect(screen.getByRole('dialog', { name: 'Vítejte' })).toBeTruthy();
      await advance(1000);
      expect(onEnd).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Vítejte' })).toBeTruthy();
    });

    it('gone for good: the tour ends after the grace period, not at once', async () => {
      const onEnd = vi.fn();
      render(<Page onEnd={onEnd} />);
      await shownStep();
      fakeTime();
      click('Pryč');
      await flush();
      expect(onEnd).not.toHaveBeenCalled();
      await advance(299);
      expect(onEnd).not.toHaveBeenCalled();
      await advance(1);
      expect(onEnd).toHaveBeenCalledWith('closed');
    });

    it('the user went to another page: the tour ends at once, even when that page has a target of the same name', async () => {
      const onEnd = vi.fn();
      render(<Page onEnd={onEnd} />);
      await shownStep();
      fakeTime();
      // The other page renders its own `nav` in the same commit the old one goes (the listings' search on every listing).
      act(() => window.history.pushState(null, '', '/elsewhere'));
      click('Překreslit');
      // At once: no time passes, so the grace period of a remount on the same page cannot have run out.
      await flush();
      expect(onEnd).toHaveBeenCalledWith('closed');
      expect(document.querySelector('[data-version="1"]')?.hasAttribute('data-tour-active')).toBe(false);
    });

    it('the user went to another page without the target: the tour ends at once, not after the grace period', async () => {
      const onEnd = vi.fn();
      render(<Page onEnd={onEnd} />);
      await shownStep();
      fakeTime();
      act(() => window.history.pushState(null, '', '/elsewhere'));
      click('Pryč');
      await flush();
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

  it('#661: a bubble goes above its target when below it would lie on the cookie bar', async () => {
    const box = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = this.hasAttribute('data-tour') ? 500 : 0;
      const height = this.hasAttribute('data-tour') ? 60 : 150;
      return { top, bottom: top + height, left: 0, right: 200, width: 200, height, x: 0, y: top } as DOMRect;
    });
    const placement = () => dialog().closest('[data-placement]')?.getAttribute('data-placement');
    const user = userEvent.setup();
    const view = render(<Harness />);
    await start(user);
    await user.click(screen.getByRole('button', { name: labels.next }));
    await heading('Navigace');
    await waitFor(() => expect(placement()).toBe('below'));
    view.unmount();
    document.documentElement.style.setProperty('--mish-cookie-bar-height', '100px');
    render(<Harness />);
    await start(user);
    await user.click(screen.getByRole('button', { name: labels.next }));
    await heading('Navigace');
    await waitFor(() => expect(placement()).toBe('above'));
    // The strip is closed while the step is shown: the bubble is placed again, without a scroll or a resize.
    document.documentElement.style.removeProperty('--mish-cookie-bar-height');
    await waitFor(() => expect(placement()).toBe('below'));
    box.mockRestore();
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
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const onEnd = vi.fn();
      render(<Harness onEnd={onEnd} />);
      await start(user);
      await user.click(screen.getByRole('button', { name: 'Další' }));
      await heading('Navigace');
      await waitFor(() => expect(document.activeElement).toBe(dialog()));
      // React Aria focuses a dialog again 500 ms after it appears (for VoiceOver on iOS), also when the focus is on the
      // page's body, which is where the last Tab below goes: let that happen first.
      await act(() => vi.advanceTimersByTimeAsync(500));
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
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'center', inline: 'nearest', behavior: 'auto' }),
    );
    unmount();
    vi.stubGlobal('matchMedia', matchMedia(false));
    render(<Harness />);
    await start(user);
    await user.click(screen.getByRole('button', { name: 'Další' }));
    await heading('Navigace');
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'center', inline: 'nearest', behavior: 'smooth' }),
    );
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

  it('on the header (navigation, account menu) the highlight takes the colour for the stage (3:1, WCAG 1.4.11)', () => {
    const css = readFileSync('src/patterns/Tour/Tour.module.css', 'utf8');
    expect(css).toMatch(
      /:global\(\[data-tour-surface='stage'\] \[data-tour-active\]\) \{\s*outline-color: var\(--mish-color-on-stage\);/,
    );
    const header = readFileSync('src/patterns/AppHeader/AppHeader.tsx', 'utf8');
    expect(header).toMatch(/<header [^>]*className=\{styles\.header\} data-tour-surface="stage">/);
  });
  // #482: the page the tour ends on may still be loading (a lazy page's placeholder has its own header): the element
  // the focus went back to leaves with the placeholder, and the focus follows to the one of the page that replaced it.
  describe('where the focus goes at the end (#482)', () => {
    /** A page whose header (with the fallback's button) remounts when the test says: a placeholder, then the page. */
    function Page({
      version,
      onEnd,
      disabled = false,
      extra = false,
    }: {
      version: number;
      onEnd: () => void;
      /** The account button is disabled (the session is being restored). */
      disabled?: boolean;
      /** Something else in the page changes (a list loads). */
      extra?: boolean;
    }) {
      const [open, setOpen] = useState(true);
      return (
        <>
          <header key={version}>
            <a href="#kontakt">Kontakt {version}</a>
            <button type="button" data-account disabled={disabled}>
              Účet {version}
            </button>
          </header>
          {extra ? <p>seznam</p> : null}
          <input aria-label="Hledat" />
          {open ? (
            <Tour
              steps={steps.slice(0, 1)}
              labels={labels}
              returnFocus={() => document.querySelector<HTMLElement>('[data-account]')}
              onEnd={() => {
                onEnd();
                setOpen(false);
              }}
            />
          ) : null}
        </>
      );
    }
    const account = (version: number) => screen.getByRole('button', { name: `Účet ${version}` });

    /** The tour was started elsewhere (its opener is gone): it ends with Ukončit on a page that then remounts. */
    async function endOnLoadingPage(beforeEnd: () => void = () => undefined) {
      const opener = document.createElement('button');
      document.body.append(opener);
      opener.focus();
      const view = render(<Page version={1} onEnd={() => opener.remove()} />);
      await heading('Vítejte');
      beforeEnd();
      fireEvent.click(screen.getByRole('button', { name: 'Ukončit prohlídku' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(account(1));
      return view;
    }

    it('the element the focus went to is replaced (the page remounts): the focus follows to the fallback again', async () => {
      const { rerender } = await endOnLoadingPage();
      const first = account(1);
      rerender(<Page version={2} onEnd={() => undefined} />);
      expect(first.isConnected).toBe(false);
      await waitFor(() => expect(document.activeElement).toBe(account(2)));
      // And again (loading, loaded, loading again).
      rerender(<Page version={3} onEnd={() => undefined} />);
      await waitFor(() => expect(document.activeElement).toBe(account(3)));
    });

    it('a blur during the removal itself (Chromium fires one) is not a move: the focus still follows', async () => {
      const { rerender } = await endOnLoadingPage();
      act(() => {
        account(1).blur();
        rerender(<Page version={2} onEnd={() => undefined} />);
      });
      await waitFor(() => expect(document.activeElement).toBe(account(2)));
    });

    it('focus the user moved to another element that then leaves with the page is not pulled to the new account button', async () => {
      const { rerender } = await endOnLoadingPage();
      screen.getByRole('link', { name: 'Kontakt 1' }).focus();
      rerender(<Page version={2} onEnd={() => undefined} />);
      // The follow reacts to the page in a MutationObserver callback (a microtask): flushed here, no wait (#497).
      await act(async () => undefined);
      expect(document.activeElement).not.toBe(account(2));
      expect(document.activeElement).toBe(document.body);
    });

    it('a replacement that cannot take the focus yet (disabled) is tried again on the next change of the page', async () => {
      const { rerender } = await endOnLoadingPage();
      rerender(<Page version={2} onEnd={() => undefined} disabled />);
      await act(async () => undefined);
      expect(document.activeElement).toBe(document.body);
      rerender(<Page version={2} onEnd={() => undefined} extra />);
      await waitFor(() => expect(document.activeElement).toBe(account(2)));
    });

    it('stopReturnFocus ends a running follow (a leftover never takes the focus after its page is gone)', async () => {
      const { unmount } = await endOnLoadingPage();
      unmount();
      stopReturnFocus();
      render(
        <button type="button" data-account>
          Účet 9
        </button>,
      );
      // The follow reacts to the page in a MutationObserver callback (a microtask): flushed here, no wait (#497).
      await act(async () => undefined);
      expect(document.activeElement).toBe(document.body);
    });

    it('the opener itself is replaced after the end: the focus goes to the fallback, not to <body>', async () => {
      function Opener({ version }: { version: number }) {
        const [open, setOpen] = useState(false);
        return (
          <>
            <header key={version}>
              <button type="button" data-account onClick={() => setOpen(true)}>
                Účet {version}
              </button>
            </header>
            {open ? (
              <Tour
                steps={steps.slice(0, 1)}
                labels={labels}
                returnFocus={() => document.querySelector<HTMLElement>('[data-account]')}
                onEnd={() => setOpen(false)}
              />
            ) : null}
          </>
        );
      }
      const user = userEvent.setup();
      const { rerender } = render(<Opener version={1} />);
      await user.click(account(1));
      await heading('Vítejte');
      await user.keyboard('{Escape}');
      expect(document.activeElement).toBe(account(1));
      rerender(<Opener version={2} />);
      await waitFor(() => expect(document.activeElement).toBe(account(2)));
    });

    it('focus the user moved elsewhere after the end is never taken back by a later remount', async () => {
      const { rerender } = await endOnLoadingPage();
      const search = screen.getByRole('textbox', { name: 'Hledat' });
      search.focus();
      rerender(<Page version={2} onEnd={() => undefined} />);
      // The follow reacts to the page in a MutationObserver callback (a microtask): flushed here, no wait (#497).
      await act(async () => undefined);
      expect(document.activeElement).toBe(search);
    });

    it('focus that left the element without being removed (a click on plain text) is not taken back either', async () => {
      const { rerender } = await endOnLoadingPage();
      account(1).blur();
      expect(document.activeElement).toBe(document.body);
      // The page changes later, not in the same task as the click.
      await act(async () => undefined);
      rerender(<Page version={2} onEnd={() => undefined} />);
      // The follow reacts to the page in a MutationObserver callback (a microtask): flushed here, no wait (#497).
      await act(async () => undefined);
      expect(document.activeElement).toBe(document.body);
    });

    it('follows a remount only for a while after the end, then leaves the focus to the page', async () => {
      try {
        const { rerender } = await endOnLoadingPage(() => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        });
        act(() => {
          vi.advanceTimersByTime(RETURN_FOCUS_FOLLOW_MS + 1);
        });
        rerender(<Page version={2} onEnd={() => undefined} />);
        await act(async () => undefined);
        expect(document.activeElement).toBe(document.body);
      } finally {
        vi.useRealTimers();
      }
    });

    it('an opener that is still in the page but hidden (a collapsed menu) is skipped for the fallback', async () => {
      const user = userEvent.setup();
      const fallback = document.createElement('button');
      document.body.append(fallback);
      const proto = Element.prototype as Element & { checkVisibility?: () => boolean };
      try {
        render(<Harness returnFocus={() => fallback} />);
        await start(user);
        // The page hides the opener during the tour (a narrow layout collapses the menu it is in).
        proto.checkVisibility = function (this: Element) {
          return this.textContent !== 'Prohlídka systému';
        };
        await user.keyboard('{Escape}');
        expect(document.activeElement).toBe(fallback);
      } finally {
        Reflect.deleteProperty(Element.prototype, 'checkVisibility');
        fallback.remove();
      }
    });
  });
});
