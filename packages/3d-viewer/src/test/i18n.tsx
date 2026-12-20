import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';
import { render, type RenderResult } from '@testing-library/react';
import { Suspense, type ReactElement } from 'react';

let instance: Promise<I18n> | null = null;

/** The real catalog (cs, `viewer` namespace), so tests see the texts users see. */
export async function renderWithI18n(ui: ReactElement): Promise<RenderResult> {
  instance ??= createI18n({ language: 'cs', namespaces: ['viewer'] });
  const i18n = await instance;
  return render(
    <I18nextProvider i18n={i18n}>
      <AppLocaleProvider>
        <Suspense fallback={null}>{ui}</Suspense>
      </AppLocaleProvider>
    </I18nextProvider>,
  );
}
