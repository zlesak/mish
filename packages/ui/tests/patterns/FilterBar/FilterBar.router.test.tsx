// DEVCR M2-3-1: the filter bar under the shell's real router. react-router 7 wraps every navigation in
// React.startTransition (BrowserRouter default), so a search box controlled by the URL would jump its caret to the
// end, and keys typed before the router re-renders would each add a history entry.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, useSearchParams } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilterBar } from '../../../src/patterns/FilterBar/FilterBar';
import { useFilterState } from '../../../src/patterns/FilterBar/useFilterState';

const schema = {
  q: { kind: 'text' },
  scope: { kind: 'enum', values: ['all', 'mine'], defaultValue: 'all' },
} as const;

function RouterBar() {
  const { values, update, clear } = useFilterState(schema, useSearchParams());
  return (
    <FilterBar
      label="Hledat a filtrovat modely"
      search={{ label: 'Hledat modely', value: values.q, onChange: (q) => update({ q }, { typing: true }) }}
      scope={{
        label: 'Zobrazit',
        value: values.scope,
        options: [
          { id: 'all', label: 'Vše' },
          { id: 'mine', label: 'Moje' },
        ],
        onChange: (scope) => update({ scope: scope as 'all' | 'mine' }),
      }}
      resultCount="Nalezeno 3 modely"
      chips={
        values.q ? [{ id: 'q', label: values.q, removeLabel: 'Odebrat hledání', onRemove: () => clear(['q']) }] : []
      }
    />
  );
}

const q = () => new URLSearchParams(window.location.search).get('q');

describe('FilterBar with react-router BrowserRouter (transitions on)', () => {
  beforeEach(() => window.history.replaceState(null, '', '/models?q=femur&utm=x'));
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it('editing in the middle of the text keeps the caret', async () => {
    const user = userEvent.setup();
    render(
      <BrowserRouter>
        <RouterBar />
      </BrowserRouter>,
    );
    const input = screen.getByRole<HTMLInputElement>('searchbox');
    expect(input.value).toBe('femur');
    input.focus();
    input.setSelectionRange(2, 2);
    await user.keyboard('X');
    expect(input.selectionStart).toBe(3);
    await user.keyboard('Y');
    await waitFor(() => expect(q()).toBe('feXYmur'));
    expect(input.value).toBe('feXYmur');
    expect(input.selectionStart).toBe(4);
  });

  it('fast typing (keys before the router re-renders) is one history entry; Back restores the search', async () => {
    window.history.replaceState(null, '', '/models?utm=x');
    render(
      <BrowserRouter>
        <RouterBar />
      </BrowserRouter>,
    );
    const input = screen.getByRole<HTMLInputElement>('searchbox');
    const pushed = vi.spyOn(window.history, 'pushState');
    act(() => {
      for (const text of ['f', 'fe', 'fem', 'femu', 'femur']) fireEvent.change(input, { target: { value: text } });
    });
    await waitFor(() => expect(q()).toBe('femur'));
    expect(input.value).toBe('femur');
    expect(pushed).toHaveBeenCalledTimes(1);

    // A choice right after typing (router possibly behind) keeps the typed text and is its own entry.
    act(() => screen.getByRole('button', { name: 'Moje' }).click());
    await waitFor(() => expect(window.location.search).toBe('?utm=x&q=femur&scope=mine'));
    expect(pushed).toHaveBeenCalledTimes(2);

    act(() => window.history.back());
    await waitFor(() => expect(window.location.search).toBe('?utm=x&q=femur'));
    act(() => window.history.back());
    await waitFor(() => expect(input.value).toBe(''));
    expect(q()).toBeNull();
  });

  it('an outside change of the URL (chip removed, Back) replaces the text being edited', async () => {
    const user = userEvent.setup();
    render(
      <BrowserRouter>
        <RouterBar />
      </BrowserRouter>,
    );
    const input = screen.getByRole<HTMLInputElement>('searchbox');
    await user.click(screen.getByRole('button', { name: 'Odebrat hledání' }));
    await waitFor(() => expect(input.value).toBe(''));
    await user.type(input, 'tibia');
    await waitFor(() => expect(q()).toBe('tibia'));
    act(() => window.history.back());
    await waitFor(() => expect(input.value).toBe(''));
    act(() => window.history.back());
    await waitFor(() => expect(input.value).toBe('femur'));
  });
});
