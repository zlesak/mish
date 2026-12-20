import type { Decorator, Loader, Preview } from '@storybook/react';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';
import { Suspense } from 'react';
import '@mish/ui/global.css';

type Theme = 'system' | 'light' | 'dark';

// Texts come from the real catalog (`viewer` namespace of @mish/i18n), as in the apps.
const i18nLoader: Loader = async (context) => ({
  i18n: await createI18n({ language: context.globals['locale'] === 'pseudo' ? 'cs-XA' : 'cs', namespaces: ['viewer'] }),
});

const withProviders: Decorator = (Story, context) => {
  const theme = (context.globals['theme'] as Theme | undefined) ?? 'system';
  if (theme === 'system') delete document.documentElement.dataset['theme'];
  else document.documentElement.dataset['theme'] = theme;
  return (
    <I18nextProvider i18n={context.loaded['i18n'] as I18n}>
      {/* React Aria's texts in the catalog's language, not the browser's (#491), as the shell does. */}
      <AppLocaleProvider>
        <Suspense fallback={null}>
          <Story />
        </Suspense>
      </AppLocaleProvider>
    </I18nextProvider>
  );
};

const preview: Preview = {
  loaders: [i18nLoader],
  decorators: [withProviders],
  globalTypes: {
    theme: {
      description: 'Colour mode',
      toolbar: {
        title: 'Theme',
        icon: 'contrast',
        items: [
          { value: 'system', title: 'System' },
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
    locale: {
      description: 'Locale of the texts',
      toolbar: {
        title: 'Locale',
        icon: 'globe',
        items: [
          { value: 'cs', title: 'Čeština' },
          { value: 'pseudo', title: 'Pseudo-locale' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'system', locale: 'cs' },
  parameters: {
    layout: 'padded',
    a11y: { test: 'off' },
    controls: { expanded: true },
    backgrounds: { disable: true },
  },
};

export default preview;
