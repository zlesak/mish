// @vitest-environment jsdom
// #491: the shell's root gives React Aria the app language. The browser is English (en-US), the app Czech: every React
// Aria control on the page (here a remote's filter combobox and select) speaks Czech, not the browser's language.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureAuth } from '@mish/auth';
import { createI18n, type I18n } from '@mish/i18n';
import { FilterComboBox } from '@mish/ui/filter-combo-box';
import { Select } from '@mish/ui/select';
import { fakeKeycloak } from './auth';

const options = [
  { id: 'q1', label: 'Kosti horní končetiny' },
  { id: 'q2', label: 'Lebka' },
];

// The page below Root: what a remote renders, e.g. the filters of the quiz results.
vi.mock('../src/App', () => ({
  App: () => (
    <>
      <FilterComboBox
        label="Kvíz"
        options={options}
        values={[]}
        onChange={() => undefined}
        placeholder="Hledat…"
        emptyLabel="Nic nenalezeno"
        selectedCount={(n) => `Vybráno: ${n}`}
      />
      <Select label="Řadit" placeholder="Vyberte" options={options} />
    </>
  ),
}));
const { Root } = await import('../src/Root');

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ language: 'cs', namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  configureAuth({ authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' }, fakeKeycloak(null).environment);
});
beforeEach(() => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-US');
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US', 'en']);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Root: React Aria locale (#491)', () => {
  it('in an en-US browser, the Czech app names the combobox and select buttons in Czech', async () => {
    render(<Root i18n={i18n} queryClient={new QueryClient()} />);
    expect(await screen.findByRole('button', { name: 'Zobrazit doporučení Kvíz' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Show suggestions/ })).toBeNull();
    // The select's popover has React Aria's hidden close button at each end.
    fireEvent.click(screen.getByRole('button', { name: 'Vyberte Řadit' }));
    const popover = (await screen.findByRole('listbox')).parentElement!;
    expect(
      within(popover)
        .getAllByRole('button', { hidden: true })
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Odstranit', 'Odstranit']);
  });
});
