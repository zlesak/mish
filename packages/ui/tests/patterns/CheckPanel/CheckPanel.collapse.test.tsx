// The long list of the "Kontrola" panel: collapsed to a summary, groups by kind, and nothing taken from under the
// author's hands when the number changes.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CheckPanel, type CheckItem, type CheckCollapse } from '../../../src/patterns/CheckPanel/CheckPanel';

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

function panel(items: CheckItem[], collapse: Partial<CheckCollapse> = {}) {
  return (
    <>
      <CheckPanel
        title="Kontrola"
        severityLabels={labels}
        summary={({ errors, warnings: w }) => `${errors} chyb · ${w} upozornění`}
        items={items}
        hint="Nápověda"
        collapse={{ label: 'Celý seznam', ready: true, refusals: 0, ...collapse }}
      />
      <input aria-label="jinde" />
    </>
  );
}
const toggle = () => screen.queryByRole('button', { name: 'Celý seznam' });
/** What the list says line by line; a group by its button. */
const lines = () =>
  screen
    .queryAllByRole('listitem')
    .map((li) => (li.querySelector(':scope > div > button[aria-expanded]') ?? li).textContent);
const group = (name: RegExp) => screen.getByRole('button', { name });
const open = () => toggle()!.getAttribute('aria-expanded');

afterEach(cleanup);

