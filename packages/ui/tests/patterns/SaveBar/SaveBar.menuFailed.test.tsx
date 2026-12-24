// #660: the code of the menu "Další akce" does not arrive: the narrow bar offers the buttons themselves.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { noteFailedLoad } from '../../../src/patterns/LazySection/lazyRetry';
import { SaveBar } from '../../../src/patterns/SaveBar/SaveBar';
import styles from '../../../src/patterns/SaveBar/SaveBar.module.css';

vi.mock('../../../src/patterns/LazySection/lazyRetry', async (original) => {
  const real = await original<typeof import('../../../src/patterns/LazySection/lazyRetry')>();
  return { ...real, noteFailedLoad: vi.fn(real.noteFailedLoad) };
});

vi.mock('../../../src/primitives/Menu/Menu', () => {
  throw Object.assign(new Error('Loading chunk 3 failed'), { name: 'ChunkLoadError' });
});

it('shows the actions as buttons at every width, with the keyboard on the first', async () => {
  const i18n = await createI18n({ language: 'cs' });
  const action = (id: string, label: string) => ({
    id,
    label,
    onAction: () => {},
    control: <button type="button">{label}</button>,
  });
  render(
    <I18nextProvider i18n={i18n}>
      <SaveBar label="Akce" more={[action('cancel', 'Zrušit'), action('preview', 'Náhled')]}>
        <button type="button">Uložit</button>
      </SaveBar>
    </I18nextProvider>,
  );
  const user = userEvent.setup();
  screen.getByRole('button', { name: 'Další akce' }).focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Další akce' })).toBeNull());
  const cancel = screen.getByRole('button', { name: 'Zrušit' });
  for (const name of ['Zrušit', 'Náhled']) {
    // Not the wrapper that a narrow bar leaves out.
    expect(screen.getByRole('button', { name }).parentElement!.className).toBe(styles['kept'] ?? '');
  }
  await waitFor(() => expect(document.activeElement).toBe(cancel));
  // Later lazy parts know that a load failed, and shared modules are asked for again (lazyRetry.tsx).
  expect(noteFailedLoad).toHaveBeenCalledWith(expect.any(Error));
});
