import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { Tour, type TourLabels, type TourStep } from './Tour';
import { TourOffer, type TourOfferProps } from './TourOffer';

// The guided tour (#456): in the shell the steps and texts come from the catalogue (tour:*) and a step may
// navigate to another page first; here one page holds every target. axe runs on every story (test-runner), at 320 px too.
const labels: TourLabels = {
  next: 'Další',
  back: 'Zpět',
  finish: 'Dokončit',
  close: 'Ukončit prohlídku',
  tryIt: 'Zkusit',
  loading: 'Načítám další krok…',
  progress: (current, total) => `Krok ${current} z ${total}`,
};

const steps: TourStep[] = [
  { id: 'welcome', title: 'Vítejte v MISH', body: 'Krátká prohlídka vás provede tím, kde co najdete.' },
  {
    id: 'models',
    target: 'models-create',
    title: 'Modely',
    body: 'Začněte 3D modelem s texturami: kapitolu bez hlavního modelu nelze uložit.',
    tryHref: '#models-new',
  },
  {
    id: 'chapters',
    target: 'chapters-create',
    title: 'Kapitoly',
    body: 'Napište text kapitoly a připojte k ní model.',
  },
];

const page = { title: 'Přehled', start: 'Prohlídka systému', models: 'Nahrát model', chapters: 'Nová kapitola' };

function Page({ initialOpen = true }: { initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <main style={{ display: 'grid', gap: '1rem', padding: '1rem', minBlockSize: '150vh' }}>
      <h1>{page.title}</h1>
      <button type="button" onClick={() => setOpen(true)}>
        {page.start}
      </button>
      <p>
        <a href="#models-new" data-tour="models-create">
          {page.models}
        </a>
      </p>
      <p style={{ marginBlockStart: '20rem' }}>
        <a href="#chapters-new" data-tour="chapters-create">
          {page.chapters}
        </a>
      </p>
      {open ? <Tour steps={steps} labels={labels} onEnd={() => setOpen(false)} targetTimeoutMs={500} /> : null}
    </main>
  );
}

const meta = {
  title: 'Patterns/Tour',
  component: Page,
  // axe runs on these (test-runner); screenshot baselines come with the next `--update-snapshots` run in the Playwright image.
  tags: ['skip-visual'],
} satisfies Meta<typeof Page>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The first step (no target): docked to the bottom of the screen. */
export const Welcome: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = await body.findByRole('dialog', { name: 'Vítejte v MISH' });
    await expect(dialog.closest('[data-placement]')).toHaveAttribute('data-placement', 'docked');
  },
};

/** Další goes to the models step: the target is outlined, the bubble sits next to it and stays there on scroll. */
export const StepWithTarget: Story = {
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    const body = within(doc.body);
    await userEvent.click(await body.findByRole('button', { name: 'Další' }));
    const dialog = await body.findByRole('dialog', { name: 'Modely' });
    await expect(doc.querySelector('[data-tour="models-create"]')).toHaveAttribute('data-tour-active');
    await expect(body.getByRole('link', { name: 'Zkusit' })).toHaveAttribute('href', '#models-new');
    doc.defaultView?.scrollBy(0, 40);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(body.getByRole('dialog', { name: 'Modely' })).toBe(dialog);
  },
};

