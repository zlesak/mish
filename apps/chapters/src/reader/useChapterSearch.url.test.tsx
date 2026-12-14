// @vitest-environment jsdom
// PV-11 (#53): a search snippet links to the reader with `?hledat=`; the in-chapter search takes the query from there
// once, as if the reader had typed it, and moves to its first occurrence in the subchapter on screen.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { occurrencesIn, STEP_CONTENT_ATTR, useChapterSearch } from './useChapterSearch';

/** Steps as the reader renders them: a holder per step, one wrapper, a child per block. */
function chapterDom(...steps: string[][]): HTMLElement {
  const root = document.createElement('div');
  steps.forEach((blocks, step) => {
    const holder = document.createElement('section');
    holder.setAttribute(STEP_CONTENT_ATTR, String(step));
    const wrapper = document.createElement('div');
    for (const text of blocks) {
      const p = document.createElement('p');
      p.textContent = text;
      wrapper.append(p);
    }
    holder.append(wrapper);
    root.append(holder);
  });
  document.body.append(root);
  return root;
}

const at =
  (url: string) =>
  ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>;

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('useChapterSearch takes ?hledat= from the URL (PV-11)', () => {
  it('searches the query and makes the first occurrence in the current step the active one', async () => {
    const root = { current: chapterDom(['Úvod a chocholík'], ['Bez shody', 'CHOCHOLIK tady', 'a chocholík znovu']) };
    const onReveal = vi.fn();
    const { result } = renderHook(() => useChapterSearch(root, 1, onReveal, null), {
      wrapper: at('/chapters/c1?podkapitola=h2&hledat=chocholik'),
    });
    await waitFor(() => expect(result.current.query).toBe('chocholik'));
    expect(result.current.occurrences).toEqual([{ step: 0 }, { step: 1 }, { step: 1 }]);
    expect(result.current.active).toBe(1);
    expect(onReveal).not.toHaveBeenCalled();
  });

  it('no occurrence in the current step: the query is set, nothing is active; without the parameter nothing happens', async () => {
    const root = { current: chapterDom(['chocholík'], ['nic']) };
    const { result } = renderHook(() => useChapterSearch(root, 1, vi.fn(), null), {
      wrapper: at('/chapters/c1?hledat=chocholik'),
    });
    await waitFor(() => expect(result.current.occurrences).toHaveLength(1));
    expect(result.current.active).toBeNull();
    cleanup();
    const plain = renderHook(() => useChapterSearch(root, 0, vi.fn(), null), { wrapper: at('/chapters/c1') });
    expect(plain.result.current.query).toBe('');
    expect(plain.result.current.occurrences).toEqual([]);
  });

  it('applied once: what the reader types afterwards is not overwritten by the URL', async () => {
    const root = { current: chapterDom(['chocholík trochanter']) };
    const { result, rerender } = renderHook(({ step }) => useChapterSearch(root, step, vi.fn(), null), {
      wrapper: at('/chapters/c1?hledat=chocholik'),
      initialProps: { step: 0 },
    });
    await waitFor(() => expect(result.current.query).toBe('chocholik'));
    result.current.setQuery('trochanter');
    rerender({ step: 0 });
    await waitFor(() => expect(result.current.query).toBe('trochanter'));
    rerender({ step: 0 });
    expect(result.current.query).toBe('trochanter');
  });

  it('DEVCR MINOR-1: a query of several words highlights each word, as the API and the snippets match them', async () => {
    const root = {
      current: chapterDom(['Úvod o trochanteru'], ['Chocholík a dál', 'velký trochanter a malý CHOCHOLIK']),
    };
    const { result } = renderHook(() => useChapterSearch(root, 1, vi.fn(), null), {
      wrapper: at('/chapters/c1?podkapitola=h2&hledat=chocholik%20trochanter'),
    });
    await waitFor(() => expect(result.current.query).toBe('chocholik trochanter'));
    // reading order: step 0 "trochanter", step 1 "Chocholík", "trochanter", "CHOCHOLIK"
    expect(result.current.occurrences).toEqual([{ step: 0 }, { step: 1 }, { step: 1 }, { step: 1 }]);
    expect(result.current.active).toBe(1);
    const ranges = occurrencesIn(root.current, 'chocholik trochanter', 'words').map((o) => o.range.toString());
    expect(ranges).toEqual(['trochanter', 'Chocholík', 'trochanter', 'CHOCHOLIK']);
    // overlapping words are one occurrence, not two
    expect(
      occurrencesIn(chapterDom(['trochanterem']), 'trochanter chanter', 'words').map((o) => o.range.toString()),
    ).toEqual(['trochanter']);
  });

  it('NIT-B: words only for ?hledat=; what the reader types in its own box is searched as one phrase', async () => {
    const root = { current: chapterDom(['Srdce a cévy', 'a tak dál, srdce a cévy znovu']) };
    expect(occurrencesIn(root.current, 'srdce a cévy').map((o) => o.range.toString())).toEqual([
      'Srdce a cévy',
      'srdce a cévy',
    ]);
    // from the URL: each word, so every "a" too (as the API and its snippets match)
    const { result } = renderHook(() => useChapterSearch(root, 0, vi.fn(), null), {
      wrapper: at('/chapters/c1?hledat=srdce%20a%20cevy'),
    });
    await waitFor(() => expect(result.current.query).toBe('srdce a cevy'));
    expect(result.current.occurrences).toHaveLength(9); // "a" also in "tak" and "dál"
    // typed by hand afterwards: the phrase only, no stray "a"
    act(() => result.current.setQuery('srdce a cévy'));
    await waitFor(() => expect(result.current.occurrences).toEqual([{ step: 0 }, { step: 0 }]));
  });
});
