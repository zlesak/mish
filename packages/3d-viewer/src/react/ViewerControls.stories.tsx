import type { Decorator, Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import type { CameraActions } from '../scene/CameraActions';
import { ViewerControls } from './ViewerControls';
import styles from './ModelViewer.module.css';

// The control panel of the viewer (#268) on its own, inside the viewer's stage, without WebGL: a placeholder stands in
// for the canvas, the camera operations are spies. The test-runner runs axe in light and dark mode, checks 320 px and
// every tooltip; stories tagged `viewport-393` are rendered at the width of an iPhone 16 (393 px) from the start.

const cameraActions = (): CameraActions => ({
  rotateUp: fn(),
  rotateDown: fn(),
  rotateLeft: fn(),
  rotateRight: fn(),
  zoomIn: fn(),
  zoomOut: fn(),
  panUp: fn(),
  panDown: fn(),
  panLeft: fn(),
  panRight: fn(),
  reset: fn(),
  view: fn(),
});

const inStage: Decorator = (Story) => (
  <div className={styles.viewer}>
    <div className={styles.stage} data-tip-bounds="">
      <div className={styles.canvasHost}>
        <canvas className={styles.canvas} data-testid="canvas-placeholder" aria-hidden="true" />
      </div>
      <Story />
    </div>
  </div>
);

const meta = {
  title: 'Viewer/ViewerControls',
  component: ViewerControls,
  decorators: [inStage],
  args: {
    actions: cameraActions(),
    maskOpacity: 0.5,
    onMaskOpacityChange: fn(),
    onBackgroundChange: fn(),
    onFocusArea: fn(),
    canFocusArea: true,
    fullscreen: { active: false, onToggle: fn() },
  },
} satisfies Meta<typeof ViewerControls>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Desktop: the panel open over the bottom-right corner of the stage, an area selected ("Zaměřit oblast" enabled). */
export const Desktop: Story = {
  play: async ({ canvasElement, args }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole('button', { name: 'Zboku' }));
    await expect(args.actions?.view).toHaveBeenCalledWith('side');
    await userEvent.click(page.getByRole('button', { name: 'Posunout vlevo' }));
    await expect(args.actions?.panLeft).toHaveBeenCalled();
    await userEvent.click(page.getByRole('button', { name: 'Zaměřit oblast' }));
    await expect(args.onFocusArea).toHaveBeenCalledTimes(1);
  },
};

/** No area selected: "Zaměřit oblast" is disabled (and out of the tab order). */
export const NoAreaSelected: Story = {
  args: { canFocusArea: false },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('button', { name: 'Zaměřit oblast' })).toBeDisabled();
  },
};

/** In fullscreen the bar's button leaves it. */
export const InFullscreen: Story = {
  args: { fullscreen: { active: true, onToggle: fn() } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('button', { name: 'Ukončit celou obrazovku' })).toBeVisible();
  },
};

/**
 * Phone (393 px, #255): the panel starts folded to one bar below the model – the toggle with its text and fullscreen –
 * and, opened, wraps below the bar; it never covers the model.
 */
export const Mobile: Story = {
  tags: ['viewport-393'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const model = page.getByTestId('canvas-placeholder').getBoundingClientRect();
    const toggle = page.getByRole('button', { name: 'Zobrazit ovládání modelu' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const bar = page.getByRole('group', { name: 'Ovládání modelu' });
    await expect(bar.getBoundingClientRect().top).toBeGreaterThanOrEqual(model.bottom - 1);
    await userEvent.click(toggle);
    await expect(page.getByRole('group', { name: 'Posun' })).toBeVisible();
    await expect(bar.getBoundingClientRect().top).toBeGreaterThanOrEqual(model.bottom - 1);
    // The pressed toggle hides its tooltip until focus moves (#255); leave the focus so the runner sees every tooltip.
    toggle.blur();
  },
};
