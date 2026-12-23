// #642: an alert dialog is read with the sentences that explain its choice, not only its title.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { Dialog } from '../../../src/primitives/Dialog/Dialog';

const view = (role: 'dialog' | 'alertdialog') => {
  render(
    <Dialog role={role} title="Delete?" closeLabel="Close" isOpen actions={() => <button type="button">Delete</button>}>
      <p>It cannot be undone.</p>
    </Dialog>,
  );
  const describedBy = screen.getByRole(role).getAttribute('aria-describedby');
  return describedBy ? document.getElementById(describedBy) : null;
};

it('describes an alert dialog by its body, without the buttons', () => {
  expect(view('alertdialog')?.textContent).toBe('It cannot be undone.');
});

it('leaves a form dialog described by nothing: its body would be read whole', () => {
  expect(view('dialog')).toBeNull();
});

it.each([
  ['{Alt>}{Tab}{/Alt}', 'Delete', 'Close'],
  ['{Alt>}{Shift>}{Tab}{/Shift}{/Alt}', 'Close', 'Delete'],
])('keeps %s in the dialog at its end, with a toast on the page', async (keys, from, to) => {
  view('alertdialog');
  // What React Aria leaves reachable beside a modal, as its toasts.
  const toast = document.createElement('div');
  toast.dataset['reactAriaTopLayer'] = 'true';
  toast.innerHTML = '<button type="button">Dismiss toast</button>';
  document.body.append(toast);
  screen.getByRole('button', { name: from }).focus();
  await userEvent.setup().keyboard(keys);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: to }));
  toast.remove();
});
