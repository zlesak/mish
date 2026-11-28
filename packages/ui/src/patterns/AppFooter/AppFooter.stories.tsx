import type { Meta, StoryObj } from '@storybook/react';
import { footerProps } from '../../../.storybook/fixtures';
import { AppFooter } from './AppFooter';

const meta = {
  title: 'Patterns/AppFooter',
  component: AppFooter,
  args: footerProps,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof AppFooter>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const WithoutMeta: Story = { args: { meta: undefined } };
