import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { Tour, type TourLabels, type TourStep } from './Tour';
import { TourOffer, type TourOfferProps } from './TourOffer';

// The guided tour (#456): in the shell the steps and texts come from the catalogue (shell:tour.*) and a step may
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
