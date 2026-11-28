import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { UNSTABLE_ToastQueue as ToastQueue } from 'react-aria-components';
import { Button } from '../Button/Button';
import { ToastRegion } from './ToastRegion';
import { showToast, type ToastContent } from './toastQueue';

const meta = {
  title: 'Primitives/Toast',
  component: ToastRegion,
  args: { label: 'Oznámení', closeLabel: 'Zavřít oznámení' },
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ToastRegion>;
export default meta;
type Story = StoryObj<typeof meta>;

const samples: ToastContent[] = [
  { tone: 'success', title: 'Kapitola byla uložena' },
  { tone: 'danger', title: 'Model se nepodařilo smazat', description: 'Zkuste to znovu za chvíli.' },
  { tone: 'warning', title: 'Neuložené změny', description: 'Před odchodem změny uložte.' },
  { tone: 'info', title: 'Model se zpracovává' },
];

/** All tones at once, without timeouts (a stable picture for visual tests). */
export const AllTones: Story = {
  render: function Render(args) {
    const [queue] = useState(() => {
      const q = new ToastQueue<ToastContent>({ maxVisibleToasts: 5 });
      for (const content of samples) q.add(content);
      return q;
    });
    return <ToastRegion {...args} queue={queue} />;
  },
};

/** The shared queue: success and info close after 6 s, errors and warnings stay (#66). */
export const Interactive: Story = {
  render: (args) => (
    <div style={{ display: 'flex', gap: 'var(--mish-space-2)', flexWrap: 'wrap', padding: 'var(--mish-space-4)' }}>
      {samples.map((content) => (
        <Button key={content.tone} variant="secondary" onPress={() => showToast(content)}>
          {content.title}
        </Button>
      ))}
      <ToastRegion {...args} />
    </div>
  ),
};
