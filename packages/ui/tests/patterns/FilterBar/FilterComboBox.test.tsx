// #283: the multi-value filter field with search: typing filters the options (ignoring case and diacritics), picking and
// removing keep the other values, the keyboard works, and a value the options do not know (a shared link) is kept.
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilterComboBox, type FilterComboBoxProps } from '../../../src/patterns/FilterBar/FilterComboBox';

const authors = [
  { id: 'u1', label: 'Alžběta Černá' },
  { id: 'u2', label: 'Dana Nováková' },
  { id: 'u3', label: 'Erik Šimek' },
];

const texts = {
  label: 'Autor',
  placeholder: 'Hledat…',
  emptyLabel: 'Nic nenalezeno',
  selectedCount: (count: number) => `Vybráno: ${count}`,
};

afterEach(cleanup);

/** The field the way a listing uses it: `values` is the owner's state, `onChange` is spied. */
function Harness(props: Partial<FilterComboBoxProps> & { initial?: string[]; spy?: (values: string[]) => void }) {
  const { initial = [], spy, ...rest } = props;
  const [values, setValues] = useState(initial);
  return (
    <FilterComboBox
      {...texts}
      options={authors}
      values={values}
      onChange={(next) => {
        setValues(next);
        spy?.(next);
      }}
      {...rest}
    />
  );
}

const input = () => screen.getByRole('combobox', { name: texts.label });
const placeholder = () => input().getAttribute('placeholder');
/** The options of the open list in their order (not picked first, picked after them). */
const listed = async () => (await screen.findAllByRole('option')).map((o) => o.textContent);

describe('FilterComboBox', () => {
  it('is a combobox with a listbox of all options on focus, and the placeholder', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(input().getAttribute('placeholder')).toBe('Hledat…');
    await user.click(input());
    const list = await screen.findByRole('listbox');
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(authors.map((a) => a.label));
  });

  it.each([
    ['cerna', ['Alžběta Černá']],
    ['ŠIMEK', ['Erik Šimek']],
    ['nova', ['Dana Nováková']],
    ['  dana   nov  ', ['Dana Nováková']],
  ])('typing "%s" filters the options ignoring case and diacritics', async (typed, expected) => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(input(), typed);
    const list = await screen.findByRole('listbox');
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(expected);
  });

  it('says "Nic nenalezeno" when nothing matches', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(input(), 'zzz');
    expect(await screen.findByText(texts.emptyLabel)).toBeTruthy();
    // React Aria renders the empty state as the one (disabled) row of the list: nothing of the options is in it.
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([texts.emptyLabel]);
  });

  it('picks with the mouse: the box is cleared and shows the count, onChange gets the list', async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await user.type(input(), 'erik');
    await user.click(await screen.findByRole('option', { name: 'Erik Šimek' }));
    expect(spy).toHaveBeenLastCalledWith(['u3']);
    // The list closes after a pick, so the count is reachable (an open list hides the rest of the page).
    expect(screen.queryByRole('listbox')).toBeNull();
    expect((input() as HTMLInputElement).value).toBe('');
    await user.click(input());
    await user.click(await screen.findByRole('option', { name: 'Alžběta Černá' }));
    expect(spy).toHaveBeenLastCalledWith(['u3', 'u1']);
    expect(placeholder()).toBe('Vybráno: 2');
    expect(screen.getByRole('status').textContent).toBe('Vybráno: 2');
  });

  it('picking a picked option again removes it', async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness initial={['u1', 'u2']} spy={spy} />);
    await user.click(input());
    await user.click(await screen.findByRole('option', { name: 'Alžběta Černá' }));
    expect(spy).toHaveBeenLastCalledWith(['u2']);
    expect(placeholder()).toBe('Vybráno: 1');
  });

  it('lists the not picked options first and the picked ones after them', async () => {
    const user = userEvent.setup();
    render(<Harness initial={['u1', 'u2']} />);
    await user.click(input());
    expect(await listed()).toEqual(['Erik Šimek', 'Alžběta Černá', 'Dana Nováková']);
  });

  it('keyboard: arrows and Enter pick, Escape closes the list', async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    await user.tab();
    expect(document.activeElement).toBe(input());
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(spy).toHaveBeenLastCalledWith(['u2']);
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('{ArrowDown}');
    expect(screen.queryByRole('listbox')).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('a value the options do not know is kept and counted', async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    render(<Harness initial={['gone', 'u1']} spy={spy} />);
    expect(placeholder()).toBe('Vybráno: 2');
    await user.click(input());
    await user.click(await screen.findByRole('option', { name: 'Dana Nováková' }));
    expect(spy).toHaveBeenLastCalledWith(['gone', 'u1', 'u2']);
  });

  it('a new `values` from outside (Back, a removed chip in the bar) replaces what the field shows', () => {
    const { rerender } = render(
      <FilterComboBox {...texts} options={authors} values={['u1']} onChange={() => undefined} />,
    );
    expect(placeholder()).toBe('Vybráno: 1');
    rerender(<FilterComboBox {...texts} options={authors} values={[]} onChange={() => undefined} />);
    expect(placeholder()).toBe('Hledat…');
  });

  it('server search: every change of the text is reported, a picked name survives a new answer', async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    const { rerender } = render(
      <FilterComboBox {...texts} options={authors} values={[]} onChange={() => undefined} onSearch={onSearch} />,
    );
    await user.type(input(), 'ab');
    expect(onSearch.mock.calls.map(([text]) => text)).toEqual(['a', 'ab']);
    // The server searches the names by the same rule, so what cannot match is left out before its answer (#910).
    expect(within(await screen.findByRole('listbox')).getByText(texts.emptyLabel)).toBeTruthy();
    rerender(
      <FilterComboBox {...texts} options={authors} values={['u2']} onChange={() => undefined} onSearch={onSearch} />,
    );
    expect(placeholder()).toBe('Vybráno: 1');
    rerender(
      <FilterComboBox
        {...texts}
        options={[authors[0]!]}
        values={['u2']}
        onChange={() => undefined}
        onSearch={onSearch}
      />,
    );
    expect(placeholder()).toBe('Vybráno: 1');
  });

  it('shows the loading text instead of "Nic nenalezeno" while the server answers', async () => {
    const user = userEvent.setup();
    render(
      <FilterComboBox
        {...texts}
        options={[]}
        values={[]}
        onChange={() => undefined}
        onSearch={() => undefined}
        isLoading
        loadingLabel="Hledám…"
      />,
    );
    await user.click(input());
    expect((await screen.findAllByText('Hledám…')).length).toBeGreaterThan(0);
    expect(screen.queryByText(texts.emptyLabel)).toBeNull();
  });
});

