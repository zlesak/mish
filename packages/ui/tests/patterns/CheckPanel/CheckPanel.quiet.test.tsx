// The quiet "Kontrola": one line with what is left or with the counts, the list on demand, groups by kind, and nothing
// taken from under the author's hands when the number changes.
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CheckPanel, type CheckItem } from '../../../src/patterns/CheckPanel/CheckPanel';

const labels = { error: 'Chyba:', warning: 'Upozornění:', ok: 'V pořádku:' };
const alt = 'chybějící popis obrázku';
const areaLink = 'odkaz na oblast';

const finding = (id: string, severity: CheckItem['severity'], kind: string, onPress = () => {}): CheckItem => ({
  id,
  severity,
  kind,
  text: `${kind} ${id}`,
  link: { label: `Přejít ${id}`, onPress },
});
const warnings = (n: number, kind = alt) => Array.from({ length: n }, (_, i) => finding(`w${i + 1}`, 'warning', kind));
const passed: CheckItem = { id: 'ok', severity: 'ok', text: 'Oblasti existují' };

const unfilled = (id: string, word: string, onPress = () => {}): CheckItem => ({
  id,
  severity: 'error',
  text: `Vyplňte ${word}.`,
  todo: word,
  link: { label: 'Přejít', onPress },
});

function panel(items: CheckItem[]) {
  return (
    <>
      <CheckPanel
        title="Kontrola"
        severityLabels={labels}
        summary={({ errors, warnings: w }) => `${errors} chyb · ${w} upozornění`}
        remaining="Před uložením zbývá:"
        listLabel="Celý seznam"
        items={items}
        hint="Nápověda"
      />
      <input aria-label="jinde" />
    </>
  );
}
const toggle = () => screen.queryByRole('button', { name: 'Celý seznam' });
const said = () => screen.getByRole('status').textContent;
/** What the list says line by line; a group by its button. */
const lines = () =>
  screen
    .queryAllByRole('listitem')
    .map((li) => (li.querySelector(':scope > div > button[aria-expanded]') ?? li).textContent);
const group = (name: RegExp) => screen.getByRole('button', { name });
const open = () => toggle()!.getAttribute('aria-expanded');

afterEach(cleanup);

describe('CheckPanel of an unfilled form', () => {
  it('says what is left, each word once and leading to its place, without counting or listing it', async () => {
    const onPress = vi.fn();
    render(panel([unfilled('n', 'název', onPress), unfilled('a', 'otázka 1'), unfilled('b', 'otázka 1'), passed]));
    expect(said()).toBe('Před uložením zbývá: název, otázka 1');
    expect(toggle()).toBeNull();
    expect(lines()).toEqual([]);
    expect(screen.queryByText('Nápověda')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'název' }));
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('counts what is broken beside it and lists only that', async () => {
    render(panel([unfilled('n', 'název'), finding('e', 'error', areaLink)]));
    expect(said()).toBe('1 chyb · 0 upozorněníPřed uložením zbývá: název');
    await userEvent.click(toggle()!);
    expect(lines()).toEqual([`Chyba: ${areaLink} e Přejít e`]);
  });

  it('with all well says one line', () => {
    render(panel([passed]));
    expect(said()).toBe('0 chyb · 0 upozornění');
    expect(toggle()).toBeNull();
    expect(lines()).toEqual([]);
  });
});

