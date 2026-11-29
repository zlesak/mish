import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { DateField, type DateFieldProps } from './DateField';

const meta = {
  title: 'Primitives/DateField',
  args: { label: 'Upraveno od', value: '', onChange: () => {} },
  render: function Render(args: DateFieldProps) {
    const [value, setValue] = useState(args.value);
    return <DateField {...args} value={value} onChange={setValue} />;
  },
} satisfies Meta<DateFieldProps>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const Filled: Story = { args: { value: '2026-11-01' } };
export const WithDescription: Story = { args: { value: '2026-11-01', description: 'Den podle vašeho času.' } };
export const Invalid: Story = {
  args: { label: 'Upraveno do', value: '2026-10-01', errorMessage: 'Datum do musí být po datu od (1. 11. 2026).' },
};
export const Disabled: Story = { args: { value: '2026-11-01', isDisabled: true } };
