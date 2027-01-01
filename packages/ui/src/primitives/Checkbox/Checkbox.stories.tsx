import type { Meta, StoryObj } from '@storybook/react';
import type { CSSProperties } from 'react';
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
/** The height a finger gets (`any-pointer: coarse`), shown also with a mouse. */
export const Touch: Story = {
  decorators: [
    (Story) => (
      <div style={{ '--mish-size-control': 'var(--mish-size-target-min)' } as CSSProperties}>
        <Story />
      </div>
    ),
  ],
};
export const LongGermanWords: Story = {
  tags: ['viewport-320'],
  args: { label: 'Lehrveranstaltungsunterlagen für Studierende im zweiten Studienjahr sichtbar machen' },
};
