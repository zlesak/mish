// @vitest-environment jsdom
// #994: an item of a picker may have a picture and a line about it; its name stays the name of the button.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SelectDialog } from '../../../src/patterns/SelectDialog/SelectDialog';

const show = (items: Parameters<typeof SelectDialog>[0]['items']) =>
  render(
    <SelectDialog
      isOpen
      title="Vybrat"
      closeLabel="Zavřít"
      searchLabel="Hledat"
      listLabel="Modely"
      cancelLabel="Zrušit"
      confirmLabel="Použít"
      items={items}
      resultCount={String}
      empty={{ title: 'Nic' }}
      onSelect={() => undefined}
    />,
  );

describe('SelectDialog with pictures', () => {
  it('names the item by its label and describes it by the line under it; the picture is not read', () => {
    show([
      { id: 'a', label: 'Femur', meta: 'Alice · 12. 12. 2026', picture: <img alt="" data-testid="picture" /> },
      { id: 'b', label: 'Bez kapitoly' },
    ]);
    const item = screen.getByRole('button', { name: 'Femur' });
    const described = document.getElementById(item.getAttribute('aria-describedby')!)!;
    expect(described.textContent).toBe('Alice · 12. 12. 2026');
    expect(screen.getByTestId('picture').closest('[aria-hidden="true"]')).not.toBeNull();
    // Among items with pictures, one without keeps the same place, so the names stand under each other.
    expect(screen.getByRole('button', { name: 'Bez kapitoly' }).childElementCount).toBe(item.childElementCount);
    expect(screen.getByRole('button', { name: 'Bez kapitoly' }).getAttribute('aria-describedby')).toBeNull();
  });

  it('is as before without pictures', () => {
    show([{ id: 'a', label: 'Femur', secondary: 'Femur' }]);
    expect(screen.getByRole('button', { name: /^Femur/ }).childElementCount).toBe(2);
  });
});
