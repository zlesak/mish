import type { Meta, StoryObj } from '@storybook/react';
import { Button } from '../Button/Button';
import { Notification, type NotificationProps } from './Notification';

const meta = {
  title: 'Primitives/Notification',
  render: ({ actionLabel: _actionLabel, ...args }) => <Notification {...args} />,
  args: { tone: 'info', title: 'Kapitola je ve stavu koncept', children: 'Studenti ji uvidí po publikování.' },
} satisfies Meta<NotificationProps & { actionLabel?: string }>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Info: Story = {};
export const Success: Story = { args: { tone: 'success', title: 'Model byl uložen', children: undefined } };
export const Warning: Story = {
  args: { tone: 'warning', title: 'Zbývá 1 minuta', children: 'Po uplynutí času se kvíz odešle.' },
};
export const Danger: Story = {
  args: {
    tone: 'danger',
    title: 'Model se nepodařilo nahrát',
    children: 'Soubor .obj chybí. Přidejte ho a nahrajte znovu.',
  },
};
export const WithAction: Story = {
  args: { tone: 'danger', title: 'Výpis se nepodařilo načíst', children: undefined, actionLabel: 'Zkusit znovu' },
  render: ({ actionLabel, ...args }) => (
    <Notification {...args} action={<Button variant="secondary">{actionLabel}</Button>} />
  ),
};
