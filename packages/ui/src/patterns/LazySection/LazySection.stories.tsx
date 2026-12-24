import type { Meta, StoryObj } from '@storybook/react';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { type ComponentType, useState } from 'react';
import { UNSTABLE_ToastQueue as ToastQueue } from 'react-aria-components';
import { FilterBar, FilterSelect } from '../FilterBar/FilterBar';
import { ToastRegion } from '../../primitives/Toast/ToastRegion';
import type { ToastContent } from '../../primitives/Toast/toastQueue';
import { LazySection } from './LazySection';
import { lazyRetry } from './lazyRetry';

const Missing = lazyRetry(() =>
  Promise.reject(Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' })),
);
const Slow = lazyRetry(() => new Promise<{ default: () => null }>(() => undefined));
const close = () => undefined;
const toasts = { label: 'Oznámení', closeLabel: 'Zavřít oznámení' };

const meta = {
  title: 'Patterns/LazySection',
  component: LazySection,
  args: { children: <Missing /> },
  // The message takes its own texts from the catalogue.
  loaders: [async () => ({ i18n: await createI18n({ language: 'cs' }) })],
  decorators: [
    (Story, { loaded }) => (
      <I18nextProvider i18n={loaded['i18n'] as I18n}>
        <Story />
      </I18nextProvider>
    ),
  ],
  // axe runs on these (test-storybook); screenshot baselines come with the next `--update-snapshots` run.
  tags: ['skip-visual'],
} satisfies Meta<typeof LazySection>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The part of a page that did not load: the message stands where it would be. */
export const InPlace: Story = {};

/** Several parts of one page: each message says which one is missing (#667). */
export const NamedParts: Story = {
  render: () => (
    <>
      <LazySection name="Kvízy ke kapitole">
        <Missing />
      </LazySection>
      <LazySection name="Zpřístupnění">
        <Missing />
      </LazySection>
    </>
  ),
};

/**
 * A dialog whose code takes long: said after a moment, and only then does the toast make room (checked by the play
 * function); Escape gives it up.
 */
export const Loading: Story = {
  render: function Render() {
    const [queue] = useState(() => {
      const q = new ToastQueue<ToastContent>({ maxVisibleToasts: 5 });
      q.add({ tone: 'success', title: 'Kapitola byla uložena' });
      return q;
    });
    return (
      <>
        <LazySection onClose={close}>
          <Slow />
        </LazySection>
        <ToastRegion {...toasts} queue={queue} />
      </>
    );
  },
  play: async () => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const toast = () => document.querySelector('[role="alertdialog"]')?.getBoundingClientRect().bottom ?? 0;
    const said = () => document.querySelector('[role="status"]')?.textContent ?? '';
    for (let i = 0; i < 40 && !toast(); i++) await wait(5);
    await wait(50);
    const at = toast();
    if (said() !== '') throw new Error('said at once');
    if (window.innerHeight - at > 20) throw new Error(`the toast moved before anything is seen: ${at}`);
    await wait(800);
    if (said() === '') throw new Error('not said');
    if (toast() >= at) throw new Error('the toast lies over the sign');
  },
};

/** The question of a dialog whose code did not load, answered in the message. */
export const Question: Story = {
  args: {
    onClose: close,
    question: {
      title: 'Odejít bez uložení?',
      text: 'Kapitola má neuložené změny.',
      stayLabel: 'Zůstat',
      leaveLabel: 'Odejít bez uložení',
      onLeave: close,
    },
  },
};

/**
 * Two messages of dialogs and two toasts at once: they stack, and no button is covered (checked by the play function,
 * at the width of a small phone too when the window is narrow).
 */
