import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

/** A list that keeps its page like the app's: in its own state, or in the URL behind links the shell routes. */
function Paged({ start, links }: { start: number; links: boolean }) {
  const [page, setPage] = useState(start);
  // As the shell's useLinkNavigation: one listener on the document; a click it does not see loads the page anew.
  useEffect(() => {
    const route = (event: MouseEvent) => {
      const anchor = (event.target as Element).closest('a[href]');
      if (!anchor || event.defaultPrevented) return;
      event.preventDefault();
      setPage(Number(anchor.getAttribute('href')!.slice('?page='.length)));
    };
    document.addEventListener('click', route);
    return () => document.removeEventListener('click', route);
  }, []);
  return (
    <>
      <h1 id="page-title" tabIndex={-1}>
        Seznam
      </h1>
      <button type="button" onClick={() => setPage(3)}>
        jinudy
      </button>
      <Pagination
        page={page}
        pageCount={3}
        labels={labels}
        {...(links ? { hrefForPage: (p: number) => `?page=${p}` } : { onPageChange: setPage })}
      />
    </>
  );
}

describe.each([false, true])('#756: the keyboard over a change of the page (links: %s)', (links) => {
  const role = links ? 'link' : 'button';
  const press = async (start: number, name: string) => {
    render(<Paged start={start} links={links} />);
    screen.getByRole(role, { name }).focus();
    await userEvent.keyboard('{Enter}');
  };

  it.each([
    [2, 'Další', 'Předchozí'],
    [2, 'Předchozí', 'Další'],
  ])('from page %s "%s" reaches the end: the focus goes to "%s"', async (start, pressed, other) => {
    await press(start, pressed);
    expect(document.activeElement).toBe(screen.getByRole(role, { name: other }));
  });

  it('stays on "Další" while there is a next page', async () => {
    await press(1, 'Další');
    expect(document.activeElement).toBe(screen.getByRole(role, { name: 'Další' }));
  });

  it('stays on a pressed page number, now the current one', async () => {
    await press(1, 'Strana 2');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Strana 2' }));
  });
});

describe.each([false, true])('#756: a page changed from the pagination starts at the list (links: %s)', (links) => {
  const role = links ? 'link' : 'button';
  const heading = () => screen.getByRole('heading', { name: 'Seznam' });
  let scrollY = 0;

  /** As a browser with `nearest`: a heading above the view is brought into it, a visible one moves nothing. */
  const list = (start: number, scrolled: number) => {
    scrollY = scrolled;
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollY });
    render(<Paged start={start} links={links} />);
    const bring = vi.fn(() => {
      scrollY = 0;
    });
    heading().scrollIntoView = bring;
    return bring;
  };
  afterEach(() => {
    Reflect.deleteProperty(window, 'scrollY');
  });

  it('scrolled down: the heading comes into view and takes the focus from the keyboard', async () => {
    const bring = list(1, 900);
    screen.getByRole(role, { name: 'Další' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(bring).toHaveBeenCalledWith({ block: 'nearest', behavior: 'instant' });
    expect(document.activeElement).toBe(heading());
  });

  it('scrolled down, pressed without the focus: scrolls, focus stays where it was', () => {
    const bring = list(1, 900);
    fireEvent.click(screen.getByRole(role, { name: 'Další' }));
    expect(bring).toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it('a change of the page from elsewhere (Back) scrolls nothing', async () => {
    const bring = list(1, 900);
    await userEvent.click(screen.getByRole('button', { name: 'jinudy' }));
    expect(bring).not.toHaveBeenCalled();
  });
});

describe('#756: a modified click opens elsewhere', () => {
  it.each([{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }])(
    'and a later change of the page moves no focus (%o)',
    (modifier) => {
      const { rerender } = render(<Pagination page={1} pageCount={3} labels={labels} hrefForPage={(p) => `#${p}`} />);
      const link = screen.getByRole('link', { name: 'Strana 2' });
      link.focus();
      link.addEventListener('click', (event) => event.preventDefault());
      fireEvent.click(link, modifier);
      rerender(<Pagination page={2} pageCount={3} labels={labels} hrefForPage={(p) => `#${p}`} />);
      expect(document.activeElement).toBe(document.body);
    },
  );
});

describe('#764: a press that disables its own arrow', () => {
  function Buttons() {
    const [page, setPage] = useState(2);
    return <Pagination page={page} pageCount={3} labels={labels} onPageChange={setPage} />;
  }

  // A mouse press reaches the control before it takes the focus: the focus must still not be left on <body>.
  it('moves the focus to the other arrow', async () => {
    // jsdom's window has it, the test's global scope does not.
    vi.stubGlobal('scrollY', 0);
    const user = userEvent.setup();
    render(<Buttons />);
    await user.click(screen.getByRole('button', { name: 'Další' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Předchozí' }));
  });
});
