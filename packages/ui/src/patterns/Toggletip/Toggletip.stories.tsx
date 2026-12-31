import type { Meta, StoryObj } from '@storybook/react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { Toggletip } from './Toggletip';

// #452: a "?" button with a small panel of help text (the 3D viewer's control help). The test-runner's axe run
// (light, dark, 320 px) checks the button closed; the play function opens it and checks the panel and Escape.
const label = 'Nápověda k ovládání';
const help =
  'Klávesnice: šipky otáčejí modelem, Shift + šipky jím posouvají, + a − přibližují, R vrátí výchozí pohled, F přepne celou obrazovku.';

function Example() {
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', paddingBlockStart: '12rem' }}>
      <Toggletip label={label} icon={<span aria-hidden="true">?</span>}>
        <p>{help}</p>
      </Toggletip>
    </div>
  );
}

const meta = {
  title: 'Patterns/Toggletip',
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** Closed: just the button, named "Nápověda k ovládání". */
export const Closed: Story = {
  render: () => <Example />,
};

/**
 * Keyboard: Tab to the button shows the panel above it, Escape hides it and the focus stays on the button; Enter
 * opens it again. Not in the visual tests: the panel shows only once the play function ran.
 */
export const KeyboardOpen: Story = {
  tags: ['skip-visual'],
  render: () => <Example />,
  play: async ({ canvasElement }) => {
    const button = within(canvasElement).getByRole('button', { name: label });
    await userEvent.tab();
    await expect(button).toHaveFocus();
    await waitFor(() => expect(button).toHaveAttribute('aria-expanded', 'true'));
    // The panel's code comes with the first opening.
    await waitFor(() => expect(button).toHaveAttribute('aria-controls'));
    const panel = document.getElementById(button.getAttribute('aria-controls')!)!;
    await expect(panel).toHaveTextContent(help);
    // Above the button (placement "top end"), fully in the window.
    const box = panel.getBoundingClientRect();
    await expect(box.bottom).toBeLessThanOrEqual(button.getBoundingClientRect().top);
    await expect(box.left).toBeGreaterThanOrEqual(0);
    await userEvent.keyboard('{Escape}');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
  },
};
