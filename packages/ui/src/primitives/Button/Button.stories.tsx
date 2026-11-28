import type { Meta, StoryObj } from '@storybook/react';
import { Button } from './Button';

const meta = {
  title: 'Primitives/Button',
  component: Button,
  args: { children: 'Uložit kapitolu', variant: 'primary' },
} satisfies Meta<typeof Button>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};
export const Accent: Story = { args: { variant: 'accent', children: 'Spustit kvíz' } };
export const Secondary: Story = { args: { variant: 'secondary', children: 'Zrušit' } };
export const Quiet: Story = { args: { variant: 'quiet', children: 'Zobrazit více' } };
export const Disabled: Story = { args: { isDisabled: true } };
export const Pending: Story = { args: { isPending: true, pendingLabel: 'Ukládání' } };
export const LongLabel: Story = {
  args: { children: 'Uložit kapitolu a pokračovat na další podkapitolu s velmi dlouhým názvem' },
};
