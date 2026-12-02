import type { Meta, StoryObj } from '@storybook/react';
import { LeaveGuardDialog } from './LeaveGuardDialog';

const meta = {
  title: 'Patterns/LeaveGuardDialog',
  component: LeaveGuardDialog,
  // axe runs on these (test-storybook); screenshot baselines come with the next `--update-snapshots` run in the Playwright image.
  tags: ['skip-visual'],
  args: {
    isOpen: true,
    title: 'Odejít bez uložení?',
    text: 'Kapitola má neuložené změny. Pokud teď odejdete, rozepsaná verze zůstane jen v tomto prohlížeči.',
    closeLabel: 'Zavřít',
    stayLabel: 'Zůstat',
    leaveLabel: 'Odejít bez uložení',
    onStay: () => undefined,
    onLeave: () => undefined,
  },
} satisfies Meta<typeof LeaveGuardDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TwoChoices: Story = {};
export const WithSave: Story = { args: { saveLabel: 'Uložit jako koncept', onSave: () => undefined } };
