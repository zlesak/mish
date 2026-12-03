import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { ViewerArea } from './areas';
import { ModelViewer } from './ModelViewer';

// Sample data for stories. In the apps models, areas and names come from the API and the text catalog (FE-06).
// fixtures/sample_model.glb (scripts/make-fixture.mjs: a sphere with an embedded gradient texture, 33 kB) and
// fixtures/sample_model_meshopt.glb (the same sphere, geometry compressed with EXT_meshopt_compression, 20 kB) are
// served by Storybook (staticDirs).
const areas: ViewerArea[] = [
  { textureId: 'areas', color: '#d22d40', label: 'Horní polokoule' },
  { textureId: 'areas', color: '#2d6fd2', label: 'Rovník' },
  { textureId: 'areas', color: '#2da84a', label: 'Dolní polokoule' },
];

// A texture question of a quiz (M3-6): the names of the CSV are what must never be shown, only the letters (#41, R50).
const letterAreas: ViewerArea[] = [
  { textureId: 'areas', color: '#d22d40', label: 'Horní polokoule', letter: 'A' },
  { textureId: 'areas', color: '#2d6fd2', label: 'Rovník', letter: 'B' },
  { textureId: 'areas', color: '#2da84a', label: 'Dolní polokoule', letter: 'C' },
];

const poster = {
  src: `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#e6ebee"/><ellipse cx="160" cy="90" rx="70" ry="80" fill="#b07a55"/></svg>',
  )}`,
  alt: 'Náhled modelu: barevná koule s mřížkou',
};

const meta = {
  title: 'Viewer/ModelViewer',
  component: ModelViewer,
  args: {
    models: [{ id: 'sample', url: 'fixtures/sample_model.glb', main: true }],
    activeModelId: 'sample',
    modelName: 'Testovací model',
    areas,
    getToken: () => 'storybook-token',
  },
} satisfies Meta<typeof ModelViewer>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The test GLB drawn by WebGL 2; the test-runner checks the perf mark and that the canvas is not empty. */
export const WithModel: Story = { tags: ['webgl-render'] };

/**
 * GLB with Meshopt-compressed geometry (R28, what the conversion of M2-12 produces) and its lossless PNG texture: the
 * viewer loads the Meshopt decoder on demand. Without `setMeshoptDecoder` the model cannot be parsed and the
 * test-runner fails (no `mish:model-rendered`).
 */
export const WithMeshoptModel: Story = {
  tags: ['webgl-render'],
  args: {
    models: [{ id: 'sample-meshopt', url: 'fixtures/sample_model_meshopt.glb' }],
    activeModelId: 'sample-meshopt',
  },
};

/** No WebGL 2 (e.g. an old browser or disabled GPU): message, poster and the area list – never an empty canvas. */
export const WithoutWebGL: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'fallback' },
  args: { detectWebGL2: () => false, poster },
};

/** The model file is broken (only a GLB header): an error with retry; the rest of the page keeps working. */
export const LoadError: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'error' },
  args: {
    models: [{ id: 'broken', url: 'data:model/gltf-binary;base64,Z2xURgIAAAAMAAAA' }],
    activeModelId: 'broken',
  },
};

/** An area highlighted from outside (controlled), announced in the live region. */
export const AreaSelected: Story = {
  tags: ['webgl-render'],
  args: { highlightedArea: areas[1] },
};

/** A file of the model answers 404 (a draft for a student, a deleted or replaced model): "Model teď není dostupný" (#50). */
export const Unavailable: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'unavailable' },
  args: { models: [{ id: 'gone', url: 'fixtures/gone.glb' }], activeModelId: 'gone' },
};

/**
 * The area combobox open with a search (#243): typing filters the options (case and diacritics ignored), ↓ moves the
 * active option. The test-runner runs axe on the open list in both modes and checks 320 px; without WebGL here so the
 * story settles in every runner.
 */
export const AreaSearch: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'fallback' },
  args: { detectWebGL2: () => false, poster },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const box = page.getByRole('combobox', { name: 'Oblasti modelu' });
    await userEvent.type(box, 'pol');
    await userEvent.keyboard('{ArrowDown}');
    await expect(page.getAllByRole('option').map((o) => o.textContent)).toEqual(['Horní polokoule', 'Dolní polokoule']);
    await expect(box.getAttribute('aria-activedescendant')).toBeTruthy();
  },
};

/**
 * Areas of the shown texture only (#243): the model has two other textures with their own areas; the host shows
 * `parts2`, so only its areas are offered (with the main texture, `activeTextureId: null`, there is no combobox).
 */
export const AreasOfShownTexture: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'fallback' },
  args: {
    detectWebGL2: () => false,
    poster,
    activeTextureId: 'parts2',
    areas: [
      { textureId: 'parts1', color: '#d22d40', label: 'Hlavice' },
      { textureId: 'parts2', color: '#2d6fd2', label: 'Diafýza' },
      { textureId: 'parts2', color: '#2da84a', label: 'Epifýza' },
    ],
  },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole('combobox', { name: 'Oblasti modelu' }));
    await expect(page.getAllByRole('option').map((o) => o.textContent)).toEqual(['Diafýza', 'Epifýza']);
  },
};

