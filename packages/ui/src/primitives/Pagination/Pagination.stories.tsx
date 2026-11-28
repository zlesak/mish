import type { Meta, StoryObj } from '@storybook/react';
import { paginationLabels } from '../../../.storybook/fixtures';
import { Pagination } from './Pagination';

const meta = {
  title: 'Primitives/Pagination',
  component: Pagination,
  args: { page: 1, pageCount: 12, labels: paginationLabels },
} satisfies Meta<typeof Pagination>;
export default meta;
type Story = StoryObj<typeof meta>;

export const FirstPage: Story = {};
export const MiddlePage: Story = { args: { page: 6 } };
export const LastPage: Story = { args: { page: 12 } };
export const FewPages: Story = { args: { page: 2, pageCount: 3 } };
export const AsLinks: Story = { args: { page: 4, hrefForPage: (page) => `?page=${page}` } };
