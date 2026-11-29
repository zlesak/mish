import type { Decorator, Preview } from '@storybook/react';
import '@mish/ui/global.css';

type Theme = 'system' | 'light' | 'dark';

const withTheme: Decorator = (Story, context) => {
  const theme = (context.globals['theme'] as Theme | undefined) ?? 'system';
  if (theme === 'system') delete document.documentElement.dataset['theme'];
  else document.documentElement.dataset['theme'] = theme;
  return <Story />;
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
  },
  initialGlobals: { theme: 'system' },
  parameters: {
    layout: 'padded',
    a11y: { test: 'off' },
    controls: { expanded: true },
    backgrounds: { disable: true },
  },
};

export default preview;
