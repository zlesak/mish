import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';
import { render, type RenderOptions, type RenderResult } from '@testing-library/react';
import { Suspense, type ReactElement } from 'react';

let instance: Promise<I18n> | null = null;

/** The real catalog (cs, `viewer` namespace), so tests see the texts users see. */
export async function renderWithI18n(
  ui: ReactElement,
  options?: RenderOptions,
): Promise<RenderResult & { update: (next: ReactElement) => void }> {
  instance ??= createI18n({ language: 'cs', namespaces: ['viewer'] });
  const i18n = await instance;
  const wrapped = (node: ReactElement) => (
    <I18nextProvider i18n={i18n}>
      <AppLocaleProvider>
        <Suspense fallback={null}>{node}</Suspense>
      </AppLocaleProvider>
    </I18nextProvider>
  );
  const result = render(wrapped(ui), options);
  // `rerender` takes the whole tree; `update` takes what was passed here and keeps the providers around it.
  return { ...result, update: (next) => result.rerender(wrapped(next)) };
}