export const Stacked: Story = {
  render: function Render() {
    const [queue] = useState(() => {
      const q = new ToastQueue<ToastContent>({ maxVisibleToasts: 5 });
      q.add({ tone: 'danger', title: 'Model se nepodařilo smazat', description: 'Zkuste to znovu za chvíli.' });
      q.add({ tone: 'warning', title: 'Neuložené změny' });
      return q;
    });
    return (
      <>
        <LazySection onClose={close}>
          <Missing />
        </LazySection>
        <LazySection onClose={close}>
          <Missing />
        </LazySection>
        <ToastRegion {...toasts} queue={queue} />
      </>
    );
  },
  play: async () => {
    // Two messages of two buttons and two toasts of one.
    const buttons = () => [...document.querySelectorAll('button')].filter((button) => button.checkVisibility());
    for (let i = 0; i < 100 && buttons().length < 6; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    if (buttons().length < 6) throw new Error(`only ${buttons().length} buttons`);
    // The browser places what is anchored with the next frames.
    for (let i = 0; i < 2; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
    const covered = buttons().filter((button) => {
      const box = button.getBoundingClientRect();
      return !button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    });
    if (covered.length) throw new Error(`covered: ${covered.map((button) => button.textContent).join(', ')}`);
  },
};

const state = { label: 'Stav', options: [{ id: 'all', label: 'Vše' }], value: 'all', onChange: close };
const usage = { label: 'Použití' };
const Fields = () => (
  <>
    <FilterSelect {...state} />
    <FilterSelect {...state} {...usage} />
  </>
);
const panel = { buttonLabel: 'Filtry', activeCount: 0, activeCountLabel: String, defaultOpen: true };
const bar = { label: 'Hledat a filtrovat', search: { label: 'Hledat', value: '', onChange: close }, resultCount: '0' };

/**
 * In the grid of a list's filter panel: the message has the whole row, and the fields a retry brings keep the columns
 * (checked by the play function).
 */
export const InFilterPanel: Story = {
  // Made anew for every run of the story: the first load fails, the retry brings the fields.
  loaders: [
    () => {
      let asked = false;
      const Lazy = lazyRetry(() => {
        if (asked) return Promise.resolve({ default: Fields });
        asked = true;
        return Promise.reject(Object.assign(new Error('Loading chunk 3 failed.'), { name: 'ChunkLoadError' }));
      });
      return { Lazy };
    },
  ],
  render: (_, { loaded }) => {
    const Lazy = loaded.Lazy as ComponentType;
    const children = (
      <LazySection>
        <Lazy />
      </LazySection>
    );
    return <FilterBar {...bar} panel={{ ...panel, children }} />;
  },
  play: async () => {
    const found = async (selector: string) => {
      for (let i = 0; i < 100 && !document.querySelector(selector); i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`no ${selector}`);
      return element;
    };
    const message = await found('[role="alert"]');
    const row = message.parentElement!.parentElement!.clientWidth;
    if (message.offsetWidth < row) throw new Error(`the message is ${message.offsetWidth} of ${row} px wide`);
    message.querySelector('button')!.click();
    await found('select + svg, select');
    const [first, second] = [...document.querySelectorAll('select')].map((field) => field.getBoundingClientRect());
    if (!first || !second || first.top !== second.top) throw new Error('the fields do not stand next to each other');
  },
};

/** More than a window of the usual height holds: the toasts scroll above the messages, none leaves the window. */
export const Crowded: Story = {
  render: function Render() {
    const [queue] = useState(() => {
      const q = new ToastQueue<ToastContent>({ maxVisibleToasts: 5 });
      for (let i = 1; i <= 5; i++) {
        q.add({ tone: 'danger', title: `Model ${i} se nepodařilo smazat`, description: 'Zkuste to znovu za chvíli.' });
      }
      return q;
    });
    return (
      <>
        {[1, 2, 3, 4, 5].map((i) => (
          <LazySection key={i} onClose={close}>
            <Missing />
          </LazySection>
        ))}
        <ToastRegion {...toasts} queue={queue} />
      </>
    );
  },
  play: async () => {
    // Five messages of two buttons and five toasts of one.
    const buttons = () => [...document.querySelectorAll('button')].filter((button) => button.checkVisibility());
    for (let i = 0; i < 100 && buttons().length < 15; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    if (buttons().length < 15) throw new Error(`only ${buttons().length} buttons`);
    for (const button of buttons()) {
      // The browser places what is anchored with the next frames.
      button.scrollIntoView({ block: 'nearest' });
      for (let i = 0; i < 2; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
      const box = button.getBoundingClientRect();
      if (!button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) {
        throw new Error(`out of reach: ${button.getAttribute('aria-label') ?? button.textContent}, at ${box.y}`);
      }
    }
  },
};