/**
 * Quiz mode (#41, M3-6): areas by letters only – combobox options "Oblast A…C", title "Vybraná oblast: B"; the names
 * in `label` are never rendered. Selecting a letter highlights the area, clicking the model selects its letter.
 */
export const QuizLetters: Story = {
  tags: ['webgl-render'],
  args: { areaLabels: 'letters', areas: letterAreas, highlightedArea: letterAreas[1], modelName: undefined },
};

/** Quiz mode without WebGL 2: the letters combobox is still the way to answer. */
export const QuizLettersWithoutWebGL: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'fallback' },
  args: { areaLabels: 'letters', areas: letterAreas, detectWebGL2: () => false, poster },
};

/**
 * Result of a quiz question (#40): the correct area is outlined (dashed black-and-white line and hatching, visible
 * without colour) and named under the scene, next to the student's own selection.
 */
export const QuizCorrectArea: Story = {
  tags: ['webgl-render'],
  args: {
    areaLabels: 'letters',
    areas: letterAreas,
    highlightedArea: letterAreas[0],
    correctArea: { textureId: 'areas', color: '#2da84a' },
    modelName: undefined,
  },
};

// VUI: the comboboxes (texture, then areas) and the appearance panel on the left edge of the stage, the view cube in
// its top right corner. The test-runner runs axe on each of them in both modes, checks 320 px and the cube's caption.

const textures = [
  { id: null, label: 'Povrch' },
  { id: 'areas', label: 'Oblasti' },
];

/** A host with a texture switch (models detail): the viewer's texture combobox, controlled by the host's state. */
function WithTextureSwitch(args: React.ComponentProps<typeof ModelViewer>) {
  const [active, setActive] = useState<string | null>(null);
  return <ModelViewer {...args} textures={textures} activeTextureId={active} onTextureChange={setActive} />;
}

/** The texture combobox open over the model; choosing "Oblasti" offers that texture's areas. */
export const TextureCombobox: Story = {
  tags: ['webgl-render'],
  render: (args) => <WithTextureSwitch {...args} />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const box = page.getByRole('combobox', { name: 'Textura modelu' });
    await expect(page.queryByRole('combobox', { name: 'Oblasti modelu' })).toBeNull();
    await userEvent.click(box);
    await userEvent.click(page.getByRole('option', { name: 'Oblasti' }));
    await expect(box).toHaveValue('Oblasti');
    await userEvent.click(page.getByRole('combobox', { name: 'Oblasti modelu' }));
    await expect(page.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Horní polokoule',
      'Rovník',
      'Dolní polokoule',
    ]);
    // The open list stays inside the stage (which clips).
    const stage = canvasElement.querySelector('[data-tip-bounds]')!.getBoundingClientRect();
    await expect(page.getByRole('listbox').getBoundingClientRect().bottom).toBeLessThanOrEqual(stage.bottom);
  },
};

/** "Vzhled" opened from its own toggle on the left, below the comboboxes – never over them. */
export const AppearanceOpen: Story = {
  tags: ['webgl-render'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole('button', { name: 'Zobrazit vzhled' }));
    const panel = page.getByRole('group', { name: 'Vzhled scény' });
    await expect(panel).toBeVisible();
    const combo = page.getByRole('combobox', { name: 'Oblasti modelu' }).getBoundingClientRect();
    await expect(panel.getBoundingClientRect().top).toBeGreaterThanOrEqual(combo.bottom);
    // Leave the focus, so the runner sees the toggle's tooltip like every other.
    (document.activeElement as HTMLElement | null)?.blur();
  },
};

/** The view cube turns with the camera: a face flies the camera to look from that axis. */
export const ViewCube: Story = {
  tags: ['webgl-render'],
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    // The faces drive the scene's camera operations, which exist once the model is on screen.
    await waitFor(() => expect(canvasElement.querySelector('[data-rendered-model]')).not.toBeNull(), {
      timeout: 30_000,
    });
    const cube = page.getByTestId('view-cube');
    const before = cube.style.transform;
    page.getByRole('button', { name: 'Pohled z +Y' }).click();
    await waitFor(() => expect(cube.style.transform).not.toBe(before), { timeout: 5000 });
  },
};

/** Phone (393 px): the comboboxes above the model, the cube and the appearance toggle over its top corners. */
export const Phone: Story = {
  tags: ['webgl-render', 'viewport-393'],
  render: (args) => <WithTextureSwitch {...args} />,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const model = (await page.findByRole('application')).getBoundingClientRect();
    const pickers = page.getByTestId('scene-pickers').getBoundingClientRect();
    await expect(pickers.bottom).toBeLessThanOrEqual(model.top + 1);
    const cube = page.getByRole('group', { name: 'Pohledy z os X, Y a Z' }).getBoundingClientRect();
    await expect(cube.top).toBeGreaterThanOrEqual(model.top - 1);
    await expect(cube.right).toBeLessThanOrEqual(model.right + 1);
  },
};
