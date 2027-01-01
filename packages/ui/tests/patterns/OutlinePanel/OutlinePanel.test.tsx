// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LazyDialog } from '../../../src/entries/notification';
import { OutlinePanel } from '../../../src/entries/outline-panel';

function Example() {
  const [open, setOpen] = useState(false);
  return (
    <OutlinePanel
      title="Osnova"
      summary="2. Krček"
      closeLabel="Zavřít"
      open={open}
      onOpenChange={setOpen}
      head={<button type="button">Model</button>}
      dialog={LazyDialog}
    >
      <button type="button">1. Hlavice</button>
    </OutlinePanel>
  );
}

const narrow = (matches: boolean) =>
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('OutlinePanel', () => {
  it('shows the outline under its heading in a wide window', () => {
    narrow(false);
    render(<Example />);
    expect(screen.getByRole('heading', { level: 2, name: 'Osnova' })).toBeDefined();
    expect(screen.getByRole('button', { name: '1. Hlavice' })).toBeDefined();
    expect(screen.queryByRole('button', { name: '2. Krček' })).toBeNull();
  });

  it('is a panel one press away in a narrow one, and gives the focus back', async () => {
    narrow(true);
    const user = userEvent.setup();
    render(<Example />);
    expect(screen.queryByRole('button', { name: '1. Hlavice' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Model' })).toBeDefined();
    const toggle = screen.getByRole('button', { name: '2. Krček' });
    await user.click(toggle);
    const dialog = await screen.findByRole('dialog', { name: 'Osnova' });
    expect(within(dialog).getByRole('button', { name: '1. Hlavice' })).toBeDefined();
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(toggle));
  });
});
