import type { Meta, StoryObj } from '@storybook/react';
import { Checkbox } from './Checkbox';

const meta = {
  title: 'Primitives/Checkbox',
  component: Checkbox,
  args: { label: 'Jen modely bez kapitoly' },
} satisfies Meta<typeof Checkbox>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Unchecked: Story = {};
export const Checked: Story = { args: { defaultChecked: true } };
export const WithDescription: Story = {
  args: { label: 'Povolit studentům zobrazit správné odpovědi', description: 'Po odeslání kvízu uvidí i řešení.' },
};
export const Disabled: Story = { args: { disabled: true, defaultChecked: true } };