/** Escape ends the tour and the focus returns to the button that started it. */
export const EscapeEnds: Story = {
  args: { initialOpen: false },
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    const body = within(doc.body);
    const opener = body.getByRole('button', { name: 'Prohlídka systému' });
    await userEvent.click(opener);
    await body.findByRole('dialog', { name: 'Vítejte v MISH' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
    await expect(doc.activeElement).toBe(opener);
  },
};

const tallStep: TourStep[] = [
  { id: 'models', target: 'models-list', title: 'Seznam modelů', body: 'Otevřete model a prohlédněte si ho ve 3D.' },
];

const tall = {
  title: 'Modely',
  lead: 'Zveřejněné modely.',
  start: 'Prohlídka systému',
  row: (n: number) => `Model ${n}`,
};

/** A list taller than the screen (#474): the step points at it; the tour starts from the button. */
function TallList({ dockBelow, rows = 60 }: { dockBelow?: number; rows?: number }) {
  const [open, setOpen] = useState(false);
  return (
    <main style={{ display: 'grid', gap: '1rem', padding: '1rem' }}>
      <h1>{tall.title}</h1>
      <button type="button" onClick={() => setOpen(true)}>
        {tall.start}
      </button>
      <p style={{ marginBlockEnd: '30rem' }}>{tall.lead}</p>
      <ul data-tour="models-list" style={{ display: 'grid', gap: '0.5rem', margin: 0 }}>
        {Array.from({ length: rows }, (_, at) => (
          <li key={at}>{tall.row(at + 1)}</li>
        ))}
      </ul>
      {open ? (
        <Tour
          steps={tallStep}
          labels={labels}
          onEnd={() => setOpen(false)}
          targetTimeoutMs={500}
          {...(dockBelow === undefined ? {} : { dockBelow })}
        />
      ) : null}
    </main>
  );
}

/**
 * Starts the tour and records every placement of the bubble until the step's scroll has settled. Then the list's start
 * (its first rows) must be on the screen and clear of the docked bubble: above it at the bottom (`docked`), below it at
 * the top (`docked-top`).
 */
async function playTall(canvasElement: HTMLElement, settled: 'docked' | 'docked-top' = 'docked'): Promise<string[]> {
  const doc = canvasElement.ownerDocument;
  const body = within(doc.body);
  const placements: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const value = (record.target as Element).getAttribute('data-placement');
      if (value && value !== placements.at(-1)) placements.push(value);
    }
  });
  observer.observe(doc.body, { subtree: true, attributes: true, attributeFilter: ['data-placement'] });
  try {
    await userEvent.click(body.getByRole('button', { name: tall.start }));
    const dialog = await body.findByRole('dialog', { name: 'Seznam modelů' });
    const list = doc.querySelector('[data-tour="models-list"]')!;
    await waitFor(
      async () => {
        const bubble = dialog.closest('[data-placement]')!;
        await expect(bubble.getAttribute('data-placement')).toBe(settled);
        const start = list.getBoundingClientRect().top;
        const box = bubble.getBoundingClientRect();
        await expect(start).toBeGreaterThanOrEqual(0);
        if (settled === 'docked') await expect(start + 48).toBeLessThanOrEqual(box.top);
        else await expect(start).toBeGreaterThanOrEqual(box.bottom);
      },
      { timeout: 3000 },
    );
    // A little longer: nothing moves it once the scroll is over.
    await new Promise((resolve) => setTimeout(resolve, 300));
  } finally {
    observer.disconnect();
  }
  return placements;
}

/**
 * A target taller than the screen (#474): scrolled to its start, not centred, so its first rows stay in view above the
 * docked bubble instead of under it.
 */
export const TallTarget: Story = {
  render: () => <TallList />,
  play: async ({ canvasElement }) => {
    await playTall(canvasElement);
  },
};

/**
 * The same on a phone (the bubble always docked, as below 480 px): while the step's scroll brings the list up, the
 * bubble stays at the bottom; it never flashes to the top and back (#474 review r1).
 */
export const TallTargetPhone: Story = {
  render: () => <TallList dockBelow={100_000} />,
  play: async ({ canvasElement }) => {
    const placements = await playTall(canvasElement);
    await expect(placements).not.toContain('docked-top');
  },
};

/**
 * A short list at the end of the page on a phone (#474): the page cannot scroll it higher and the bottom dock would
 * cover its start, so once the scroll is over the bubble docks at the top, away from it – once, without flipping back.
 */
export const TallTargetPhoneEnd: Story = {
  render: () => <TallList dockBelow={100_000} rows={6} />,
  play: async ({ canvasElement }) => {
    const placements = await playTall(canvasElement, 'docked-top');
    await expect(placements.slice(placements.indexOf('docked-top'))).toEqual(['docked-top']);
  },
};

const offer: TourOfferProps = {
  title: 'Chcete si prohlédnout systém?',
  text: 'Krátká prohlídka ukáže, kde co najdete. Spustit ji můžete i později z nabídky účtu.',
  startLabel: 'Prohlédnout',
  dismissLabel: 'Teď ne',
  onStart: () => undefined,
  onDismiss: () => undefined,
};

/** The offer after the first sign-in (the shell's overview). */
export const Offer: Story = {
  render: () => <TourOffer {...offer} />,
};
