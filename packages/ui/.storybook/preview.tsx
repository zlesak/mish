import type { Decorator, Preview } from '@storybook/react';
import '../src/global.css';
import { LocaleProvider } from '../src/primitives/Locale/Locale';

type Theme = 'system' | 'light' | 'dark';

// The theme toolbar sets data-theme on <html> like the shell will; "system" leaves it to prefers-color-scheme.
// Tests do not use it: they emulate prefers-color-scheme, which exercises the media-query path of the tokens.
const withTheme: Decorator = (Story, context) => {
  const theme = (context.globals['theme'] as Theme | undefined) ?? 'system';
  if (theme === 'system') delete document.documentElement.dataset['theme'];
  else document.documentElement.dataset['theme'] = theme;
  const pseudo = context.globals['locale'] === 'pseudo';
  document.documentElement.lang = pseudo ? 'en-XA' : 'cs';
  // React Aria's own texts ("Zobrazit doporučení", "Odstranit") in Czech, whatever the browser's language (#491).
  return (
    <LocaleProvider language={pseudo ? 'cs-XA' : 'cs'}>
      <Story />
    </LocaleProvider>
  );
};

const preview: Preview = {
  decorators: [withTheme],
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
      description: 'Locale of the sample texts (pseudo = pseudo-locale story)',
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
    // axe runs in the test-runner (.storybook/test-runner.ts) in light and dark; the panel stays for manual checks.
    a11y: { test: 'off' },
    controls: { expanded: true },
    backgrounds: { disable: true },
  },
};

export default preview;
