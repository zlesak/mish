import type { Meta, StoryObj } from '@storybook/react';
import { StatusBadge } from './StatusBadge';

const meta = {
  title: 'Primitives/StatusBadge',
  component: StatusBadge,
  args: { tone: 'neutral', label: 'Koncept' },
} satisfies Meta<typeof StatusBadge>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Neutral: Story = {};
export const Info: Story = { args: { tone: 'info', label: 'Zpracovává se' } };
export const Success: Story = { args: { tone: 'success', label: 'Publikováno' } };
export const Warning: Story = { args: { tone: 'warning', label: 'Neuložené změny' } };
export const Danger: Story = { args: { tone: 'danger', label: 'Nahrání selhalo' } };
