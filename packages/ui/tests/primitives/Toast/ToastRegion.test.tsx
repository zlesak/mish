// #386: a shown toast is named by its title, every ARIA reference in it resolves and axe finds nothing – also in the
// app's case, where the toast comes with a pending save button that the save replaces.
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { UNSTABLE_ToastQueue as ToastQueue } from 'react-aria-components';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations, danglingReferences } from '../../a11y';
import { Button } from '../../../src/primitives/Button/Button';
import { ToastRegion } from '../../../src/primitives/Toast/ToastRegion';
import { closeToast, showToast, type ToastContent } from '../../../src/primitives/Toast/toastQueue';

const region = () => screen.getByRole('region', { name: 'Oznámení' });

describe('ToastRegion accessibility (#386)', () => {
  it('names each toast by its title, describes it by its description, and every reference resolves', async () => {
    const queue = new ToastQueue<ToastContent>();
    render(<ToastRegion label="Oznámení" closeLabel="Zavřít oznámení" queue={queue} />);
    act(() => void queue.add({ tone: 'success', title: 'Kurz je uložený' }));
    act(() => void queue.add({ tone: 'danger', title: 'Uložení selhalo', description: 'Zkuste to znovu.' }));

    const saved = within(region()).getByRole('alertdialog', { name: 'Kurz je uložený' });
    const failed = within(region()).getByRole('alertdialog', { name: 'Uložení selhalo' });
    expect(failed.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(failed.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Zkuste to znovu.',
    );
    expect(danglingReferences(region())).toEqual([]);
    // The tone icon is decoration next to the title: hidden, never a nameless image.
    for (const toast of [saved, failed]) {
      for (const svg of toast.querySelectorAll('svg')) expect(svg.getAttribute('aria-hidden')).toBe('true');
    }
    expect(within(region()).queryAllByRole('img')).toEqual([]);
    expect(await axeViolations()).toEqual([]);
  });

  it('the issue scenario: a pending save button shows the toast and is replaced by the saved form', async () => {
    const user = userEvent.setup();
    const queue = new ToastQueue<ToastContent>();
    let finishSave = () => {};
    function Editor() {
      const [form, setForm] = useState({ version: 1, pending: false });
      finishSave = () => {
        queue.add({ tone: 'success', title: 'Kurz je uložený' });
        setForm((f) => ({ version: f.version + 1, pending: false }));
      };
      return (
        <form key={form.version} aria-label="Kurz">
          <Button
            type="submit"
            isPending={form.pending}
            pendingLabel="Ukládá se"
            onPress={() => setForm((f) => ({ ...f, pending: true }))}
          >
            Uložit kurz
          </Button>
        </form>
      );
    }
    render(
      <>
        <main>
          <Editor />
        </main>
        <ToastRegion label="Oznámení" closeLabel="Zavřít oznámení" queue={queue} />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Uložit kurz' }));
    act(() => finishSave());

    expect(within(region()).getByRole('alertdialog', { name: 'Kurz je uložený' })).toBeTruthy();
    expect(danglingReferences()).toEqual([]);
    expect(await axeViolations()).toEqual([]);
  });
});

describe('a toast with a way on (#616)', () => {
  it('offers it as a button that closes the toast and does it', async () => {
    const user = userEvent.setup();
    const queue = new ToastQueue<ToastContent>();
    const onPress = vi.fn();
    render(<ToastRegion label="Oznámení" closeLabel="Zavřít oznámení" queue={queue} />);
    act(() => void queue.add({ tone: 'warning', title: 'Kvíz nebyl odevzdán', action: { label: 'Zpět', onPress } }));
    expect(await axeViolations()).toEqual([]);
    await user.click(within(region()).getByRole('button', { name: 'Zpět' }));
    expect(onPress).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('a toast with an id (#616)', () => {
  it('is replaced by the next one of the same id and taken back by it', async () => {
    render(<ToastRegion label="Oznámení" closeLabel="Zavřít oznámení" />);
    act(() => void showToast({ id: 'a', tone: 'warning', title: 'Nevíme' }));
    act(() => void showToast({ id: 'b', tone: 'warning', title: 'Jiná' }));
    act(() => void showToast({ id: 'a', tone: 'warning', title: 'Odevzdáno' }));
    expect(screen.queryByRole('alertdialog', { name: 'Nevíme' })).toBeNull();
    expect(screen.getAllByRole('alertdialog')).toHaveLength(2);
    act(() => closeToast('a'));
    expect(screen.queryByRole('alertdialog', { name: 'Odevzdáno' })).toBeNull();
    expect(screen.getByRole('alertdialog', { name: 'Jiná' })).toBeTruthy();
    act(() => closeToast('a'));
    act(() => closeToast('b'));
  });
});
