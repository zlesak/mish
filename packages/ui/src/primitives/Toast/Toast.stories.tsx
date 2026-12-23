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

/** A warning with one way on (#616); pressing it closes the toast. */
export const WithAction: Story = {
  // No screenshot baseline yet: they are made in the Playwright image (visual/docker.sh).
  tags: ['skip-visual'],
  render: function Render(args) {
    const [queue] = useState(() => {
      const q = new ToastQueue<ToastContent>({ maxVisibleToasts: 5 });
      q.add({
        tone: 'warning',
        title: 'Kvíz nebyl odevzdán',
        description: 'Kosti stehna. Nic se neodevzdalo, vaše odpovědi zůstaly vyplněné.',
        action: { label: 'Zpět k pokusu', onPress: () => undefined },
      });
      return q;
    });
    return <ToastRegion {...args} queue={queue} />;
  },
};

/** The region reaches the top of the window, yet the page under it stays clickable (checked by the play function). */
export const ClickThrough: Story = {
  tags: ['skip-visual'],
  render: function Render(args) {
    const [queue] = useState(() => {
      const q = new ToastQueue<ToastContent>({ maxVisibleToasts: 5 });
      for (const content of samples.slice(0, 1)) q.add(content);
      return q;
    });
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', padding: 'var(--mish-space-8)' }}>
        <Button variant="secondary">{samples[3]?.title}</Button>
        <ToastRegion {...args} queue={queue} />
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    for (let i = 0; i < 100 && !document.querySelector('[role="alertdialog"]'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const toast = document.querySelector('[role="alertdialog"]');
    const button = canvasElement.querySelector('button');
    if (!toast || !button) throw new Error('no toast or no button');
    const box = button.getBoundingClientRect();
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    // Above the toast and within the width of its region, else the check says nothing.
    const { left, right, top } = toast.getBoundingClientRect();
    if (x < left || x > right || box.bottom > top) throw new Error('the button is not above the toast');
    if (!button.contains(document.elementFromPoint(x, y))) throw new Error('the region takes the click on the page');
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