describe('CheckPanel list', () => {
  it('is closed until asked for, whatever the number', async () => {
    render(panel([finding('a', 'warning', areaLink), passed]));
    expect(said()).toBe('0 chyb · 1 upozornění');
    expect(open()).toBe('false');
    const list = document.getElementById(toggle()!.getAttribute('aria-controls')!)!;
    expect(list.hidden).toBe(true);
    expect(lines()).toEqual([]);
    await userEvent.click(toggle()!);
    expect(open()).toBe('true');
    expect(list.hidden).toBe(false);
    expect(screen.getByText('Nápověda')).toBeTruthy();
    expect(lines()).toHaveLength(2);
    await userEvent.click(toggle()!);
    expect(lines()).toEqual([]);
  });

  it('opened, groups a kind under its own button, errors first; a kind alone needs no press', async () => {
    render(panel([...warnings(5), finding('a', 'warning', areaLink), finding('e', 'error', 'x'), passed]));
    await userEvent.click(toggle()!);
    expect(lines()).toEqual([
      'Chyba: x e Přejít e',
      `Upozornění: ${alt} 5×`,
      `Upozornění: ${areaLink} a Přejít a`,
      'V pořádku: Oblasti existují',
    ]);
    const header = group(new RegExp(`Upozornění: ?${alt} 5×`));
    expect(header.getAttribute('aria-expanded')).toBe('false');
    const inside = document.getElementById(header.getAttribute('aria-controls')!)!;
    expect(inside.hidden).toBe(true);
    await userEvent.click(header);
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(within(inside).getAllByRole('listitem')).toHaveLength(5);
  });

  it('a group that forms while the list is open does not hide what stood there', async () => {
    const view = render(panel([...warnings(6), finding('a', 'warning', areaLink)]));
    await userEvent.click(toggle()!);
    view.rerender(panel([...warnings(6), finding('a', 'warning', areaLink), finding('b', 'warning', areaLink)]));
    expect(group(new RegExp(`${areaLink} 2×`)).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Přejít a' })).toBeTruthy();
    // A closed group that shrank to one and grew again is open too: its one item was in sight meanwhile.
    view.rerender(panel(warnings(1)));
    view.rerender(panel(warnings(3)));
    expect(group(new RegExp(`${alt} 3×`)).getAttribute('aria-expanded')).toBe('true');
  });

  it('stays on the same finding when its group goes, and on the heading when nothing is left to press', async () => {
    const items = [...warnings(2), ...warnings(5, 'jiný').map((i) => ({ ...i, id: `j${i.id}` }))];
    const view = render(panel(items));
    await userEvent.click(toggle()!);
    await userEvent.click(group(new RegExp(`${alt} 2×`)));
    act(() => screen.getByRole('button', { name: 'Přejít w2' }).focus());
    view.rerender(panel(items.slice(1)));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Přejít w2' }));
    view.rerender(panel([passed]));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Kontrola' }));
  });

  it('keeps in sight while closed what it is told to', () => {
    const unfinished: CheckItem = { id: 'u', severity: 'ok', text: 'Modely se nepodařilo ověřit', keep: true };
    render(panel([...warnings(6), passed, unfinished]));
    expect(lines()).toEqual(['V pořádku: Modely se nepodařilo ověřit']);
  });

  it('announces only through the one line', async () => {
    render(panel(warnings(6)));
    await userEvent.click(toggle()!);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('opens a short list with its groups open, a long one with them closed', async () => {
    const few = render(panel(warnings(5)));
    await userEvent.click(toggle()!);
    expect(group(new RegExp(`${alt} 5×`)).getAttribute('aria-expanded')).toBe('true');
    few.unmount();
    render(panel(warnings(6)));
    await userEvent.click(toggle()!);
    expect(group(new RegExp(`${alt} 6×`)).getAttribute('aria-expanded')).toBe('false');
  });

  it('does not take the keyboard from where the author went', async () => {
    const items = warnings(3);
    const view = render(panel(items));
    await userEvent.click(toggle()!);
    act(() => screen.getByRole('button', { name: 'Přejít w1' }).focus());
    act(() => screen.getByRole('textbox').focus());
    act(() => screen.getByRole('textbox').blur());
    view.rerender(panel(items.slice(1)));
    expect(document.activeElement).toBe(document.body);
  });
});

describe('CheckPanel: what repeats or only waits', () => {
  it('a word of what is left leads to the first of its findings', async () => {
    const first = vi.fn();
    const second = vi.fn();
    render(panel([unfilled('q1', 'otázka', first), unfilled('q2', 'otázka', second)]));
    await userEvent.click(screen.getByRole('button', { name: 'otázka' }));
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
  });

  it('an error that only waits is not counted, stays in sight and is said once', () => {
    const waits = (id: string): CheckItem => ({
      id,
      severity: 'error',
      text: `${id} se nahrává.`,
      waiting: 'Nahrává se',
    });
    render(panel([waits('a'), waits('b')]));
    expect(said()).toBe('Nahrává se');
    expect(lines().map((line) => line.trim())).toEqual(['a se nahrává.', 'b se nahrává.']);
  });
});