describe('#719 FilterComboBox with a part of a longer list', () => {
  it('shows the note in the open list and says it in a status that stays outside the hidden page', async () => {
    const user = userEvent.setup();
    const note = 'Zobrazeno 3 z 65';
    render(<Harness onSearch={() => undefined} note={note} />);
    expect(screen.queryByText(note)).toBeNull();
    await user.click(input());
    await screen.findByRole('listbox');
    const shown = screen.getAllByText(note);
    const status = shown.map((e) => e.closest('[role="status"]')).find(Boolean)!;
    expect(status.closest('[aria-hidden="true"], [inert]')).toBeNull();
    expect(shown.some((e) => !e.closest('[role="status"]'))).toBe(true);
    await user.keyboard('{Escape}');
    expect(screen.queryByText(note)).toBeNull();
  });
});

// #910: the list must not change under a pointer while the server's answer is on the way.
describe('#910 FilterComboBox while the server answers', () => {
  const server = (options: { id: string; label: string }[], extra: Parameters<typeof Harness>[0] = {}) => (
    <Harness options={options} onSearch={() => undefined} loadingLabel="Hledám…" {...extra} />
  );

  it('narrows the list at once, before the answer to the typed text', async () => {
    const user = userEvent.setup();
    render(server(authors));
    await user.click(input());
    await user.keyboard('simek');
    expect(await listed()).toEqual(['Erik Šimek']);
  });

  it('keeps the shown rows in their places when the answer adds others, and selects the pressed one', async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    const { rerender } = render(server(authors.slice(1), { spy }));
    await user.click(input());
    await user.keyboard('ov');
    expect(await listed()).toEqual(['Dana Nováková']);
    const row = screen.getByRole('option', { name: 'Dana Nováková' });
    await user.pointer({ keys: '[MouseLeft>]', target: row });
    // The request is on the way (no data), then the answer comes with a name that sorts first.
    rerender(server([], { spy }));
    expect(await listed()).toEqual(['Dana Nováková']);
    rerender(server([{ id: 'u0', label: 'Adam Novotný' }, authors[1]!], { spy }));
    expect(await listed()).toEqual(['Dana Nováková', 'Adam Novotný']);
    await user.pointer({ keys: '[/MouseLeft]', target: row });
    expect(spy).toHaveBeenLastCalledWith(['u2']);
  });

  it('adds what an answer brings below the shown rows, the picked too, and orders again on the next key', async () => {
    const user = userEvent.setup();
    const picked = { initial: ['u2'] };
    const { rerender } = render(server([authors[1]!], picked));
    await user.click(input());
    await user.keyboard('a');
    rerender(server([authors[0]!, authors[1]!], picked));
    expect(await listed()).toEqual(['Dana Nováková', 'Alžběta Černá']);
    await user.keyboard('{Backspace}');
    expect(await listed()).toEqual(['Alžběta Černá', 'Dana Nováková']);
  });

  it('picks with Enter the row the keyboard is on, also after the answer', async () => {
    const user = userEvent.setup();
    const spy = vi.fn();
    const { rerender } = render(server([authors[1]!], { spy }));
    await user.click(input());
    await user.keyboard('a{ArrowDown}');
    rerender(server([authors[0]!, authors[1]!], { spy }));
    await user.keyboard('{Enter}');
    expect(spy).toHaveBeenLastCalledWith(['u2']);
  });

  /** A caller as the listings are: the typed text is pending until `answered` catches up, in the same render. */
  function Caller({ answered, ...answer }: { answered: string } & Parameters<typeof Harness>[0]) {
    const [typed, setTyped] = useState('');
    return <Harness {...answer} onSearch={setTyped} isLoading={typed !== answered} />;
  }

  it('lists by name again after the text is cleared, with the answer on the way and after it', async () => {
    const user = userEvent.setup();
    const all = authors.slice(0, 2);
    const { rerender } = render(<Caller answered="" options={all} />);
    await user.click(input());
    await user.keyboard('simek');
    rerender(<Caller answered="simek" options={[authors[2]!]} />);
    await user.clear(input());
    // The pause: the options are still the answer to the searched text.
    expect(await listed()).toEqual(['Alžběta Černá', 'Dana Nováková']);
    rerender(<Caller answered="" options={all} />);
    expect(await listed()).toEqual(['Alžběta Černá', 'Dana Nováková']);
  });

  it('keeps the note of the list without a text while the cleared text is on the way', async () => {
    const user = userEvent.setup();
    const note = 'Zobrazeno 2 z 304';
    const all = authors.slice(0, 2);
    const { rerender } = render(<Caller answered="" options={all} note={note} />);
    await user.click(input());
    await user.keyboard('simek');
    rerender(<Caller answered="simek" options={[authors[2]!]} />);
    await user.clear(input());
    expect(screen.getAllByText(note).length).toBeGreaterThan(0);
  });

  it('keeps the list by name when the text is cleared before anything was answered without one', async () => {
    const user = userEvent.setup();
    render(server([authors[2]!, authors[0]!], { isLoading: true }));
    await user.click(input());
    expect(await listed()).toEqual(['Alžběta Černá', 'Erik Šimek']);
  });

  it('offers the answer alone without a text: no row seen earlier, no value that was unpicked', async () => {
    const user = userEvent.setup();
    const raw = { id: 'gone', label: 'gone' };
    const { rerender } = render(server([...authors.slice(0, 2), raw], { initial: ['gone'] }));
    await user.click(input());
    await user.click(screen.getByRole('option', { name: 'gone' }));
    rerender(server(authors.slice(0, 2)));
    await user.click(input());
    expect(await listed()).toEqual(['Alžběta Černá', 'Dana Nováková']);
  });

  it('orders a server list by the folded name, as the server does', async () => {
    const user = userEvent.setup();
    const names = ['Čáp', 'b 10', 'Dub', 'b 9', 'alfa'];
    render(server(names.map((label) => ({ id: label, label }))));
    await user.click(input());
    expect(await listed()).toEqual(['alfa', 'b 10', 'b 9', 'Čáp', 'Dub']);
  });

  it('says once that it is searching while nothing matches yet', async () => {
    const user = userEvent.setup();
    const { rerender } = render(server(authors, { isLoading: true }));
    await user.click(input());
    await user.keyboard('zzz');
    const said = () => screen.queryAllByText('Hledám…').filter((e) => e.closest('[role="status"]'));
    expect(said()).toHaveLength(1);
    rerender(server([], { isLoading: false }));
    expect(said()).toHaveLength(0);
    expect(screen.getByText(texts.emptyLabel)).toBeTruthy();
  });
});
