import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { ViewSwitch, type ViewSwitchProps } from './ViewSwitch';

function Stateful(props: ViewSwitchProps) {
  const [value, setValue] = useState(props.value);
  return <ViewSwitch {...props} value={value} onChange={setValue} />;
}

const meta = {
  title: 'Primitives/ViewSwitch',
  component: ViewSwitch,
  args: {
    label: 'Pohled na kapitolu',
    value: 'parts',
    options: [
      { id: 'whole', label: 'Celá kapitola' },
      { id: 'parts', label: 'Po podkapitolách' },
    ],
    onChange: () => {},
  },
  render: (args) => <Stateful {...args} />,
} satisfies Meta<typeof ViewSwitch>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TwoViews: Story = {};
export const LongGermanWords: Story = {
  tags: ['viewport-320'],
  args: {
    value: 'all',
    options: [
      { id: 'all', label: 'Alle Lehrveranstaltungen' },
      { id: 'mine', label: 'Eigene Unterrichtsmaterialien' },
      { id: 'drafts', label: 'Unveröffentlichte Entwürfe' },
    ],
  },
};
