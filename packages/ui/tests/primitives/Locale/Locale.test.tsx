// #491: React Aria's own texts follow the app language, not the browser's. The browser here is English (en-US), the app
// Czech: without the provider the combobox button is "Show suggestions" and a popover's hidden close button "Dismiss".
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { FilterComboBox } from '../../../src/patterns/FilterBar/FilterComboBox';
import { Select } from '../../../src/primitives/Select/Select';
import { AppLocaleProvider, ariaLocale, LocaleProvider } from '../../../src/primitives/Locale/Locale';

const options = [
  { id: 'q1', label: 'Kosti horní končetiny' },
  { id: 'q2', label: 'Lebka' },
];

function Fields() {
  return (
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
  );
}

const comboButton = () => screen.getByRole('button', { name: /Kvíz$/ });
const selectButton = () => screen.getByRole('button', { name: /Řadit$/ });

/** Opens the select; its popover has a hidden close button (React Aria's DismissButton) at each end. */
async function dismissLabelOfOpenSelect(): Promise<string | null> {
  await userEvent.setup().click(selectButton());
  const popover = (await screen.findByRole('listbox')).parentElement!;
  return within(popover).getAllByRole('button', { hidden: true })[0]!.getAttribute('aria-label');
}

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ language: 'cs' });
});
beforeEach(() => {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-US');
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US', 'en']);
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await i18n.changeLanguage('cs');
});

describe('React Aria locale (#491)', () => {
  it('maps the UI languages: cs and en as they are, the pseudo-locale to Czech', () => {
    expect(['cs', 'en', 'cs-XA'].map(ariaLocale)).toEqual(['cs', 'en', 'cs']);
  });

  it('in an en-US browser, the Czech app names the combobox and select buttons in Czech', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AppLocaleProvider>
          <Fields />
        </AppLocaleProvider>
      </I18nextProvider>,
    );
    expect(comboButton().getAttribute('aria-label')).toBe('Zobrazit doporučení');
    expect(screen.getByRole('button', { name: 'Zobrazit doporučení Kvíz' })).toBeTruthy();
    expect(selectButton().textContent).toBe('Vyberte');
    expect(await dismissLabelOfOpenSelect()).toBe('Odstranit');
  });

  it('follows a switch of the app language', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <AppLocaleProvider>
          <Fields />
        </AppLocaleProvider>
      </I18nextProvider>,
    );
    expect(comboButton().getAttribute('aria-label')).toBe('Zobrazit doporučení');
    await act(() => i18n.changeLanguage('en'));
    expect(comboButton().getAttribute('aria-label')).toBe('Show suggestions');
    await act(() => i18n.changeLanguage('cs-XA'));
    expect(comboButton().getAttribute('aria-label')).toBe('Zobrazit doporučení');
  });

  it('LocaleProvider takes the language as a prop (Storybook, tests without i18next)', () => {
    render(
      <LocaleProvider language="cs">
        <Fields />
      </LocaleProvider>,
    );
    expect(comboButton().getAttribute('aria-label')).toBe('Zobrazit doporučení');
  });
});
