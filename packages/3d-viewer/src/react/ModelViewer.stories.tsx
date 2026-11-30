import type { Meta, StoryObj } from '@storybook/react';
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
 * `areaList: 'collapsible'` (M2-8, a chapter on a phone): below 40rem the area list folds behind "Oblasti modelu (3)",
 * a native disclosure; wider it is shown as usual. The test-runner's 320 px pass checks the folded state (axe, no
 * horizontal scroll); without WebGL here so the story settles in every runner.
 */
export const CollapsibleAreas: Story = {
  tags: ['settled'],
  parameters: { viewerState: 'fallback' },
  args: { detectWebGL2: () => false, poster, areaList: 'collapsible' },
};

/**
 * Quiz mode (#41, M3-6): areas by letters only – a group of toggle buttons "Oblast A…C", title "Vybraná oblast: B"; the
 * names in `label` are never rendered. Selecting a letter highlights the area, clicking the model selects its letter.
 */
export const QuizLetters: Story = {
  tags: ['webgl-render'],
  args: { areaLabels: 'letters', areas: letterAreas, highlightedArea: letterAreas[1], modelName: undefined },
};

/** Quiz mode without WebGL 2: the letters list is still the way to answer. */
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
