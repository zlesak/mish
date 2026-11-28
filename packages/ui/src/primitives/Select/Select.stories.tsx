import type { Meta, StoryObj } from '@storybook/react';
import { Select } from './Select';

const meta = {
  title: 'Primitives/Select',
  component: Select,
  args: {
    label: 'Kapitola',
    placeholder: 'Vyberte kapitolu',
    options: [
      { id: 'osteology', label: 'Osteologie' },
      { id: 'arthrology', label: 'Artrologie' },
      { id: 'myology', label: 'Myologie' },
      { id: 'neurology', label: 'Neurologie (připravuje se)', isDisabled: true },
    ],
  },
} satisfies Meta<typeof Select>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Selected: Story = { args: { defaultSelectedKey: 'arthrology' } };
export const WithDescription: Story = { args: { description: 'Kvíz se zobrazí u vybrané kapitoly.' } };
export const Invalid: Story = { args: { isRequired: true, isInvalid: true, errorMessage: 'Vyberte kapitolu.' } };
export const Disabled: Story = { args: { isDisabled: true } };
export const Open: Story = {
  args: { defaultOpen: true, defaultSelectedKey: 'osteology' },
  parameters: { layout: 'padded' },
};
