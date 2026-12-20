import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Pagination } from '../../../src/primitives/Pagination/Pagination';
import { paginationRange } from '../../../src/primitives/Pagination/paginationRange';

const labels = { navigation: 'Stránkování', previous: 'Předchozí', next: 'Další', page: (p: number) => `Strana ${p}` };
const shape = (page: number, count: number) =>
  paginationRange(page, count)
    .map((i) => (i.type === 'page' ? String(i.page) : '…'))
    .join(' ');

describe('paginationRange', () => {
  it('shows every page when they fit', () => {
    expect(shape(1, 1)).toBe('1');
    expect(shape(3, 7)).toBe('1 2 3 4 5 6 7');
  });

  it('collapses the far side with a gap and keeps a stable length', () => {
    expect(shape(1, 12)).toBe('1 2 3 4 5 … 12');
    expect(shape(6, 12)).toBe('1 … 5 6 7 … 12');
    expect(shape(12, 12)).toBe('1 … 8 9 10 11 12');
    expect(shape(4, 12)).toBe('1 2 3 4 5 … 12');
  });

  it('clamps an out-of-range page and handles no pages', () => {
    expect(shape(99, 12)).toBe(shape(12, 12));
    expect(paginationRange(1, 0)).toEqual([]);
  });
});

describe('Pagination', () => {
  it('is a named navigation with the current page marked and labelled controls', () => {
    render(<Pagination page={2} pageCount={3} labels={labels} />);
    expect(screen.getByRole('navigation', { name: 'Stránkování' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Strana 2' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'Strana 1' }).getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('button', { name: 'Předchozí' })).toBeTruthy();
  });

  it('disables previous on the first page and reports page changes', async () => {
    const onPageChange = vi.fn();
    render(<Pagination page={1} pageCount={3} labels={labels} onPageChange={onPageChange} />);
    expect((screen.getByRole('button', { name: 'Předchozí' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Další' }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it('renders links when pages have URLs (DS-02)', () => {
    render(<Pagination page={2} pageCount={3} labels={labels} hrefForPage={(p) => `?page=${p}`} />);
    expect(screen.getByRole('link', { name: 'Strana 3' }).getAttribute('href')).toBe('?page=3');
  });

  it('renders nothing for a single page', () => {
    const { container } = render(<Pagination page={1} pageCount={1} labels={labels} />);
    expect(container.innerHTML).toBe('');
  });
});
