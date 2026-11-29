import type { Meta, StoryObj } from '@storybook/react';
import { Chip } from './Chip';

const meta = {
  title: 'Primitives/Chip',
  component: Chip,
  args: { label: 'Upraveno od 1. 11. 2026', removeLabel: 'Odebrat filtr Upraveno od 1. 11. 2026', onRemove: () => {} },
} satisfies Meta<typeof Chip>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Removable: Story = {};
export const Static: Story = { args: { removeLabel: undefined, onRemove: undefined } };
export const LongLabel320: Story = {
  args: { label: 'Obsahuje model: Stehenní kost s úpony svalů a cévním zásobením' },
  tags: ['viewport-320'],
};
