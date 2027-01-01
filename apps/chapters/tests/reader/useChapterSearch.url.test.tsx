// @vitest-environment jsdom
// PV-11 (#53): a search snippet links to the reader with `?q=`; the in-chapter search takes the query from there
// once, as if the reader had typed it, and moves to its first occurrence in the subchapter on screen.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { occurrencesIn, STEP_CONTENT_ATTR, useChapterSearch } from '../../src/reader/useChapterSearch';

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

describe('useChapterSearch takes ?q= from the URL (PV-11)', () => {
  it('searches the query and makes the first occurrence in the current step the active one', async () => {
    const root = { current: chapterDom(['Úvod a chocholík'], ['Bez shody', 'CHOCHOLIK tady', 'a chocholík znovu']) };
    const onReveal = vi.fn();
    const { result } = renderHook(() => useChapterSearch(root, 1, onReveal, null), {
      wrapper: at('/chapters/c1?subchapter=h2&q=chocholik'),
    });
    await waitFor(() => expect(result.current.query).toBe('chocholik'));
    expect(result.current.occurrences).toEqual([{ step: 0 }, { step: 1 }, { step: 1 }]);
    expect(result.current.active).toBe(1);
    expect(onReveal).not.toHaveBeenCalled();
  });

  it('#1058: the word is only in another step: the first one becomes active and its step is shown', async () => {
    const root = { current: chapterDom(['nic'], ['chocholík'], ['chocholík']) };
    const onReveal = vi.fn();
    const { result } = renderHook(() => useChapterSearch(root, 0, onReveal, null), {
      wrapper: at('/chapters/c1?q=chocholik'),
    });
    await waitFor(() => expect(result.current.active).toBe(0));
    expect(onReveal).toHaveBeenCalledWith(1);
  });

  it('#1058: a word the text does not have (only the name does): no search; without the parameter neither', async () => {
    const root = { current: chapterDom(['chocholík'], ['nic']) };
    const onReveal = vi.fn();
    const { result } = renderHook(() => useChapterSearch(root, 1, onReveal, null), {
      wrapper: at('/chapters/c1?q=patella'),
    });
    expect(result.current.query).toBe('');
    expect(result.current.occurrences).toEqual([]);
    expect(onReveal).not.toHaveBeenCalled();
    cleanup();
    const plain = renderHook(() => useChapterSearch(root, 0, vi.fn(), null), { wrapper: at('/chapters/c1') });
    expect(plain.result.current.query).toBe('');
    expect(plain.result.current.occurrences).toEqual([]);
  });

  it('applied once: what the reader types afterwards is not overwritten by the URL', async () => {
    const root = { current: chapterDom(['chocholík trochanter']) };
    const { result, rerender } = renderHook(({ step }) => useChapterSearch(root, step, vi.fn(), null), {
      wrapper: at('/chapters/c1?q=chocholik'),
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
      wrapper: at('/chapters/c1?subchapter=h2&q=chocholik%20trochanter'),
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

  it('NIT-B: words only for ?q=; what the reader types in its own box is searched as one phrase', async () => {
    const root = { current: chapterDom(['Srdce a cévy', 'a tak dál, srdce a cévy znovu']) };
    expect(occurrencesIn(root.current, 'srdce a cévy').map((o) => o.range.toString())).toEqual([
      'Srdce a cévy',
      'srdce a cévy',
    ]);
    // from the URL: each word, so every "a" too (as the API and its snippets match)
    const { result } = renderHook(() => useChapterSearch(root, 0, vi.fn(), null), {
      wrapper: at('/chapters/c1?q=srdce%20a%20cevy'),
    });
    await waitFor(() => expect(result.current.query).toBe('srdce a cevy'));
    expect(result.current.occurrences).toHaveLength(9); // "a" also in "tak" and "dál"
    // typed by hand afterwards: the phrase only, no stray "a"
    act(() => result.current.setQuery('srdce a cévy'));
    await waitFor(() => expect(result.current.occurrences).toEqual([{ step: 0 }, { step: 0 }]));
  });
});

describe('the origin of a picture and the search (CH-069)', () => {
  it('is not searched, and does not stick to the caption', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<div data-step-content="0"><div><figure><figcaption><div>Lebka</div><div data-search-skip=""><p>Autor díla: Lebka</p></div></figcaption></figure></div></div>';
    expect(occurrencesIn(root, 'lebka')).toHaveLength(1);
    expect(occurrencesIn(root, 'lebkaautor')).toHaveLength(0);
  });
});
