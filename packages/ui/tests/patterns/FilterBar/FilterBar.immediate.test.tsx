// #253: the filter bar applies every change at once (search and dates debounced), has no "Zobrazit N" / "Zrušit filtry
// v panelu" buttons, takes several values per filter (a repeated URL parameter, one chip per value) and never moves the
// focus while the user types, picks or sorts.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { BrowserRouter, useSearchParams } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FilterBar,
  FilterMultiSelect,
  useDebouncedDraft,
  type FilterChip,
} from '../../../src/patterns/FilterBar/FilterBar';
import {
  countActive,
  MAX_FILTER_VALUES,
  parseFilters,
  writeFilters,
} from '../../../src/patterns/FilterBar/filterState';
import { useFilterState } from '../../../src/patterns/FilterBar/useFilterState';

const schema = {
  q: { kind: 'text' },
  author: { kind: 'values' },
  sort: { kind: 'enum', values: ['name', 'updated'], defaultValue: 'name' },
} as const;

const authors = [
  { id: 'alice', label: 'Alice' },
  { id: 'dana', label: 'Dana' },
  { id: 'erik', label: 'Erik' },
];

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('multi-value fields in the URL (SRC-021)', () => {
  it('a repeated parameter is a list: read in order, without blanks and duplicates, at most MAX_FILTER_VALUES', () => {
    const many = Array.from({ length: MAX_FILTER_VALUES + 5 }, (_, i) => `author=u${i}`).join('&');
    expect(parseFilters(schema, new URLSearchParams('author=dana&author=&author=alice&author=dana')).author).toEqual([
      'dana',
      'alice',
    ]);
    expect(parseFilters(schema, new URLSearchParams(many)).author).toHaveLength(MAX_FILTER_VALUES);
    expect(parseFilters(schema, new URLSearchParams('')).author).toEqual([]);
  });

  it('writes one parameter per value, removes it when empty and keeps foreign parameters', () => {
    const next = writeFilters(schema, { author: ['alice', 'dana'] }, new URLSearchParams('utm=x&author=erik'));
    expect(next.toString()).toBe('utm=x&author=alice&author=dana');
    expect(writeFilters(schema, { author: [] }, next).toString()).toBe('utm=x');
    expect(countActive(schema, parseFilters(schema, next), ['author', 'sort'])).toBe(1);
  });
});

function ListingBar({ debounceMs = 300 }: { debounceMs?: number }) {
  const { values, update, clear } = useFilterState(schema, useSearchParams());
  const chips: FilterChip[] = values.author.map((id) => ({
    id: `author:${id}`,
    label: `Autor: ${authors.find((a) => a.id === id)?.label ?? id}`,
    removeLabel: `Odebrat filtr Autor: ${id}`,
    onRemove: () => update({ author: values.author.filter((a) => a !== id) }),
  }));
  if (values.q)
    chips.unshift({
      id: 'q',
      label: `Hledání: ${values.q}`,
      removeLabel: 'Odebrat hledání',
      onRemove: () => clear(['q']),
    });
  return (
    <FilterBar
      label="Hledat a filtrovat kapitoly"
      search={{
        label: 'Hledat kapitoly',
        value: values.q,
        debounceMs,
        onChange: (q) => update({ q }, { typing: true }),
      }}
      panel={{
        buttonLabel: 'Filtry',
        activeCount: values.author.length,
        activeCountLabel: (n) => `${n} aktivní`,
        children: (
          <FilterMultiSelect
            label="Autor"
            options={authors}
            values={values.author}
            onChange={(author) => update({ author })}
          />
        ),
      }}
      sort={{
        label: 'Řadit',
        value: values.sort,
        options: [
          { id: 'name', label: 'Název' },
          { id: 'updated', label: 'Naposledy upraveno' },
        ],
        onChange: (sort) => update({ sort: sort as 'name' | 'updated' }),
      }}
      resultCount="Nalezeno 3 kapitoly"
      chips={chips}
      clearAll={{ label: 'Zrušit všechny filtry', onClear: () => clear() }}
    />
  );
}

const renderBar = (props?: { debounceMs?: number }) =>
  render(
    <BrowserRouter>
      <ListingBar {...props} />
    </BrowserRouter>,
  );
const params = () => new URLSearchParams(window.location.search);

