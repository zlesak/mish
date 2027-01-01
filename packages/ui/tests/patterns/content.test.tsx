// M2-3 patterns: filter bar (#91), file list and drop zone (#44, #86), check panel, select dialog.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { CheckPanel } from '../../src/patterns/CheckPanel/CheckPanel';
import { DropZone, FileGroup } from '../../src/patterns/DropZone/DropZone';
import { FileList, FileRow } from '../../src/patterns/FileList/FileList';
import { FilterBar, FilterSelect, type FilterBarProps } from '../../src/patterns/FilterBar/FilterBar';
import { SelectDialog, normalizeForSearch } from '../../src/patterns/SelectDialog/SelectDialog';

const baseBar = (overrides: Partial<FilterBarProps> = {}): FilterBarProps => ({
  label: 'Hledat a filtrovat modely',
  search: { label: 'Hledat modely', value: '', onChange: () => {} },
  resultCount: 'Nalezeno 24 modelů',
  ...overrides,
});

describe('FilterBar', () => {
  it('is a search landmark with a labelled search box and a live result count', () => {
    render(<FilterBar {...baseBar()} />);
    const landmark = screen.getByRole('search', { name: 'Hledat a filtrovat modely' });
    expect(within(landmark).getByRole('searchbox', { name: 'Hledat modely' })).toBeTruthy();
    const status = within(landmark).getByRole('status');
    expect(status.textContent).toBe('Nalezeno 24 modelů');
    expect(status.getAttribute('aria-live')).toBe('polite');
  });

  it('shows the Vše / Moje switch only when it gets options, with aria-pressed', async () => {
    const onChange = vi.fn();
    const scope = {
      label: 'Zobrazit',
      value: 'all',
      onChange,
      options: [
        { id: 'all', label: 'Vše' },
        { id: 'mine', label: 'Moje' },
      ],
    };
    const { rerender } = render(<FilterBar {...baseBar({ scope: { ...scope, options: [] } })} />);
    expect(screen.queryByRole('group', { name: 'Zobrazit' })).toBeNull();
    rerender(<FilterBar {...baseBar({ scope })} />);
    const group = screen.getByRole('group', { name: 'Zobrazit' });
    expect(within(group).getByRole('button', { name: 'Vše' }).getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(within(group).getByRole('button', { name: 'Moje' }));
    expect(onChange).toHaveBeenCalledWith('mine');
  });

  it('the Filtry button controls the panel (aria-expanded/aria-controls); Escape closes it and returns focus', async () => {
    render(
      <FilterBar
        {...baseBar({
          panel: {
            buttonLabel: 'Filtry',
            activeCount: 2,
            activeCountLabel: (n) => `${n} aktivní`,
            applyLabel: 'Zobrazit 24 modelů',
            clearLabel: 'Zrušit všechny filtry',
            onClear: () => {},
            children: (
              <FilterSelect
                label="Stav"
                value="all"
                onChange={() => {}}
                options={[
                  { id: 'all', label: 'Vše' },
                  { id: 'draft', label: 'Koncepty' },
                ]}
              />
            ),
          },
        })}
      />,
    );
    const button = screen.getByRole('button', { name: 'Filtry 2 aktivní' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    const panel = document.getElementById(button.getAttribute('aria-controls') ?? '');
    expect(panel?.hidden).toBe(true);

    await userEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(panel?.hidden).toBe(false);
    await userEvent.click(screen.getByRole('combobox', { name: 'Stav' }));
    await userEvent.keyboard('{Escape}');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);

    await userEvent.click(button);
    await userEvent.click(screen.getByRole('button', { name: 'Zobrazit 24 modelů' }));
    expect(panel?.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it('NITs: Escape on the open Filtry button closes the panel; the panel is named; chips keep list semantics', async () => {
    render(
      <FilterBar
        {...baseBar({
          panel: {
            buttonLabel: 'Filtry',
            activeCount: 0,
            activeCountLabel: (n) => `${n} aktivní`,
            applyLabel: 'Zobrazit',
            clearLabel: 'Zrušit',
            onClear: () => {},
            children: null,
          },
          chips: [{ id: 'a', label: 'Moje', removeLabel: 'Odebrat filtr Moje', onRemove: () => {} }],
        })}
      />,
    );
    const button = screen.getByRole('button', { name: 'Filtry' });
    await userEvent.click(button);
    expect(screen.getByRole('group', { name: 'Filtry' }).id).toBe(button.getAttribute('aria-controls'));
    await userEvent.keyboard('{Escape}');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole('list').getAttribute('role')).toBe('list');
  });

  it('removing a chip moves focus to the next chip, then to the search box', async () => {
    function Bar() {
      const [chips, setChips] = useState(['Moje', 'Autor: alice']);
      return (
        <FilterBar
          {...baseBar({
            chips: chips.map((label) => ({
              id: label,
              label,
              removeLabel: `Odebrat filtr ${label}`,
              onRemove: () => setChips((all) => all.filter((c) => c !== label)),
            })),
            clearAll: { label: 'Zrušit vše', onClear: () => setChips([]) },
          })}
        />
      );
    }
    render(<Bar />);
    await userEvent.click(screen.getByRole('button', { name: 'Odebrat filtr Moje' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Odebrat filtr Autor: alice' }));
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    expect(screen.queryByRole('button', { name: 'Zrušit vše' })).toBeNull();
  });

  it('Enter in the search box does not submit (reload) the page', async () => {
    const onChange = vi.fn();
    render(<FilterBar {...baseBar({ search: { label: 'Hledat modely', value: '', onChange } })} />);
    const submit = vi.fn();
    screen.getByRole('search').addEventListener('submit', submit);
    await userEvent.type(screen.getByRole('searchbox'), 'f{Enter}');
    expect(onChange).toHaveBeenCalledWith('f');
    expect(submit.mock.calls[0]?.[0].defaultPrevented).toBe(true);
  });
});

describe('FileList', () => {
  it('shows status text, a progressbar while uploading and the error as an alert', () => {
    render(
      <FileList label="Soubory modelu">
        <FileRow name="femur.obj" typeLabel="OBJ" size="24,1 MB" status="clean" statusLabel="bez virů" />
        <FileRow
          name="femur_upony.jpg"
          typeLabel="JPG"
          size="5,8 MB"
          status="uploading"
          statusLabel="nahrávám"
          progress={{ label: 'Nahrávání femur_upony.jpg', value: 62, announcement: (p) => `${p} %` }}
        />
        <FileRow
          name="textury_navic.zip"
          typeLabel="ZIP"
          size="12 MB"
          status="blocked"
          statusLabel="zablokován"
          error="Soubor obsahuje škodlivý kód a byl zablokován."
          actions={<button type="button">Odebrat textury_navic.zip</button>}
        />
      </FileList>,
    );
    const rows = within(screen.getByRole('list', { name: 'Soubory modelu' })).getAllByRole('listitem');
    expect(rows[0]?.textContent).toContain('bez virů');
    expect(rows[1]?.getAttribute('aria-busy')).toBeNull();
    expect(
      within(rows[1]!).getByRole('progressbar', { name: 'Nahrávání femur_upony.jpg' }).getAttribute('aria-valuenow'),
    ).toBe('62');
    expect(within(rows[2]!).getByRole('alert').textContent).toBe('Soubor obsahuje škodlivý kód a byl zablokován.');
  });
});

describe('#241 FileRow anchor and highlight ("Přejít na soubor")', () => {
  it('a row with an id takes the focus programmatically only and can be marked; without one it stays plain', () => {
    render(
      <FileList label="Soubory">
        <FileRow id="row-1" highlighted name="femur.obj" typeLabel="OBJ" size="1 MB" />
        <FileRow name="a.jpg" typeLabel="JPG" size="1 MB" />
      </FileList>,
    );
    const [marked, plain] = within(screen.getByRole('list', { name: 'Soubory' })).getAllByRole('listitem');
    expect(marked!.id).toBe('row-1');
    expect(marked!.tabIndex).toBe(-1);
    expect(marked!.hasAttribute('data-highlighted')).toBe(true);
    marked!.focus();
    expect(document.activeElement).toBe(marked);
    expect(plain!.hasAttribute('tabindex')).toBe(false);
    expect(plain!.hasAttribute('data-highlighted')).toBe(false);
  });
});

describe('FileRow and the progress announcements (#44, DEVCR M2-3-2)', () => {
  it('the progress live region of an uploading row is not inside aria-busy; a checking row is busy', () => {
    render(
      <FileList>
        <FileRow
          name="a.jpg"
          typeLabel="JPG"
          size="1 MB"
          status="uploading"
          statusLabel="nahrává se"
          progress={{ label: 'Nahrávání a.jpg', value: 30, announcement: (p) => `a.jpg: ${p} %` }}
        />
        <FileRow name="b.jpg" typeLabel="JPG" size="1 MB" status="checking" statusLabel="kontroluje se…" />
      </FileList>,
    );
    const live = screen.getByText('a.jpg: 30 %');
    expect(live.getAttribute('role')).toBe('status');
    expect(live.closest('[aria-busy="true"]')).toBeNull();
    expect(screen.getByText('b.jpg').closest('li')?.getAttribute('aria-busy')).toBe('true');
  });
});

describe('FileList announces file states (DEVCR M2-3-4, R2-1, R2-2)', () => {
  type Status = 'uploading' | 'checking' | 'clean' | 'blocked';
  const list = (rows: { status: Status; label: string }[]) => (
    <FileList label="Soubory">
      {rows.map(({ status, label }) => (
        <FileRow key="femur" name="femur.obj" typeLabel="OBJ" size="24 MB" status={status} statusLabel={label} />
      ))}
    </FileList>
  );
  const messages = () => [...screen.getByRole('status').children].map((c) => c.textContent);

  it('a file added later is announced, then each change of its status, in a polite region outside the rows', () => {
    const { rerender } = render(list([]));
    const live = screen.getByRole('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    rerender(list([{ status: 'uploading', label: 'nahrává se' }]));
    expect(live.closest('li, [aria-busy="true"]')).toBeNull();
    rerender(list([{ status: 'checking', label: 'kontroluje se…' }]));
    rerender(list([{ status: 'clean', label: 'bez virů' }]));
    rerender(list([{ status: 'clean', label: 'bez virů' }]));
    expect(messages()).toEqual(['femur.obj: nahrává se', 'femur.obj: kontroluje se…', 'femur.obj: bez virů']);
  });

  // Reviewer's probe (R2-1): the board and the story put the percent into statusLabel ("nahrávám 62 %").
  it('one upload from 0 to 100 % is one "uploading" announcement; the percent steps stay with Progress', () => {
    const uploading = (p: number) => (
      <FileList>
        <FileRow
          name="a.jpg"
          typeLabel="JPG"
          size="1 MB"
          status="uploading"
          statusLabel={`nahrávám ${p} %`}
          progress={{ label: 'Nahrávání a.jpg', value: p, announcement: (x) => `a.jpg: ${x} %` }}
        />
      </FileList>
    );
    const { container, rerender } = render(<FileList>{null}</FileList>);
    const region = container.querySelector('[role="status"][aria-atomic="false"]')!;
    for (let p = 0; p <= 100; p += 1) rerender(uploading(p));
    expect([...region.children].map((c) => c.textContent)).toEqual(['a.jpg: nahrávám 0 %']);
  });

  it('an edit form with existing files says nothing at page load (R2-2)', () => {
    const { container } = render(
      <FileList>
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <FileRow key={i} name={`f${i}.jpg`} typeLabel="JPG" size="1 MB" status="clean" statusLabel="bez virů" />
        ))}
      </FileList>,
    );
    expect(container.querySelector('[role="status"][aria-atomic="false"]')?.children).toHaveLength(0);
  });
});

describe('DropZone', () => {
  it('the button opens the native file chooser (keyboard alternative to dragging)', async () => {
    render(<DropZone buttonLabel="Vybrat soubory" onFiles={() => {}} />);
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    const click = vi.spyOn(input, 'click');
    screen.getByRole('button', { name: 'Vybrat soubory' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(click).toHaveBeenCalledOnce();
  });

  it('has the focus when it opens the chooser or takes a drop, so a dialog about the files can return it', () => {
    render(<DropZone buttonLabel="Vybrat soubory" onFiles={() => {}} />);
    const button = screen.getByRole('button', { name: 'Vybrat soubory' });
    // WebKit does not focus a button that is clicked with the mouse.
    fireEvent.click(button);
    expect(document.activeElement).toBe(button);
    button.blur();
    fireEvent.drop(button.parentElement!, { dataTransfer: { files: [new File(['a'], 'a.obj')], types: ['Files'] } });
    expect(document.activeElement).toBe(button);
  });

  it('chosen and dropped files reach onFiles', () => {
    const onFiles = vi.fn();
    render(<DropZone title="Přetáhněte sem soubory" buttonLabel="Vybrat soubory" onFiles={onFiles} />);
    const file = new File(['v 0 0 0'], 'femur.obj');
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
    expect(onFiles).toHaveBeenLastCalledWith([file]);

    const zone = screen.getByText('Přetáhněte sem soubory').parentElement!;
    const texture = new File(['x'], 'femur.jpg');
    const dataTransfer = { files: [texture], types: ['Files'], dropEffect: 'none' };
    fireEvent.dragOver(zone, { dataTransfer });
    expect(zone.dataset['dragging']).toBe('true');
    fireEvent.drop(zone, { dataTransfer });
    expect(onFiles).toHaveBeenLastCalledWith([texture]);
    expect(zone.dataset['dragging']).toBeUndefined();
  });

  it('a single-file zone takes only the first file; a disabled one takes none', () => {
    const onFiles = vi.fn();
    const { rerender } = render(<DropZone buttonLabel="Vybrat model" multiple={false} onFiles={onFiles} />);
    const files = [new File(['a'], 'a.obj'), new File(['b'], 'b.obj')];
    fireEvent.drop(screen.getByRole('button').parentElement!, { dataTransfer: { files, types: ['Files'] } });
    expect(onFiles).toHaveBeenLastCalledWith([files[0]]);
    onFiles.mockClear();
    rerender(<DropZone buttonLabel="Vybrat model" isDisabled onFiles={onFiles} />);
    fireEvent.drop(screen.getByRole('button').parentElement!, { dataTransfer: { files, types: ['Files'] } });
    expect(onFiles).not.toHaveBeenCalled();
  });
});

describe('FileGroup', () => {
  it('can take focus from a check panel link (tabIndex -1), not from Tab', () => {
    render(
      <FileGroup id="g4" title="Nezařazené">
        {null}
      </FileGroup>,
    );
    const group = screen.getByRole('region', { name: 'Nezařazené' });
    expect(group.getAttribute('tabindex')).toBe('-1');
    group.focus();
    expect(document.activeElement).toBe(group);
  });
});

describe('CheckPanel', () => {
  const labels = { error: 'Chyba:', warning: 'Upozornění:', ok: 'V pořádku:' };
  it('lists errors first, says the severity in words and counts in a live region', async () => {
    render(
      <CheckPanel
        title="Kontrola"
        severityLabels={labels}
        summary={({ errors, warnings }) => `${errors} chyby · ${warnings} upozornění`}
        remaining="Zbývá:"
        listLabel="Seznam"
        items={[
          { id: 'ok', severity: 'ok', text: 'Model rozpoznán' },
          { id: 'w', severity: 'warning', text: 'Chybí CSV.', link: { label: 'Přidat CSV', href: '#g3' } },
          { id: 'e', severity: 'error', text: 'Soubor nejde použít.' },
        ]}
      />,
    );
    const panel = screen.getByRole('region', { name: 'Kontrola' });
    expect(within(panel).getByRole('status').textContent).toBe('1 chyby · 1 upozornění');
    await userEvent.click(within(panel).getByRole('button', { name: 'Seznam' }));
    expect(
      within(panel)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Chyba: Soubor nejde použít.', 'Upozornění: Chybí CSV. Přidat CSV', 'V pořádku: Model rozpoznán']);
    expect(within(panel).getByRole('link', { name: 'Přidat CSV' }).getAttribute('href')).toBe('#g3');
  });
});

describe('SelectDialog', () => {
  const items = [
    { id: 'femur', label: 'Stehenní kost', secondary: 'Femur' },
    { id: 'tibia', label: 'Kost holenní', secondary: 'Tibia' },
    { id: 'pelvis', label: 'Pánevní kost', secondary: 'Os coxae' },
  ];
  const props = {
    title: 'Vybrat model',
    closeLabel: 'Zavřít',
    searchLabel: 'Hledat model',
    listLabel: 'Modely',
    cancelLabel: 'Zrušit',
    confirmLabel: 'Vybrat',
    resultCount: (n: number) => `${n} modelů`,
    empty: { title: 'Žádný model neodpovídá hledání' },
    items,
    isOpen: true,
  };

  it('focuses the search field on open; reopening resets the search, also on the server (DEVCR M2-3-3)', async () => {
    const onSearchChange = vi.fn();
    const { rerender } = render(<SelectDialog {...props} onSelect={() => {}} onSearchChange={onSearchChange} />);
    const searchbox = () => screen.getByRole('searchbox', { name: 'Hledat model' });
    await waitFor(() => expect(document.activeElement).toBe(searchbox()));
    await userEvent.type(searchbox(), 'xy');
    rerender(<SelectDialog {...props} isOpen={false} onSelect={() => {}} onSearchChange={onSearchChange} />);
    rerender(<SelectDialog {...props} onSelect={() => {}} onSearchChange={onSearchChange} />);
    expect((searchbox() as HTMLInputElement).value).toBe('');
    expect(onSearchChange.mock.calls.map((call) => call[0])).toEqual(['x', 'xy', '']);
  });

  it('#719: a part of a longer list: the note is shown and said instead of the number of items', () => {
    const { rerender } = render(<SelectDialog {...props} onSelect={() => {}} />);
    const status = () => screen.getByRole('status');
    expect(status().textContent).toBe('3 modelů');
    const region = status();
    rerender(<SelectDialog {...props} note="Zobrazeno 3 z 65" onSelect={() => {}} />);
    expect(status()).toBe(region);
    expect(status().textContent).toBe('Zobrazeno 3 z 65');
  });

  it('normalizes case and diacritics', () => {
    expect(normalizeForSearch('Stehenní KOST')).toBe('stehenni kost');
  });

  it('invisible characters of a pasted text do not count', () => {
    expect(normalizeForSearch('Ste\u00ADhen\u200Bní \u2067KOST\u2069')).toBe('stehenni kost');
  });

  it('filters without diacritics, chooses with aria-pressed and confirms', async () => {
    const onSelect = vi.fn();
    const onOpenChange = vi.fn();
    render(<SelectDialog {...props} selectedId="tibia" onSelect={onSelect} onOpenChange={onOpenChange} />);
    const dialog = screen.getByRole('dialog', { name: 'Vybrat model' });
    expect(
      within(dialog)
        .getByRole('button', { name: /Kost holenní/ })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    await userEvent.type(within(dialog).getByRole('searchbox', { name: 'Hledat model' }), 'stehenni');
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(1);
    expect(within(dialog).getByRole('status').textContent).toBe('1 modelů');

    await userEvent.click(within(dialog).getByRole('button', { name: /Stehenní kost/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Vybrat' }));
    expect(onSelect).toHaveBeenCalledWith('femur');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('shows the empty state when nothing matches; server search gets the query', async () => {
    const onSearchChange = vi.fn();
    const { rerender } = render(<SelectDialog {...props} onSelect={() => {}} />);
    await userEvent.type(screen.getByRole('searchbox'), 'xyz');
    expect(screen.getByRole('heading', { name: 'Žádný model neodpovídá hledání' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Vybrat' }).hasAttribute('disabled')).toBe(true);

    rerender(<SelectDialog {...props} isOpen={false} onSelect={() => {}} />);
    rerender(<SelectDialog {...props} onSelect={() => {}} onSearchChange={onSearchChange} />);
    await act(async () => {
      await userEvent.type(screen.getByRole('searchbox'), 'k');
    });
    expect(onSearchChange).toHaveBeenLastCalledWith('k');
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });
});
