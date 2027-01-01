import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { ViewSwitch } from '../../../src/entries/view-switch';
import { axeViolations } from '../../a11y';

function Switch() {
  const [value, setValue] = useState('whole');
  return (
    <ViewSwitch
      label="Pohled na kapitolu"
      value={value}
      onChange={setValue}
      options={[
        { id: 'whole', label: 'Celá kapitola' },
        { id: 'parts', label: 'Po podkapitolách' },
      ]}
    />
  );
}

describe('ViewSwitch (#994)', () => {
  it('is one named group with the chosen view pressed, worked by keys', async () => {
    const user = userEvent.setup();
    const { container } = render(<Switch />);
    const group = screen.getByRole('group', { name: 'Pohled na kapitolu' });
    const [whole, parts] = screen.getAllByRole('button');
    expect(group.children).toHaveLength(2);
    expect(whole!.getAttribute('aria-pressed')).toBe('true');
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(parts);
    await user.keyboard(' ');
    expect(parts!.getAttribute('aria-pressed')).toBe('true');
    expect(whole!.getAttribute('aria-pressed')).toBe('false');
    expect(await axeViolations(container)).toEqual([]);
  });
});
