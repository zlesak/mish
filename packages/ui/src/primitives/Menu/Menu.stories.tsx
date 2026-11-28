import type { Meta, StoryObj } from '@storybook/react';
import { MenuButton } from './Menu';

const meta = {
  title: 'Primitives/Menu',
  component: MenuButton,
  args: {
    children: 'Akce',
    items: [
      { id: 'edit', label: 'Upravit' },
      { id: 'duplicate', label: 'Duplikovat' },
      { id: 'publish', label: 'Publikovat', isDisabled: true },
      { id: 'delete', label: 'Smazat' },
    ],
  },
  parameters: { layout: 'centered' },
} satisfies Meta<typeof MenuButton>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Quiet: Story = { args: { variant: 'quiet' } };
export const Open: Story = { args: { defaultOpen: true } };
