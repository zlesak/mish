import type { Meta, StoryObj } from '@storybook/react';
import { headerProps } from '../../../.storybook/fixtures';
import { MenuButton } from '../../primitives/Menu/Menu';
import { AppHeader, type AppHeaderProps } from './AppHeader';

type Args = AppHeaderProps & { userMenuLabel?: string; userMenuItems?: { id: string; label: string }[] };

const meta = {
  title: 'Patterns/AppHeader',
  args: headerProps,
  parameters: { layout: 'fullscreen' },
  render: ({ userMenuLabel, userMenuItems, ...args }) => (
    <AppHeader
      {...args}
      actions={
        userMenuLabel && userMenuItems ? (
          <MenuButton items={userMenuItems} onNavy>
            {userMenuLabel}
          </MenuButton>
        ) : undefined
      }
    />
  ),
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const WithUserMenu: Story = {
  args: {
    userMenuLabel: 'alice',
    userMenuItems: [
      { id: 'docs', label: 'Dokumentace' },
      { id: 'logout', label: 'Odhlásit se' },
    ],
  },
};

/** #61: a phone-width header collapses navigation and actions behind "Menu" (closed state, WCAG 1.4.10 at 320 px). */
export const MobileMenu: Story = {
  args: { mobileMenu: { label: 'Menu', name: 'Menu: navigace a účet' } },
  tags: ['viewport-320'],
};
