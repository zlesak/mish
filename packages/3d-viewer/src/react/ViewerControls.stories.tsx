import type { Decorator, Meta, StoryObj } from '@storybook/react';
import * as THREE from 'three';
import { expect, fn, userEvent, within } from 'storybook/test';
import type { CameraActions } from '../scene/CameraActions';
import { openedPanel } from './openedPanel.stories.helper';
import { ViewCube, type ViewCubeHandle } from './ViewCube';
import { ViewerControls } from './ViewerControls';
import styles from './ModelViewer.module.css';

// The control panel of the viewer (#268; compact and closed by default since #280) on its own, inside the viewer's stage, without WebGL: a placeholder stands in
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
      {/* As in the viewer: on a phone the controls are part of what lies below the model. */}
      <div className={styles.dock} data-viewer-dock="">
        <Story />
      </div>
    </div>
  </div>
);

const meta = {
  title: 'Viewer/ViewerControls',
  component: ViewerControls,
  decorators: [inStage],
  args: {
    actions: cameraActions(),
    onFocusArea: fn(),
    canFocusArea: true,
    fullscreen: { active: false, onToggle: fn() },
  },
} satisfies Meta<typeof ViewerControls>;
export default meta;
type Story = StoryObj<typeof meta>;

/** #280: closed from the start on every screen – the toggle (a controller icon) and fullscreen, nothing else. */
export const Closed: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const toggle = page.getByRole('button', { name: 'Zobrazit ovládání modelu' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('button', { name: 'Celá obrazovka' })).toBeVisible();
    await expect(page.queryByRole('button', { name: 'Přiblížit' })).toBeNull();
    // One column of two 44 px buttons in the corner.
    await expect(page.getByRole('group', { name: 'Ovládání modelu' }).getBoundingClientRect().width).toBeLessThan(72);
  },
};

/** Opens the panel and leaves the toggle, so the runner sees its tooltip like every other (#255). */
async function openPanel(canvasElement: HTMLElement) {
  const toggle = within(canvasElement).getByRole('button', { name: 'Zobrazit ovládání modelu' });
  await userEvent.click(toggle);
  toggle.blur();
}

/**
 * Desktop, opened: one pad over the bottom-right corner of the stage (#280: about 208 px wide; the two pads side by
 * side were about 356 px), an area selected ("Zaměřit oblast" enabled).
 */
