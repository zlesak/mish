import type { Meta, StoryObj } from '@storybook/react';
import { TextField } from './TextField';

const meta = {
  title: 'Primitives/TextField',
  component: TextField,
  args: { label: 'Název modelu' },
} satisfies Meta<typeof TextField>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const WithPlaceholder: Story = { args: { label: 'Hledat výraz', placeholder: 'např. femur' } };
export const WithDescription: Story = { args: { description: 'Latinský i český název, nejvýš 120 znaků.' } };
export const Filled: Story = { args: { defaultValue: 'Femur – pohled zepředu' } };
export const Required: Story = { args: { isRequired: true } };
export const Invalid: Story = {
  args: { isRequired: true, isInvalid: true, errorMessage: 'Vyplňte název modelu.', description: 'Nejvýš 120 znaků.' },
};
export const Disabled: Story = { args: { isDisabled: true, defaultValue: 'Femur' } };