describe('FilterBar applies at once (#253)', () => {
  beforeEach(() => window.history.replaceState(null, '', '/chapters'));

  it('typing several characters keeps the focus (and the caret) in the search box', async () => {
    const user = userEvent.setup();
    renderBar({ debounceMs: 0 });
    const input = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Hledat kapitoly' });
    await user.click(input);
    for (const key of 'femur') {
      await user.keyboard(key);
      expect(document.activeElement).toBe(input);
    }
    await waitFor(() => expect(params().get('q')).toBe('femur'));
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(5);
  });

  it('the search is debounced: one URL write after the pause, the box shows every key at once', () => {
    vi.useFakeTimers();
    renderBar({ debounceMs: 300 });
    const input = screen.getByRole<HTMLInputElement>('searchbox');
    input.focus();
    const pushed = vi.spyOn(window.history, 'pushState');
    const replaced = vi.spyOn(window.history, 'replaceState');
    for (const text of ['k', 'ko', 'kos', 'kost']) {
      fireEvent.change(input, { target: { value: text } });
      act(() => {
        vi.advanceTimersByTime(100);
      });
    }
    expect(input.value).toBe('kost');
    expect(params().get('q')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(params().get('q')).toBe('kost');
    expect(pushed.mock.calls.length + replaced.mock.calls.length).toBe(1);
    expect(document.activeElement).toBe(input);
  });

  it('Enter writes the pending search at once (no reload, no wait)', async () => {
    vi.useFakeTimers();
    renderBar({ debounceMs: 300 });
    const input = screen.getByRole<HTMLInputElement>('searchbox');
    fireEvent.change(input, { target: { value: 'lebka' } });
    fireEvent.submit(input.closest('form')!);
    expect(params().get('q')).toBe('lebka');
  });

  it('the panel has no apply or "clear panel" button; a pick applies at once and keeps the focus on the checkbox', async () => {
    const user = userEvent.setup();
    renderBar();
    await user.click(screen.getByRole('button', { name: 'Filtry' }));
    expect(screen.queryByRole('button', { name: /Zobrazit/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /v panelu/ })).toBeNull();
    const group = screen.getByRole('group', { name: 'Autor' });
    expect(group.tagName).toBe('FIELDSET');
    const alice = screen.getByRole('checkbox', { name: 'Alice' });
    await user.click(alice);
    await user.click(screen.getByRole('checkbox', { name: 'Dana' }));
    expect(params().getAll('author')).toEqual(['alice', 'dana']);
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Dana' }));
    await user.click(alice);
    expect(params().getAll('author')).toEqual(['dana']);
  });

  it('one chip per value; removing one keeps the others and moves the focus to the neighbour chip', async () => {
    window.history.replaceState(null, '', '/chapters?author=alice&author=dana&author=erik');
    const user = userEvent.setup();
    renderBar();
    const list = screen.getByRole('list');
    expect(list.querySelectorAll('li')).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: 'Odebrat filtr Autor: dana' }));
    expect(params().getAll('author')).toEqual(['alice', 'erik']);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Odebrat filtr Autor: erik' })),
    );
  });

  it('sorting applies at once and keeps the focus on the select', async () => {
    const user = userEvent.setup();
    renderBar();
    const sort = screen.getByRole('combobox', { name: 'Řadit' });
    await user.selectOptions(sort, 'updated');
    expect(params().get('sort')).toBe('updated');
    expect(document.activeElement).toBe(sort);
  });

  it('the result count is a polite live region', () => {
    renderBar();
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toBe('Nalezeno 3 kapitoly');
  });
});

describe('FilterMultiSelect while the URL is behind (router transition)', () => {
  it('a tick shows at once although `values` has not changed yet; new `values` replace it', () => {
    const onChange = vi.fn();
    const { rerender } = render(<FilterMultiSelect label="Autor" options={authors} values={[]} onChange={onChange} />);
    const alice = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Alice' });
    fireEvent.click(alice);
    expect(onChange).toHaveBeenLastCalledWith(['alice']);
    expect(alice.checked).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dana' }));
    expect(onChange).toHaveBeenLastCalledWith(['alice', 'dana']);
    rerender(<FilterMultiSelect label="Autor" options={authors} values={['erik']} onChange={onChange} />);
    expect(alice.checked).toBe(false);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Erik' }).checked).toBe(true);
  });
});

describe('FilterBar stays backward compatible', () => {
  it('a panel that still passes applyLabel/clearLabel/onClear renders its footer as before', () => {
    const onClear = vi.fn();
    render(
      <FilterBar
        label="L"
        search={{ label: 'S', value: '', onChange: () => {} }}
        panel={{
          buttonLabel: 'Filtry',
          activeCount: 0,
          activeCountLabel: () => '',
          children: null,
          applyLabel: 'Zobrazit 9 modelů',
          clearLabel: 'Zrušit filtry v panelu',
          onClear,
          defaultOpen: true,
        }}
        resultCount="9"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Zrušit filtry v panelu' }));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Zobrazit 9 modelů' })).toBeTruthy();
  });

  it('without debounceMs every key goes out at once (the old behaviour)', () => {
    const onChange = vi.fn();
    render(<FilterBar label="L" search={{ label: 'S', value: '', onChange }} resultCount="0" />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'a' } });
    expect(onChange).toHaveBeenCalledWith('a');
  });
});

describe('useDebouncedDraft (date fields)', () => {
  function Field({ value, commit }: { value: string; commit: (v: string) => void }) {
    const [draft, setDraft] = useDebouncedDraft(value, commit, 400);
    return <input aria-label="Od" value={draft} onChange={(e) => setDraft(e.currentTarget.value)} />;
  }
  function Host({ commit }: { commit: (v: string) => void }) {
    const [value, setValue] = useState('');
    return (
      <>
        <Field
          value={value}
          commit={(v) => {
            commit(v);
            setValue(v);
          }}
        />
        <button type="button" onClick={() => setValue('2026-01-01')}>
          zvenku
        </button>
      </>
    );
  }

  it('shows each change at once, commits only the last one after the pause; an outside value replaces the draft', () => {
    vi.useFakeTimers();
    const commit = vi.fn();
    render(<Host commit={commit} />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Od' });
    for (const v of ['0002-03-01', '0020-03-01', '0202-03-01', '2026-03-01'])
      fireEvent.change(input, { target: { value: v } });
    expect(input.value).toBe('2026-03-01');
    expect(commit).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith('2026-03-01');
    fireEvent.click(screen.getByRole('button', { name: 'zvenku' }));
    expect(input.value).toBe('2026-01-01');
  });
});