export const Desktop: Story = {
  play: async ({ canvasElement, args }) => {
    const page = within(canvasElement);
    await openPanel(canvasElement);
    await expect(page.getByRole('group', { name: 'Ovládání modelu' }).getBoundingClientRect().width).toBeLessThan(220);
    await userEvent.click(page.getByRole('button', { name: 'Otočit vlevo' }));
    await expect(args.actions?.rotateLeft).toHaveBeenCalled();
    await userEvent.click(page.getByRole('button', { name: 'Zaměřit oblast' }));
    await expect(args.onFocusArea).toHaveBeenCalledTimes(1);
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/** The pad's switch on: the same four buttons pan (straight arrows, "Posunout …"), the switch is filled. */
export const PanMode: Story = {
  play: async ({ canvasElement, args }) => {
    const page = within(canvasElement);
    await openPanel(canvasElement);
    const mode = page.getByRole('button', { name: 'Posun místo otáčení' });
    await userEvent.click(mode);
    await expect(mode).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(page.getByRole('button', { name: 'Posunout vlevo' }));
    await expect(args.actions?.panLeft).toHaveBeenCalled();
    await expect(page.queryByRole('button', { name: 'Otočit vlevo' })).toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/** No area selected: "Zaměřit oblast" is disabled (and out of the tab order). */
export const NoAreaSelected: Story = {
  args: { canFocusArea: false },
  play: async ({ canvasElement }) => {
    await openPanel(canvasElement);
    await expect(within(canvasElement).getByRole('button', { name: 'Zaměřit oblast' })).toBeDisabled();
  },
};

/** In fullscreen the bar's button leaves it (reachable with the panel closed). */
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
    await expect(toggle.getBoundingClientRect().top).toBeGreaterThanOrEqual(model.bottom - 1);
    await userEvent.click(toggle);
    await expect(page.getByRole('button', { name: 'Posun místo otáčení' })).toBeVisible();
    await expect(toggle.getBoundingClientRect().top).toBeGreaterThanOrEqual(model.bottom - 1);
    // The pressed toggle hides its tooltip until focus moves (#255); leave the focus so the runner sees every tooltip.
    toggle.blur();
  },
};

/**
 * #287, #302, desktop: with the view cube, as in the viewer – folded at first (the icon); opened, the cube's compact block
 * top right (96 px: the cube, "Výchozí pohled" and the toggle in its corners), the camera panel bottom right, apart
 * from each other.
 */
export const WithViewCube: Story = {
  render: (args) => (
    <>
      <ViewCube actions={args.actions ?? null} orientation={{ front: '+z', up: '+y' }} />
      <ViewerControls {...args} />
    </>
  ),
  play: async ({ canvasElement, args }) => {
    const page = within(canvasElement);
    const cube = page.getByRole('group', { name: 'Pohledy na model' });
    await expect(cube).toHaveAttribute('data-open', 'false');
    await userEvent.click(within(cube).getByRole('button', { name: 'Zobrazit kostku pohledů' }));
    await expect(cube).toHaveAttribute('data-open', 'true');
    const block = cube.getBoundingClientRect();
    await expect(Math.max(block.width, block.height)).toBeLessThanOrEqual(97);
    await userEvent.click(within(cube).getByRole('button', { name: 'Výchozí pohled' }));
    await expect(args.actions?.reset).toHaveBeenCalledTimes(1);
    await openPanel(canvasElement);
    const panel = page.getByRole('group', { name: 'Ovládání modelu' }).getBoundingClientRect();
    await expect(panel.top).toBeGreaterThanOrEqual(block.bottom);
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/**
 * #287, 320 px: the cube starts folded (#302: at every width) to a 2.5rem orientation icon over the
 * model's top right corner; a tap opens it. The camera bar stays below the model.
 */
export const WithViewCube320: Story = {
  tags: ['viewport-320'],
  render: WithViewCube.render,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const model = page.getByTestId('canvas-placeholder').getBoundingClientRect();
    const cube = page.getByRole('group', { name: 'Pohledy na model' });
    const toggle = within(cube).getByRole('button', { name: 'Zobrazit kostku pohledů' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const icon = cube.getBoundingClientRect();
    await expect(Math.max(icon.width, icon.height)).toBeLessThanOrEqual(41);
    await expect(icon.right).toBeLessThanOrEqual(model.right + 1);
    await userEvent.click(toggle);
    await expect(within(cube).getByRole('button', { name: 'Zepředu (anterior), Ant' })).toBeVisible();
    // Opened, the 96 px block is an eighth of the model's area at most (a third of its width at 320 px).
    const open = cube.getBoundingClientRect();
    await expect(Math.max(open.width, open.height)).toBeLessThanOrEqual(97);
    await expect((open.width * open.height) / (model.width * model.height)).toBeLessThanOrEqual(1 / 8);
    const controls = page.getByRole('button', { name: 'Zobrazit ovládání modelu' });
    await expect(controls.getBoundingClientRect().top).toBeGreaterThanOrEqual(model.bottom - 1);
    toggle.blur();
  },
};

/**
 * #305: the cube is really painted, not only hit-testable. Each story ends in a state the test-runner checks by pixels
 * (tag `cube-paint`, .storybook/test-runner.ts): every face that looks at the camera must change the screenshot where
 * it lies. WebKit once painted only the face with no turn of its own; the other faces, edges and corners were there for
 * the hit test and invisible. Run it in WebKit too: `pnpm --filter @mish/3d-viewer test-storybook:webkit`.
 */
const cubeHandle: { current: ViewCubeHandle | null } = { current: null };
const paintedCube: Story['render'] = (args) => (
  <>
    <ViewCube
      actions={args.actions ?? null}
      orientation={{ front: '+z', up: '+y' }}
      ref={(handle) => {
        cubeHandle.current = handle;
      }}
    />
    <ViewerControls {...args} />
  </>
);
/** The camera at `position`, looking at the model's middle, as the scene reports its turn. */
const turnOf = (x: number, y: number, z: number) => {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(x, y, z);
  camera.lookAt(0, 0, 0);
  return camera.quaternion.toArray() as [number, number, number, number];
};
const unfold = async (canvasElement: HTMLElement) => {
  const cube = within(canvasElement).getByRole('group', { name: 'Pohledy na model' });
  await userEvent.click(within(cube).getByRole('button', { name: 'Zobrazit kostku pohledů' }));
  await expect(cube).toHaveAttribute('data-open', 'true');
  (document.activeElement as HTMLElement | null)?.blur();
};

/** Unfolded in the default view (+Z in front, −X and +Y beside it): all three faces painted. */
export const ViewCubePaintedDefault: Story = {
  tags: ['cube-paint'],
  render: paintedCube,
  play: async ({ canvasElement }) => {
    await unfold(canvasElement);
  },
};

/** Turned while open, as a drag of the model does: another three faces, none of them the one with no turn. */
export const ViewCubePaintedTurned: Story = {
  tags: ['cube-paint'],
  render: paintedCube,
  play: async ({ canvasElement }) => {
    await unfold(canvasElement);
    cubeHandle.current?.turn(turnOf(3, 2.5, -4));
  },
};

/** Turned while folded, then unfolded: the cube comes back showing the camera's turn on every face. */
export const ViewCubePaintedUnfolded: Story = {
  tags: ['cube-paint'],
  render: paintedCube,
  play: async ({ canvasElement }) => {
    cubeHandle.current?.turn(turnOf(-4, -2, -3));
    await unfold(canvasElement);
  },
};

const SHORT_HELP =
  'Klávesnice: šipky otáčejí modelem, Shift + šipky jím posouvají, + a − přibližují, R vrátí výchozí pohled, O zaměří vybranou oblast, F přepne celou obrazovku.';
const LONG_HELP =
  'Klávesnice: šipky otáčejí modelem, Shift + šipky jím posouvají, + a − přibližují, R vrátí výchozí pohled, O zaměří vybranou oblast, P, B, H a Z ukážou model z osy +Z, +X, +Y a −Z, Shift + B a Shift + H z osy −X a −Y, F přepne celou obrazovku. Kostka pohledů: Tab se na ní zastaví jednou, šipky vlevo a vpravo přepínají mezi pohledy z −X a +X, šipky nahoru a dolů z +Y a −Y, PageUp a PageDown z +Z a −Z (stěny, hrany i rohy), Enter nebo mezerník pohled zvolí. L zapne a vypne popisky oblastí.';

/**
 * The help opened from the keyboard lies inside the window and over none of the camera panel's buttons (the bar's and,
 * with `openPanel`, the pad's); Escape hides it with the focus kept on "?", Enter shows it again (for the axe run).
 */
function helpPlay({ openPanel = false, fits = false } = {}) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const page = within(canvasElement);
    if (openPanel) await userEvent.click(page.getByRole('button', { name: 'Zobrazit ovládání modelu' }));
    const help = page.getByRole('button', { name: 'Nápověda k ovládání' });
    help.focus();
    await userEvent.keyboard('{Escape}');
    await expect(help).toHaveAttribute('aria-expanded', 'false');
    await userEvent.tab({ shift: true });
    await userEvent.tab();
    await expect(help).toHaveFocus();
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    const panel = await openedPanel(help);
    // React Aria places the panel after layout: the next frame.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const box = panel.getBoundingClientRect();
    await expect(box.left).toBeGreaterThanOrEqual(0);
    await expect(box.right).toBeLessThanOrEqual(window.innerWidth);
    await expect(box.top).toBeGreaterThanOrEqual(0);
    const buttons = [...canvasElement.querySelectorAll<HTMLElement>('[data-camera-panel] button')].filter(
      (b) => b.offsetParent !== null,
    );
    await expect(buttons.length).toBeGreaterThanOrEqual(openPanel ? 12 : 3);
    const covered = buttons
      .filter((button) => {
        const b = button.getBoundingClientRect();
        return box.left < b.right && b.left < box.right && box.top < b.bottom && b.top < box.bottom;
      })
      .map((b) => b.getAttribute('aria-label'));
    await expect(covered).toEqual([]);
    // A panel too low for its text scrolls: then it is a named region the keyboard enters with Tab (m5).
    if (fits) await expect(panel.scrollHeight).toBeLessThanOrEqual(panel.clientHeight + 1);
    if (panel.scrollHeight > panel.clientHeight + 1) {
      await expect(panel).toHaveAttribute('role', 'region');
      await expect(panel).toHaveAttribute('tabindex', '0');
      await userEvent.tab();
      await expect(panel).toHaveFocus();
      await userEvent.tab({ shift: true });
      await expect(help).toHaveFocus();
    } else {
      await expect(panel).not.toHaveAttribute('role');
    }
    await userEvent.keyboard('{Escape}');
    await expect(help).toHaveAttribute('aria-expanded', 'false');
    await expect(help).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(help).toHaveAttribute('aria-expanded', 'true');
  };
}

/**
 * #452: the control help behind "?" at the end of the bar. On a wide stage it opens to the left of "?", inside the
 * window and over none of the bar's buttons. The test-runner runs axe with it open.
 */
export const ControlHelp: Story = {
  args: { help: { content: SHORT_HELP } },
  play: helpPlay(),
};

/** #452 wide, camera panel open: still to the left of the bar, over neither the bar nor the pad. */
export const ControlHelpPanelOpen: Story = {
  args: { help: { content: LONG_HELP } },
  play: helpPlay({ openPanel: true }),
};

/** #452 on a phone (393 px), folded: the panel is a row under the model; the help opens above it, over the model. */
export const ControlHelpPhone: Story = {
  tags: ['viewport-393'],
  args: { help: { content: LONG_HELP } },
  play: helpPlay(),
};

/** #452 on a phone (393 px), opened (DEVCR m1): the bar is a column beside the pad; the help covers neither. */
export const ControlHelpPhonePanelOpen: Story = {
  tags: ['viewport-393'],
  args: { help: { content: LONG_HELP } },
  play: helpPlay({ openPanel: true }),
};

/** #452 at 320 × 568, opened (DEVCR m1): the smallest phone. */
export const ControlHelpPhone320PanelOpen: Story = {
  tags: ['viewport-320'],
  args: { help: { content: LONG_HELP } },
  play: helpPlay({ openPanel: true }),
};

/**
 * #452 in a low window (800 × 320): the whole help still fits beside "?" (no scrolling; the scrolling, keyboard-reachable
 * region is taken at 320 × 568 with the panel open, `ControlHelpPhone320PanelOpen`, and in the unit tests).
 */
export const ControlHelpLowWindowFits: Story = {
  tags: ['viewport-low'],
  args: { help: { content: LONG_HELP } },
  play: helpPlay({ fits: true }),
};
