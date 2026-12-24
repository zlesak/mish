// M2-3 primitives: progress announcements (#44), date field, checkbox, chip.
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Checkbox } from '../../src/primitives/Checkbox/Checkbox';
import { Chip } from '../../src/primitives/Chip/Chip';
import { DateField } from '../../src/primitives/DateField/DateField';
import { Progress, announcedStep } from '../../src/primitives/Progress/Progress';

describe('Progress', () => {
  const announcement = (p: number) => `Nahráno ${p} %`;

  it('announces 0, 10, 20 … 100 %, not every percent', () => {
    const { rerender } = render(<Progress label="Nahrávání femur.obj" value={0} announcement={announcement} />);
    const live = screen.getByRole('status');
    // What a screen reader hears: every committed change of the live region's text.
    const heard: string[] = [live.textContent ?? ''];
    for (let value = 0; value <= 100; value += 1) {
      rerender(<Progress label="Nahrávání femur.obj" value={value} announcement={announcement} />);
      if (heard.at(-1) !== live.textContent) heard.push(live.textContent ?? '');
    }
    expect(heard).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map(announcement));
  });

  it('the progressbar carries the exact value', () => {
    render(<Progress label="Nahrávání femur.obj" value={62.4} announcement={announcement} />);
    const bar = screen.getByRole('progressbar', { name: 'Nahrávání femur.obj' });
    expect(bar.getAttribute('aria-valuenow')).toBe('62');
    expect(bar.getAttribute('aria-valuetext')).toBe('Nahráno 62 %');
  });

  it('steps: 9 → 0, 10 → 10, 99 → 90, 100 → 100, out of range clamped', () => {
    expect([9, 10, 99, 100, -5, 140].map(announcedStep)).toEqual([0, 10, 90, 100, 0, 100]);
  });
});

describe('DateField', () => {
  it('links label, hint and error; the error is announced', () => {
    render(
      <DateField
        label="Upraveno od"
        value="2026-03-01"
        onChange={() => {}}
        description="Den podle vašeho času"
        errorMessage="Datum od musí být před datem do."
      />,
    );
    const input = screen.getByLabelText('Upraveno od');
    expect(input.getAttribute('type')).toBe('date');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const described = (input.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent);
    expect(described).toEqual(['Den podle vašeho času', 'Datum od musí být před datem do.']);
    expect(screen.getByRole('alert').textContent).toBe('Datum od musí být před datem do.');
  });

  it('reports the local day as YYYY-MM-DD', () => {
    const onChange = vi.fn();
    render(<DateField label="Upraveno do" value="" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Upraveno do'), { target: { value: '2026-11-01' } });
    expect(onChange).toHaveBeenCalledWith('2026-11-01');
  });
});

describe('Checkbox', () => {
  it('#666: a note stands between the label and the hint, outside the description of the box', () => {
    render(<Checkbox label="Námitka" description="Dlouhý popis." note={<p>Uloženo.</p>} />);
    const box = screen.getByRole('checkbox', { name: 'Námitka' });
    const note = screen.getByText('Uloženo.');
    expect(note.parentElement!.previousElementSibling!.tagName).toBe('LABEL');
    expect(note.parentElement!.nextElementSibling!.textContent).toBe('Dlouhý popis.');
    expect(document.getElementById(box.getAttribute('aria-describedby')!)!.textContent).toBe('Dlouhý popis.');
  });

  it('toggles by its label and links the hint', async () => {
    const onChange = vi.fn();
    render(<Checkbox label="Jen publikované" description="Koncepty se skryjí." onChange={onChange} />);
    await userEvent.click(screen.getByText('Jen publikované'));
    expect(onChange).toHaveBeenCalledWith(true);
    const box = screen.getByRole('checkbox', { name: 'Jen publikované' });
    expect(document.getElementById(box.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Koncepty se skryjí.',
    );
  });
});

describe('Chip', () => {
  it('has a named remove button only when removable', async () => {
    const onRemove = vi.fn();
    const { rerender } = render(<Chip label="Moje" removeLabel="Odebrat filtr Moje" onRemove={onRemove} />);
    await userEvent.click(screen.getByRole('button', { name: 'Odebrat filtr Moje' }));
    expect(onRemove).toHaveBeenCalledOnce();
    rerender(<Chip label="Moje" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
