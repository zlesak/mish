import type { Meta, StoryObj } from '@storybook/react';
import { Skeleton } from './Skeleton';

const meta = {
  title: 'Primitives/Skeleton',
  component: Skeleton,
  args: { label: 'Načítání modelů', rows: 3, variant: 'row' },
} satisfies Meta<typeof Skeleton>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Rows: Story = {};
export const Text: Story = { args: { variant: 'text', rows: 4, label: 'Načítání kapitoly' } };
