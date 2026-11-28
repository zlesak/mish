import type { Meta, StoryObj } from '@storybook/react';
import { Button } from '../Button/Button';
import { EmptyState, type EmptyStateProps } from './EmptyState';

const meta = {
  title: 'Primitives/EmptyState',
  render: ({ actionLabel: _actionLabel, ...args }) => <EmptyState {...args} />,
  args: {
    kind: 'no-content',
    title: 'Zatím tu nejsou žádné modely',
    description: 'Nahrajte první model; po publikování ho uvidí studenti.',
  },
} satisfies Meta<EmptyStateProps & { actionLabel?: string }>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NoContent: Story = {
  args: { actionLabel: 'Nahrát model' },
  render: ({ actionLabel, ...args }) => (
    <EmptyState {...args} action={<Button variant="accent">{actionLabel}</Button>} />
  ),
};
export const NoMatch: Story = {
  args: { kind: 'no-match', title: 'Filtrům nic neodpovídá', description: 'Zkuste zrušit některý filtr.' },
};
export const NoResult: Story = {
  args: {
    kind: 'no-result',
    title: 'Pro „femur“ jsme nic nenašli',
    description: 'Zkontrolujte překlep nebo hledejte latinsky.',
  },
};