describe('CheckPanel with a long list', () => {
  it('with five errors and warnings looks as without collapsing', () => {
    render(panel([...warnings(5), passed]));
    expect(toggle()).toBeNull();
    expect(lines()).toHaveLength(6);
  });

  it('with six starts closed to the counts, the kinds and no list; the button opens and closes it', async () => {
    render(panel([...warnings(5), finding('a', 'warning', areaLink), passed]));
    expect(screen.getByRole('status').textContent).toBe('0 chyb · 6 upozornění');
    expect(open()).toBe('false');
    expect(screen.getByText(`${alt} 5×, ${areaLink}`)).toBeTruthy();
    expect(lines()).toEqual([]);
    const list = document.getElementById(toggle()!.getAttribute('aria-controls')!)!;
    expect(list.hidden).toBe(true);
    expect(screen.getByText('Nápověda')).toBeTruthy();

    await userEvent.click(toggle()!);
    expect(open()).toBe('true');
    expect(list.hidden).toBe(false);
    expect(screen.queryByText(`${alt} 5×, ${areaLink}`)).toBeNull();
    await userEvent.click(toggle()!);
    expect(open()).toBe('false');
    expect(lines()).toEqual([]);
  });

  it('names the first error while closed and leads to its place', async () => {
    const onPress = vi.fn();
    render(panel([...warnings(5), finding('e1', 'error', areaLink, onPress), finding('e2', 'error', areaLink)]));
    expect(lines()).toEqual([`Chyba: ${areaLink} e1 Přejít e1`]);
    expect(screen.getByText(`${areaLink} 2×, ${alt} 5×`)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Přejít e1' }));
    expect(onPress).toHaveBeenCalledOnce();
    expect(open()).toBe('false');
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

  it('does not close a list it has shown when the number grows past the limit', async () => {
    const view = render(panel(warnings(5)));
    view.rerender(panel(warnings(7)));
    expect(open()).toBe('true');
    expect(lines()).toHaveLength(7);
    await userEvent.click(toggle()!);
    expect(open()).toBe('false');
  });

  it('does not open a closed list when the number shrinks; with nothing left it shows the passed checks', () => {
    const view = render(panel([...warnings(8), passed]));
    view.rerender(panel([...warnings(2), passed]));
    expect(open()).toBe('false');
    view.rerender(panel([passed]));
    expect(toggle()).toBeNull();
    expect(lines()).toEqual(['V pořádku: Oblasti existují']);
    // Nobody chose "closed": what comes next is shown.
    view.rerender(panel([...warnings(7), passed]));
    expect(open()).toBe('true');
    expect(lines()).toHaveLength(8);
  });

  it('keeps the author’s choice of a closed list also over nothing left', async () => {
    const view = render(panel(warnings(6)));
    await userEvent.click(toggle()!);
    await userEvent.click(toggle()!);
    view.rerender(panel([passed]));
    view.rerender(panel(warnings(2)));
    expect(open()).toBe('false');
    expect(lines()).toEqual([]);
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

  it('follows the number until the check is ready, then holds', () => {
    const view = render(panel(warnings(2), { ready: false }));
    view.rerender(panel(warnings(8), { ready: false }));
    expect(open()).toBe('false');
    view.rerender(panel(warnings(3), { ready: false }));
    expect(toggle()).toBeNull();
    view.rerender(panel(warnings(3)));
    view.rerender(panel(warnings(8)));
    expect(open()).toBe('true');
  });

  it('a refused save opens the list and its errors, and leaves the focus alone', () => {
    const items = [...warnings(5), finding('e1', 'error', 'x'), finding('e2', 'error', 'x')];
    const view = render(panel(items));
    act(() => screen.getByRole('textbox').focus());
    view.rerender(panel(items, { refusals: 1 }));
    expect(open()).toBe('true');
    expect(group(/Chyba: ?x 2×/).getAttribute('aria-expanded')).toBe('true');
    expect(group(new RegExp(`${alt} 5×`)).getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });

  it('a later refused save opens the errors closed meanwhile', async () => {
    const items = [...warnings(5), finding('e1', 'error', 'x'), finding('e2', 'error', 'x')];
    const view = render(panel(items, { refusals: 1 }));
    await userEvent.click(toggle()!);
    await userEvent.click(group(/Chyba: ?x 2×/));
    view.rerender(panel(items, { refusals: 2 }));
    expect(group(/Chyba: ?x 2×/).getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps the keyboard when the focused first error is solved while closed', () => {
    const items = [finding('e1', 'error', 'x'), finding('e2', 'error', 'x'), ...warnings(5)];
    const view = render(panel(items));
    act(() => screen.getByRole('button', { name: 'Přejít e1' }).focus());
    view.rerender(panel(items.slice(1)));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Přejít e2' }));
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

  it('does not take the keyboard from where the author went', () => {
    const items = warnings(3);
    const view = render(panel(items));
    act(() => screen.getByRole('button', { name: 'Přejít w1' }).focus());
    act(() => screen.getByRole('textbox').focus());
    act(() => screen.getByRole('textbox').blur());
    view.rerender(panel(items.slice(1)));
    expect(document.activeElement).toBe(document.body);
  });

  it('before the check is ready does not close under the focus or after a press', async () => {
    const view = render(panel(warnings(3), { ready: false }));
    act(() => screen.getByRole('button', { name: 'Přejít w1' }).focus());
    view.rerender(panel(warnings(8), { ready: false }));
    expect(open()).toBe('true');
    expect(lines()).toHaveLength(8);
    view.unmount();

    const again = render(panel(warnings(3), { ready: false }));
    // A press that gives no focus, as Safari's.
    fireEvent.click(screen.getByRole('button', { name: 'Přejít w1' }));
    again.rerender(panel(warnings(8)));
    expect(open()).toBe('true');
  });

  it('before the check is ready the first press of the button still opens the list', async () => {
    render(panel(warnings(8), { ready: false }));
    await userEvent.click(toggle()!);
    expect(open()).toBe('true');
  });

  it('a refused save opens also the groups of warnings that refused it, and no others', async () => {
    const blocking = warnings(3).map((i) => ({ ...i, blocks: true }));
    const items = [...blocking, ...warnings(3, areaLink).map((i) => ({ ...i, id: `a${i.id}` }))];
    const view = render(panel(items));
    view.rerender(panel(items, { refusals: 1 }));
    expect(group(new RegExp(`${alt} 3×`)).getAttribute('aria-expanded')).toBe('true');
    expect(group(new RegExp(`${areaLink} 3×`)).getAttribute('aria-expanded')).toBe('false');
    // Closed by the author, then refused again.
    await userEvent.click(group(new RegExp(`${alt} 3×`)));
    view.rerender(panel(items, { refusals: 2 }));
    expect(group(new RegExp(`${alt} 3×`)).getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps in sight while closed what it is told to', () => {
    const unfinished: CheckItem = { id: 'u', severity: 'ok', text: 'Modely se nepodařilo ověřit', keep: true };
    render(panel([...warnings(6), passed, unfinished]));
    expect(open()).toBe('false');
    expect(lines()).toEqual(['V pořádku: Modely se nepodařilo ověřit']);
  });

  it('announces only through the counts line', async () => {
    render(panel(warnings(6)));
    await userEvent.click(toggle()!);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
