// #642: an alert dialog is read with the sentences that explain its choice, not only its title.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { Dialog } from '../../../src/primitives/Dialog/Dialog';

const view = (role: 'dialog' | 'alertdialog') => {
  render(
    <Dialog role={role} title="Delete?" closeLabel="Close" isOpen actions={() => <button type="button">Delete</button>}>
      <p>It cannot be undone.</p>
    </Dialog>,
  );
  return description(role);
};
const description = (role: 'dialog' | 'alertdialog') => {
  const ids = screen.getByRole(role).getAttribute('aria-describedby');
  return (
    ids &&
    ids
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ')
  );
};

it('describes an alert dialog by its body, without the buttons', () => {
  expect(view('alertdialog')).toBe('It cannot be undone.');
});

const items = (count: number) => Array.from({ length: count }, (_, i) => <li key={i}>Quiz {i + 1}. </li>);

const Alert = ({ first, listed = 0 }: { first?: string; listed?: number }) => (
  <Dialog title="Delete?" closeLabel="Close" role="alertdialog" isOpen>
    {first ? <p>{first}</p> : null}
    {listed > 0 ? <ul>{items(listed)}</ul> : null}
    <p>After the list.</p>
  </Dialog>
);

it('describes it by its paragraphs, not by an alert among them', () => {
  render(
    <Dialog title="Delete?" closeLabel="Close" role="alertdialog" isOpen>
      <p>Two quizzes use it.</p>
      <p>It cannot be undone.</p>
      <p role="alert">It failed.</p>
    </Dialog>,
  );
  expect(description('alertdialog')).toBe('Two quizzes use it. It cannot be undone.');
});

// #681: a short list is the reason for the question; a long one is not read out whole on opening.
it('reads a list of up to five items with the paragraphs, in their order', () => {
  render(<Alert first="Used by:" listed={5} />);
  expect(description('alertdialog')).toBe('Used by: Quiz 1. Quiz 2. Quiz 3. Quiz 4. Quiz 5.  After the list.');
});

it('leaves a longer list out: the paragraphs say how long it is', () => {
  render(<Alert first="Six quizzes use it:" listed={6} />);
  expect(description('alertdialog')).toBe('Six quizzes use it: After the list.');
});

it.each([
  [
    'a link',
    <a key="a" href="/quizzes/1">
      Quiz
    </a>,
  ],
  ['a checkbox', <input key="i" type="checkbox" aria-label="Quiz" />],
  [
    'a button',
    <button key="b" type="button">
      Remove
    </button>,
  ],
])('leaves out a short list with %s in it: it is used, not read on opening', (_, control) => {
  render(
    <Dialog title="Delete?" closeLabel="Close" role="alertdialog" isOpen>
      <p>Choose.</p>
      <ol>
        <li>{control}</li>
      </ol>
    </Dialog>,
  );
  expect(description('alertdialog')).toBe('Choose.');
});

it('follows a paragraph that comes later', async () => {
  const { rerender } = render(<Alert />);
  expect(description('alertdialog')).toBe('After the list.');
  rerender(<Alert first="Checked again." />);
  await waitFor(() => expect(description('alertdialog')).toBe('Checked again. After the list.'));
});

it('drops a list that grows past five items', async () => {
  const { rerender } = render(<Alert listed={1} />);
  expect(description('alertdialog')).toBe('Quiz 1.  After the list.');
  rerender(<Alert listed={6} />);
  await waitFor(() => expect(description('alertdialog')).toBe('After the list.'));
});

it('keeps Alt+Shift+Tab from the dialog itself in the dialog', async () => {
  view('alertdialog');
  screen.getByRole('alertdialog').focus();
  await userEvent.setup().keyboard('{Alt>}{Shift>}{Tab}{/Shift}{/Alt}');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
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

it('marks an open dialog for a page that looks whether one is open', () => {
  view('dialog');
  expect(screen.getByRole('dialog').closest('[data-mish-dialog]')).not.toBeNull();
});

it('#655: placed as a sheet at the bottom edge, it stays a modal dialog with its title and close button', () => {
  render(
    <Dialog placement="sheet" title="Bart" closeLabel="Close" isOpen>
      <a href="/x">x</a>
    </Dialog>,
  );
  expect(screen.getByRole('dialog', { name: 'Bart' }).closest('[data-placement="sheet"]')).not.toBeNull();
  expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
});

// #665: the focus stays in an alert dialog after a press beside it, so Escape still answers.
it('keeps the keyboard in an alert dialog after a press beside it: Escape still closes it', async () => {
  const user = userEvent.setup();
  const changed = vi.fn();
  render(
    <Dialog title="Code" closeLabel="Close" role="alertdialog" isOpen onOpenChange={changed}>
      <p>Shown once.</p>
    </Dialog>,
  );
  await user.click(document.querySelector<HTMLElement>('[data-placement]')!);
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByRole('alertdialog').contains(document.activeElement)).toBe(true);
  await user.keyboard('{Escape}');
  expect(changed).toHaveBeenCalledWith(false);
});
