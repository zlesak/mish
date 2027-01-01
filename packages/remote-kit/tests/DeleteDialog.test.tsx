// NAV-028: the one question of deleting. It names the thing, says what goes and what stays, and "Ponechat" comes first.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { DeleteDialog, type DeleteDialogProps } from '../src/DeleteDialog';

afterEach(cleanup);

const onClose = vi.fn();
const onConfirm = vi.fn();
let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ language: 'cs' });
});
const dialog = (more: Partial<DeleteDialogProps> = {}) => (
  <I18nextProvider i18n={i18n}>
    <DeleteDialog
      isOpen
      title="Smazat kurz „Kosti“?"
      confirmLabel="Smazat kurz"
      goes={['Kurz']}
      stays={['Kapitoly', 'Výsledky']}
      onClose={onClose}
      onConfirm={onConfirm}
      {...more}
    />
  </I18nextProvider>
);

describe('DeleteDialog', () => {
  it('asks about the thing and lists what goes and what stays', async () => {
    render(dialog({ children: <p role="alert">Nesmazáno</p> }));
    const asked = await screen.findByRole('alertdialog', { name: 'Smazat kurz „Kosti“?' });
    const lists = [...asked.querySelectorAll('ul')].map((ul) => [...ul.children].map((li) => li.textContent));
    expect(lists).toEqual([['Kurz'], ['Kapitoly', 'Výsledky']]);
    expect(asked.textContent).toMatch(/Smaže se:.*Zůstane:.*Nesmazáno/s);
  });

  it('gives the focus to "Ponechat" and deletes by the red button only', async () => {
    render(dialog());
    const keep = await screen.findByRole('button', { name: 'Ponechat' });
    expect(document.activeElement).toBe(keep);
    const confirm = screen.getByRole('button', { name: 'Smazat kurz' });
    expect(confirm.className).toContain('danger');
    fireEvent.click(keep);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
