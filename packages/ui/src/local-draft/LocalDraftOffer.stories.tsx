import type { Meta, StoryObj } from '@storybook/react';
import { LocalDraftOffer } from './LocalDraftOffer';

const meta = {
  title: 'Patterns/LocalDraftOffer',
  component: LocalDraftOffer,
  // axe runs on these (test-storybook); screenshot baselines come with the next `--update-snapshots` run in the Playwright image.
  tags: ['skip-visual'],
  args: {
    title: 'Obnovit rozepsanou verzi z 14:32?',
    restoreLabel: 'Obnovit',
    discardLabel: 'Zahodit',
    onRestore: () => undefined,
    onDiscard: () => undefined,
  },
} satisfies Meta<typeof LocalDraftOffer>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Offer: Story = {};
export const OutdatedWarning: Story = {
  args: { warning: 'Kapitola se mezitím změnila. Obnovením přepíšete novější verzi.' },
};
