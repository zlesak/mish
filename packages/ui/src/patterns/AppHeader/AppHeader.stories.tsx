import { expect, userEvent, within } from 'storybook/test';
import type { Meta, StoryObj } from '@storybook/react';
import { headerProps } from '../../../.storybook/fixtures';
import { MenuButton } from '../../primitives/Menu/Menu';
import { AppHeader, type AppHeaderProps } from './AppHeader';

/** The MISH icon at 32 px (apps/shell/public/icons/favicon-32.png) inline, so the story needs no static directory. */
const LOGO =
  'data:image/png;base64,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';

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

/** #254: the MISH icon before the word mark; decorative, its size is reserved by width and height. */
export const WithLogo: Story = {
  args: { brand: { label: 'MISH', href: '#', logo: { src: LOGO, width: 32, height: 32 } } },
  // No screenshot baseline yet: it is made in the Playwright image (`pnpm --filter @mish/ui test-visual:docker`), which
  // needs a Docker slot. axe still runs on this story (test-runner).
  tags: ['skip-visual'],
};

/**
 * #655: a phone-width header is the word mark and one button with the current module (closed state, WCAG 1.4.10 at
 * 320 px). The sheet it opens is the app's: a Dialog placed as a sheet (its own story there).
 */
export const MobileMenu: Story = {
  args: {
    phoneMenu: {
      label: 'Kapitoly',
      name: 'Kapitoly – menu: navigace a účet',
      loadingLabel: 'Načítám…',
      load: () => Promise.resolve(() => null),
    },
  },
  tags: ['viewport-320'],
};

/** The sheet's code is slow: the button shows it after half a second and a status says it. */
export const MobileMenuLoading: Story = {
  args: {
    phoneMenu: {
      label: 'Kapitoly',
      name: 'Kapitoly – menu: navigace a účet',
      loadingLabel: 'Načítám…',
      load: () => new Promise<never>(() => undefined),
    },
  },
  // The spinner moves; the state is asserted, not photographed.
  tags: ['viewport-320', 'skip-visual'],
  // The header decides by its own width: narrow also where the test runner's window is wide.
  decorators: [
    (Story) => (
      <div style={{ inlineSize: '20rem' }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Kapitoly – menu: navigace a účet' }));
    await expect(await canvas.findByText('Načítám…')).toBeInTheDocument();
  },
};
