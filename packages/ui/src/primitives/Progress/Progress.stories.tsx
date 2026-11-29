import type { Meta, StoryObj } from '@storybook/react';
import { Progress } from './Progress';

const meta = {
  title: 'Primitives/Progress',
  component: Progress,
  args: {
    label: 'Nahrávání femur_upony.jpg',
    value: 62,
    announcement: (percent: number) => `femur_upony.jpg: nahráno ${percent} %`,
  },
} satisfies Meta<typeof Progress>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Start: Story = { args: { value: 0 } };
export const Midway: Story = {};
export const Done: Story = { args: { value: 100 } };
export const WithLabel: Story = { args: { showLabel: true } };
