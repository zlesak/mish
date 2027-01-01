// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAGE_TITLE_ID } from '@mish/ui/page';
import { ListingBody, type ListingBodyProps } from '../src/ListingBody';

const answer = (total: number, count: number) => ({
  data: { total, elements: Array.from({ length: count }, (_, i) => i) },
  error: null,
  isError: false,
  isPending: false,
  refetch: () => Promise.resolve({ isError: false }),
});
const failed = (refetch = () => Promise.resolve({ isError: true })) => ({
  data: undefined,
  error: 'down',
  isError: true,
  isPending: false,
  refetch,
});

function body(over: Partial<ListingBodyProps>) {
  const props: ListingBodyProps = {
    query: answer(45, 20),
    page: 2,
    pageSize: 20,
    pageHref: (n) => `?page=${n}`,
    error: { title: 'Failed', retry: 'Again', message: (error) => `why: ${String(error)}` },
    loading: { label: 'Loading', rows: 3 },
    empty: 'Nothing here',
    range: ({ from, to, total }) => `${from}-${to} of ${total}`,
    pagination: { navigation: 'Pages', previous: 'Previous', next: 'Next', page: (n) => `Page ${n}` },
    children: 'the rows',
    ...over,
  };
  return (
    <MemoryRouter>
      <h1 id={PAGE_TITLE_ID} tabIndex={-1}>
        Things
      </h1>
      <ListingBody {...props} />
    </MemoryRouter>
  );
}

afterEach(() => cleanup());

describe('ListingBody', () => {
  it('the rows with the range and the page links; one page has no links', () => {
    const view = render(body({}));
    expect(view.container.textContent).toContain('the rows');
    expect(screen.getByText('21-40 of 45')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Pages' })).toBeTruthy();
    view.rerender(body({ query: answer(2, 2), page: 1 }));
    expect(screen.getByText('1-2 of 2')).toBeTruthy();
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('loading, then empty; `instead` stands in for everything', () => {
    const view = render(body({ query: { ...answer(0, 0), data: undefined, isPending: true } }));
    expect(screen.getByText('Loading')).toBeTruthy();
    view.rerender(body({ query: answer(0, 0) }));
    expect(screen.getByText('Nothing here')).toBeTruthy();
    view.rerender(body({ instead: 'Gone' }));
    expect(screen.getByText('Gone')).toBeTruthy();
    expect(view.container.textContent).not.toContain('the rows');
  });

  it('a page past the end leads to the last one; without `pastEnd` it is empty', () => {
    const pastEnd = { title: 'Past the end', text: 'Not here', link: (n: number) => `Go to ${n}` };
    const view = render(body({ query: answer(45, 0), page: 9, pastEnd }));
    expect(screen.getByRole('link', { name: 'Go to 3' }).getAttribute('href')).toBe('/?page=3');
    view.rerender(body({ query: answer(45, 0), page: 9 }));
    expect(screen.getByText('Nothing here')).toBeTruthy();
  });

  it('no items at all is empty, not past the end', () => {
    const pastEnd = { title: 'Past the end', text: 'Not here', link: (n: number) => `Go to ${n}` };
    render(body({ query: answer(0, 0), pastEnd }));
    expect(screen.getByText('Nothing here')).toBeTruthy();
    expect(screen.queryByText('Past the end')).toBeNull();
  });

  it('an answer without a list (a page of a proxy with 200) is empty, not a crash', () => {
    const data = {} as { total: number; elements: number[] };
    render(body({ query: { ...answer(0, 0), data } }));
    expect(screen.getByText('Nothing here')).toBeTruthy();
  });

  it('without `range` there are only the page links', () => {
    const view = render(body({ range: undefined }));
    expect(screen.getByRole('navigation', { name: 'Pages' })).toBeTruthy();
    expect(view.container.querySelector('p')).toBeNull();
  });

  it('a retry that brings the data puts the keyboard on the page title', async () => {
    const refetch = vi.fn(() => Promise.resolve({ isError: false }));
    const view = render(body({ query: failed(refetch) }));
    expect(screen.getByText('why: down')).toBeTruthy();
    const again = screen.getByRole('button', { name: 'Again' });
    again.focus();
    fireEvent.click(again);
    expect(refetch).toHaveBeenCalledOnce();
    view.rerender(body({}));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading')));
  });
});
